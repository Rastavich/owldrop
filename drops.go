package main

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"tailscale.com/tailcfg"
)

// Drop links are short-lived, capability-URL invitations to upload files
// into this machine's inbox. The random token in the URL is the only
// authentication; links expire by time or by use count and can be revoked.
// Uploaded files are quarantined on disk and appear in the inbox like any
// other incoming file (with "via drop link" attribution), subject to the
// same save/delete and risky-open handling.

const maxDropUploadSize = 4 << 30 // 4 GiB, matching Taildrop's cap

var errNoSuchLinkFile = errors.New("no such file")

type dropLink struct {
	Token   string    `json:"token"`
	Name    string    `json:"name"` // optional sender label
	Created time.Time `json:"created"`
	Expires time.Time `json:"expires"`
	MaxUses int       `json:"maxUses"` // 0 = unlimited
	Uses    int       `json:"uses"`
	Revoked bool      `json:"revoked"`
	// AutoSaveDir, when set, auto-saves every file uploaded through this
	// link into that folder — even when global auto-save is off. The rule
	// is keyed on the token, so renaming the link keeps it intact.
	AutoSaveDir string `json:"autoSaveDir,omitempty"`
	// RatePerMin caps uploads per minute; 0 = unlimited. Token-bucket
	// enforced per link, memory-resident (resets on restart).
	RatePerMin int `json:"ratePerMin"`
	// Message is shown on the public page. Items make the link a file
	// request (see request.go).
	Message string        `json:"message,omitempty"`
	Items   []requestItem `json:"items,omitempty"`
}

// Files sent to this machine from its own Send page are stored beside the
// drop-link uploads, in a folder no link token (hex) can name.
const localDrops = "local"

// selfPeer is the send target for this machine's own inbox.
const selfPeer tailcfg.StableNodeID = "self"

// storedSource reports whether an inbox source is a file Owldrop holds
// itself, rather than one in the daemon's Taildrop inbox.
func storedSource(source string) bool { return source == "link" || source == "local" }

// linkFile is one uploaded file sitting in the quarantine area, exposed to
// the UI as an inbox item.
type linkFile struct {
	Token   string    `json:"-"` // link token, or localDrops
	Name    string    `json:"name"`
	Path    string    `json:"-"`
	Size    int64     `json:"size"`
	Arrived time.Time `json:"arrived"`
	Sender  string    `json:"sender,omitempty"`
	Request string    `json:"request,omitempty"` // the request item it answers
}

type dropManager struct {
	mu       sync.Mutex
	path     string // config file (droplinks.json)
	dir      string // quarantine dir (drops/)
	links    map[string]*dropLink
	files    map[string]*linkFile // inbox basename → uploaded file
	uploadMu sync.Map             // per-token *sync.Mutex: serializes uploads to one link (kills TOCTOU on maxUses/TTL + the concurrent map race)
	// rate limiters for upload throttling (token bucket per link).
	rateLimiters map[string]*rateLimiter
	rlMu         sync.Mutex
}

// rateLimiter is a token bucket that caps upload frequency for one drop link.
// State is memory-resident; restarting resets all buckets.
type rateLimiter struct {
	mu        sync.Mutex
	burst     int     // max tokens (bucket capacity)
	tokens    float64 // current tokens
	rate      float64 // tokens per second
	lastCheck time.Time
}

func (rl *rateLimiter) allow() (bool, int) {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	now := time.Now()
	elapsed := now.Sub(rl.lastCheck).Seconds()
	rl.tokens = math.Min(float64(rl.burst), rl.tokens+elapsed*rl.rate)
	rl.lastCheck = now
	if rl.tokens >= 1.0 {
		rl.tokens -= 1.0
		return true, 0
	}
	// Seconds until one full token refills.
	retryAfter := int(math.Ceil((1.0 - rl.tokens) / rl.rate))
	if retryAfter < 1 {
		retryAfter = 1
	}
	return false, retryAfter
}

func newDropManager(cfgDir string) *dropManager {
	m := &dropManager{
		path:         filepath.Join(cfgDir, "droplinks.json"),
		dir:          filepath.Join(cfgDir, "drops"),
		links:        map[string]*dropLink{},
		files:        map[string]*linkFile{},
		rateLimiters: map[string]*rateLimiter{},
	}
	m.load()
	return m
}

// uploadLock returns the per-token mutex used to serialize uploads to a
// single link (see handleDropUpload).
func (m *dropManager) uploadLock(token string) *sync.Mutex {
	actual, _ := m.uploadMu.LoadOrStore(token, &sync.Mutex{})
	return actual.(*sync.Mutex)
}

func (m *dropManager) load() {
	if b, err := os.ReadFile(m.path); err == nil {
		var links []*dropLink
		if json.Unmarshal(b, &links) == nil {
			for _, l := range links {
				m.links[l.Token] = l
			}
		}
	}
	// Rebuild the file registry from quarantine dirs so inbox items survive
	// restarts. Links are only stored if their token is still known; orphaned
	// files (e.g. link revoked and cleaned) are left for the OS to reap.
	entries, err := os.ReadDir(m.dir)
	if err != nil {
		return
	}
	for _, ent := range entries {
		if !ent.IsDir() {
			continue
		}
		link := m.links[ent.Name()]
		if link == nil {
			if ent.Name() != localDrops {
				continue
			}
			link = &dropLink{}
		}
		files, _ := os.ReadDir(filepath.Join(m.dir, ent.Name()))
		for _, f := range files {
			if f.IsDir() {
				continue
			}
			fi, err := f.Info()
			if err != nil {
				continue
			}
			p := filepath.Join(m.dir, ent.Name(), f.Name())
			m.files[f.Name()] = &linkFile{
				Token:   ent.Name(),
				Name:    f.Name(),
				Path:    p,
				Size:    fi.Size(),
				Arrived: fi.ModTime(),
				Sender:  link.Name,
				Request: link.requestLabel(f.Name()),
			}
		}
	}
}

func (m *dropManager) persist() {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, _ := json.MarshalIndent(m.linkListLocked(), "", "  ")
	if err := os.MkdirAll(filepath.Dir(m.path), 0o755); err != nil {
		return
	}
	tmp := m.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return
	}
	os.Rename(tmp, m.path)
}

func (m *dropManager) linkListLocked() []*dropLink {
	out := make([]*dropLink, 0, len(m.links))
	for _, l := range m.links {
		out = append(out, l)
	}
	return out
}

// create makes a new link; ttl is a duration, maxUses and ratePerMin 0 = unlimited.
func (m *dropManager) create(name string, ttl time.Duration, maxUses int, ratePerMin int) *dropLink {
	return m.add(dropLink{Name: name, MaxUses: maxUses, RatePerMin: ratePerMin}, ttl)
}

// add gives l its token and lifetime and stores it.
func (m *dropManager) add(l dropLink, ttl time.Duration) *dropLink {
	tok := make([]byte, 16)
	rand.Read(tok)
	l.Token = hex.EncodeToString(tok)
	l.Created = time.Now()
	l.Expires = l.Created.Add(ttl)
	stored := l
	m.mu.Lock()
	m.links[l.Token] = &stored
	m.mu.Unlock()
	tele.event("drop_link_created")
	m.persist()
	return &l
}

// usable reports whether the link currently accepts uploads.
func (m *dropManager) usable(token string) (bool, string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l := m.links[token]
	if l == nil {
		return false, "This drop link doesn't exist."
	}
	request := len(l.Items) > 0
	if l.Revoked {
		if request {
			return false, "This file request has been closed."
		}
		return false, "This drop link has been revoked."
	}
	if time.Now().After(l.Expires) {
		if request {
			return false, "This file request has expired. Ask the person who sent it for a new link."
		}
		return false, "This drop link has expired."
	}
	if l.MaxUses > 0 && l.Uses >= l.MaxUses {
		if request {
			return false, "This file request can't take any more uploads."
		}
		return false, "This drop link has already been used."
	}
	return true, ""
}

// get returns a copy of the link (nil if unknown): the stored one changes with
// every upload.
func (m *dropManager) get(token string) *dropLink {
	m.mu.Lock()
	defer m.mu.Unlock()
	l := m.links[token]
	if l == nil {
		return nil
	}
	c := *l
	return &c
}

func (m *dropManager) revoke(token string) {
	m.mu.Lock()
	if l := m.links[token]; l != nil {
		l.Revoked = true
	}
	m.mu.Unlock()
	m.persist()
}

// list returns copies, like get, newest first.
func (m *dropManager) list() []*dropLink {
	m.mu.Lock()
	defer m.mu.Unlock()
	links := m.linkListLocked()
	for i, l := range links {
		c := *l
		links[i] = &c
	}
	slices.SortFunc(links, func(a, b *dropLink) int { return b.Created.Compare(a.Created) })
	return links
}

func (m *dropManager) file(name string) *linkFile {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.files[name]
}

func (m *dropManager) removeFile(name string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.files, name)
}

// storeFile writes one uploaded file into the quarantine area and registers
// it as an inbox item. Does not touch the link's use count (see useOnce).
func (m *dropManager) storeFile(token, baseName string, size int64, content io.Reader, inboxHas func(string) bool) (*linkFile, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l := m.links[token]
	if l == nil {
		return nil, errors.New("no such link")
	}
	dir := filepath.Join(m.dir, token)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	name := uniqueName(baseName, func(n string) bool {
		_, exists := m.files[n]
		return exists || inboxHas(n)
	})
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if _, err := io.Copy(f, content); err != nil {
		os.Remove(f.Name())
		return nil, err
	}
	lf := &linkFile{
		Token:   token,
		Name:    name,
		Path:    f.Name(),
		Size:    size,
		Arrived: time.Now(),
		Sender:  l.Name,
	}
	m.files[name] = lf
	return lf, nil
}

// addLocal moves a finished upload into the inbox. taken holds the names in
// the daemon's inbox.
func (m *dropManager) addLocal(spooled, baseName string, size int64, taken map[string]bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	dir := filepath.Join(m.dir, localDrops)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	name := uniqueName(baseName, func(n string) bool { return m.files[n] != nil || taken[n] })
	path := filepath.Join(dir, name)
	if err := os.Rename(spooled, path); err != nil {
		return err
	}
	m.files[name] = &linkFile{Token: localDrops, Name: name, Path: path, Size: size, Arrived: time.Now()}
	return nil
}

// setAutoSaveDir sets (or, with dir == "", clears) the per-link auto-save
// rule. The dir must exist.
func (m *dropManager) setAutoSaveDir(token, dir string) error {
	if dir != "" {
		fi, err := os.Stat(dir)
		if err != nil {
			return errors.New("folder does not exist")
		}
		if !fi.IsDir() {
			return errors.New("not a folder")
		}
	}
	m.mu.Lock()
	l := m.links[token]
	if l == nil {
		m.mu.Unlock()
		return errors.New("no such drop link")
	}
	l.AutoSaveDir = dir
	m.mu.Unlock()
	m.persist()
	return nil
}

// useOnce counts one upload batch against the link's use budget.
func (m *dropManager) useOnce(token string) {
	m.mu.Lock()
	if l := m.links[token]; l != nil {
		l.Uses++
	}
	m.mu.Unlock()
	m.persist()
}

// checkRate tests the per-link rate limit against this token. Returns
// (allowed, retryAfterSeconds). Links without a rate limit (RatePerMin <= 0)
// always pass. Rate-limit state is memory-resident and not persisted.
func (m *dropManager) checkRate(token string) (bool, int) {
	l := m.get(token)
	if l == nil || l.Revoked || l.RatePerMin <= 0 {
		return true, 0
	}
	m.rlMu.Lock()
	rl, ok := m.rateLimiters[token]
	if !ok {
		rl = &rateLimiter{
			burst:     l.RatePerMin,
			tokens:    float64(l.RatePerMin),
			rate:      float64(l.RatePerMin) / 60.0,
			lastCheck: time.Now(),
		}
		m.rateLimiters[token] = rl
	}
	m.rlMu.Unlock()
	return rl.allow()
}

// linkInbox returns the current uploaded files as waitingFile items.
func (m *dropManager) linkInbox() []waitingFile {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]waitingFile, 0, len(m.files))
	for _, f := range m.files {
		wf := waitingFile{Name: f.Name, Size: f.Size, Arrived: f.Arrived, Source: "local"}
		if f.Token != localDrops {
			wf.Source, wf.Sender, wf.LinkToken, wf.Request = "link", f.Sender, f.Token, f.Request
		}
		out = append(out, wf)
	}
	slices.SortFunc(out, func(a, b waitingFile) int { return a.Arrived.Compare(b.Arrived) })
	return out
}

// --- HTTP handlers (public: the URL token is the auth) --------------------

func (s *server) handleDropUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	token := dropTokenFromPath(r.URL.Path)
	// Serialize uploads to this link: closes the TOCTOU between usable() and
	// useOnce() (maxUses/TTL bypass via concurrent uploads) and the
	// concurrent map access in storeFolderZip.
	mu := s.drops.uploadLock(token)
	mu.Lock()
	defer mu.Unlock()
	if ok, msg := s.drops.usable(token); !ok {
		writeJSONStatus(w, http.StatusGone, map[string]any{"error": msg})
		return
	}
	if ok, retry := s.drops.checkRate(token); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(retry))
		writeJSONStatus(w, http.StatusTooManyRequests, map[string]any{"error": "rate limit exceeded", "retryAfter": retry})
		return
	}
	link := s.drops.get(token)
	item := -1
	if len(link.Items) > 0 {
		var err error
		if item, err = strconv.Atoi(r.URL.Query().Get("item")); err != nil || item < 0 || item >= len(link.Items) {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": "pick which requested item this is for"})
			return
		}
	}
	// Consume the use up front: a single-use link can't be raced past 1
	// upload, and a failed upload consumes the slot (safer default than
	// letting an attacker retry into a bypass).
	s.drops.useOnce(token)
	r.Body = http.MaxBytesReader(w, r.Body, maxDropUploadSize)
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		tele.event("drop_link_failed")
		writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": "upload too large or malformed"})
		return
	}
	defer r.MultipartForm.RemoveAll() // never leak the 4 GiB temp spool
	parts := r.MultipartForm.File["file"]
	if len(parts) == 0 {
		writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": "no file part named \"file\""})
		return
	}
	paths := r.MultipartForm.Value["path"]
	// Folder drops arrive with paths containing "/" (sent in the parallel
	// 'path' field because Go's multipart parser strips paths from part
	// filenames); zip those into a single inbox item.
	isFolder := false
	for _, p := range paths {
		if strings.Contains(p, "/") {
			isFolder = true
			break
		}
	}

	// Names must be unique against the whole inbox (daemon + other links).
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	inboxHas := func(n string) bool {
		// A request lists its files by name, including those saved since.
		if link.requestLabel(n) != "" {
			return true
		}
		files, err := tsInbox(ctx)
		if err != nil {
			return false
		}
		for _, f := range files {
			if f.Name == n {
				return true
			}
		}
		return false
	}

	lfs, err := s.storeUpload(token, parts, paths, isFolder, inboxHas)
	if err != nil {
		writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	names := make([]string, 0, len(lfs))
	var total int64
	for _, lf := range lfs {
		names = append(names, lf.Name)
		total += lf.Size
	}
	resp := map[string]any{"ok": true, "names": names, "size": total}
	event := map[string]any{"type": "droplinks"}
	if item >= 0 {
		received, completed := s.drops.fulfil(token, item, lfs)
		resp = map[string]any{"ok": true, "received": received}
		if completed {
			event["completed"], event["name"] = true, link.Name
		}
	}
	s.hub.broadcast(event)
	s.storedFilesArrived()
	tele.event("drop_link_used")
	writeJSON(w, resp)
}

// storeUpload puts one upload's files in the quarantine: all of them, or none
// when one fails.
func (s *server) storeUpload(token string, parts []*multipart.FileHeader, paths []string, isFolder bool, inboxHas func(string) bool) (lfs []*linkFile, err error) {
	if isFolder {
		lf, err := s.storeFolderZip(token, parts, paths, inboxHas)
		if err != nil {
			return nil, err
		}
		return []*linkFile{lf}, nil
	}
	defer func() {
		if err != nil {
			for _, lf := range lfs {
				s.drops.removeFile(lf.Name)
				os.Remove(lf.Path)
			}
			lfs = nil
		}
	}()
	for _, p := range parts {
		f, err := p.Open()
		if err != nil {
			return lfs, err
		}
		base := filepath.Base(p.Filename)
		if base == "." || base == "" {
			base = "upload.bin"
		}
		lf, err := s.drops.storeFile(token, base, p.Size, f, inboxHas)
		f.Close()
		if err != nil {
			return lfs, err
		}
		lfs = append(lfs, lf)
	}
	return lfs, nil
}

// storeFolderZip zips a dropped folder into one quarantined inbox item named
// after the top-level folder. paths[i] is the relative path for parts[i]
// (already sanitized; empty falls back to the part's basename).
func (s *server) storeFolderZip(token string, parts []*multipart.FileHeader, paths []string, inboxHas func(string) bool) (*linkFile, error) {
	zipName := "folder.zip"
	for _, p := range paths {
		if top := strings.SplitN(sanitizeZipPath(p), "/", 2)[0]; top != "" {
			zipName = top
			break
		}
	}
	zipName += ".zip"

	dir := filepath.Join(s.drops.dir, token)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	finalName := uniqueName(zipName, func(n string) bool {
		s.drops.mu.Lock()
		_, exists := s.drops.files[n]
		s.drops.mu.Unlock()
		return exists || inboxHas(n)
	})
	out, err := os.OpenFile(filepath.Join(dir, finalName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	zw := zip.NewWriter(out)
	var total int64
	for i, p := range parts {
		entry := ""
		if i < len(paths) {
			entry = sanitizeZipPath(paths[i])
		}
		if entry == "" {
			entry = filepath.Base(p.Filename)
		}
		w, err := zw.Create(entry)
		if err != nil {
			out.Close()
			os.Remove(out.Name())
			return nil, err
		}
		f, err := p.Open()
		if err != nil {
			out.Close()
			os.Remove(out.Name())
			return nil, err
		}
		n, err := io.Copy(w, f)
		f.Close()
		if err != nil {
			out.Close()
			os.Remove(out.Name())
			return nil, err
		}
		total += n
	}
	if err := zw.Close(); err != nil {
		out.Close()
		os.Remove(out.Name())
		return nil, err
	}
	if err := out.Close(); err != nil {
		os.Remove(out.Name())
		return nil, err
	}
	lf := &linkFile{
		Token:   token,
		Name:    finalName,
		Path:    out.Name(),
		Size:    total,
		Arrived: time.Now(),
		Sender:  s.drops.get(token).Name,
	}
	s.drops.mu.Lock()
	s.drops.files[finalName] = lf
	s.drops.mu.Unlock()
	return lf, nil
}

// sanitizeZipPath makes a dropped relative path safe as a zip entry name:
// no leading slashes, no ".." segments.
func sanitizeZipPath(p string) string {
	p = strings.ReplaceAll(p, "\\", "/")
	parts := strings.Split(p, "/")
	out := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." || seg == ".." {
			continue
		}
		out = append(out, seg)
	}
	return strings.Join(out, "/")
}

func dropTokenFromPath(p string) string {
	parts := strings.Split(strings.Trim(p, "/"), "/")
	if len(parts) >= 2 {
		return parts[1]
	}
	return ""
}

// uniqueName returns base possibly suffixed with " (N)" so no collision
// with existing names (per the taken predicate).
func uniqueName(base string, taken func(string) bool) string {
	if !taken(base) {
		return base
	}
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	for i := 1; ; i++ {
		cand := fmt.Sprintf("%s (%d)%s", stem, i, ext)
		if !taken(cand) {
			return cand
		}
	}
}

// --- server integration ------------------------------------------------

// combinedInbox is the daemon's waiting files plus drop-link uploads.
func (s *server) combinedInbox(ctx context.Context) ([]waitingFile, error) {
	files, err := tsInbox(ctx)
	if err != nil {
		return nil, err
	}
	files = append(files, s.drops.linkInbox()...)
	return files, nil
}

// receiveLocal puts a file into this machine's own inbox.
func (s *server) receiveLocal(ctx context.Context, q sendReq) error {
	path, size := q.Spooled, q.Size
	if path == "" {
		var err error
		if path, size, err = s.spoolBody(q, -1); err != nil {
			return err
		}
	} else {
		// The spool may still go to other devices.
		src := path
		path = src + ".local"
		if err := linkOrCopy(src, path); err != nil {
			os.Remove(path)
			return err
		}
	}
	taken := map[string]bool{}
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	files, _ := tsInbox(cctx)
	cancel()
	for _, f := range files {
		taken[f.Name] = true
	}
	if err := s.drops.addLocal(path, q.Name, size, taken); err != nil {
		os.Remove(path)
		return err
	}
	s.storedFilesArrived()
	return nil
}

// storedFilesArrived shows, logs and auto-saves files Owldrop just stored,
// instead of leaving that to the inbox watcher's next poll (up to 30s).
func (s *server) storedFilesArrived() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	files, err := s.combinedInbox(ctx)
	if err != nil {
		return
	}
	s.hub.broadcast(inboxEvent{Type: "inbox", Files: files})
	s.history.recordArrivals(files)
	// Only our own files: the watcher may be saving the daemon's right now.
	s.maybeAutoSave(context.Background(), s.drops.linkInbox())
}

// linkSave moves a quarantined upload into dir (conflict-renamed), then
// removes it from the quarantine. Mirrors tsSaveFile for daemon files.
func (s *server) linkSave(name, dir string) (string, error) {
	lf := s.drops.file(name)
	if lf == nil {
		return "", errors.New("no such drop-link file")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	target, err := conflictFreeName(dir, name)
	if err != nil {
		return "", err
	}
	src, err := os.Open(lf.Path)
	if err != nil {
		return "", err
	}
	defer src.Close()
	dst, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		os.Remove(target)
		return "", err
	}
	if err := dst.Close(); err != nil {
		os.Remove(target)
		return "", err
	}
	os.Remove(lf.Path)
	s.drops.removeFile(name)
	s.history.recordSaved(name, target)
	return target, nil
}

func (s *server) deleteLinkFile(name string) error {
	lf := s.drops.file(name)
	if lf == nil {
		return errNoSuchLinkFile
	}
	if err := os.Remove(lf.Path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	s.drops.removeFile(name)
	s.history.recordDeleted(name)
	s.broadcastInboxNow()
	return nil
}
