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
	"strconv"
	"strings"
	"sync"
	"time"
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
}

// linkFile is one uploaded file sitting in the quarantine area, exposed to
// the UI as an inbox item.
type linkFile struct {
	Token   string    `json:"-"`
	Name    string    `json:"name"`
	Path    string    `json:"-"`
	Size    int64     `json:"size"`
	Arrived time.Time `json:"arrived"`
	Sender  string    `json:"sender,omitempty"`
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
			continue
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
	tok := make([]byte, 16)
	rand.Read(tok)
	l := &dropLink{
		Token:      hex.EncodeToString(tok),
		Name:       name,
		Created:    time.Now(),
		Expires:    time.Now().Add(ttl),
		MaxUses:    maxUses,
		RatePerMin: ratePerMin,
	}
	m.mu.Lock()
	m.links[l.Token] = l
	m.mu.Unlock()
	tele.event("drop_link_created")
	m.persist()
	return l
}

// usable reports whether the link currently accepts uploads.
func (m *dropManager) usable(token string) (bool, string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	l := m.links[token]
	if l == nil {
		return false, "This drop link doesn't exist."
	}
	if l.Revoked {
		return false, "This drop link has been revoked."
	}
	if time.Now().After(l.Expires) {
		return false, "This drop link has expired."
	}
	if l.MaxUses > 0 && l.Uses >= l.MaxUses {
		return false, "This drop link has already been used."
	}
	return true, ""
}

func (m *dropManager) get(token string) *dropLink {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.links[token]
}

func (m *dropManager) revoke(token string) {
	m.mu.Lock()
	if l := m.links[token]; l != nil {
		l.Revoked = true
	}
	m.mu.Unlock()
	m.persist()
}

func (m *dropManager) list() []*dropLink {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.linkListLocked()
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
	m.mu.Lock()
	l, ok := m.links[token]
	m.mu.Unlock()
	if !ok || l.Revoked || l.RatePerMin <= 0 {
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
		out = append(out, waitingFile{
			Name:      f.Name,
			Size:      f.Size,
			Arrived:   f.Arrived,
			Source:    "link",
			Sender:    f.Sender,
			LinkToken: f.Token,
		})
	}
	return out
}

// --- HTTP handlers (public: the URL token is the auth) --------------------

func (s *server) handleDropPage(w http.ResponseWriter, r *http.Request) {
	token := dropTokenFromPath(r.URL.Path)
	if ok, msg := s.drops.usable(token); !ok {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<!doctype html><meta charset=utf-8><title>Drop link</title>"+
			"<meta name=viewport content='width=device-width, initial-scale=1'>"+
			"<body style='font:16px/1.5 system-ui,sans-serif;background:#f5f7f5;color:#16211b;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box'>"+
			"<p style='max-width:40ch;text-align:center'>%s</p></body>", htmlEscape(msg))
		return
	}
	l := s.drops.get(token)
	// The name is a label for whoever uploads, not the recipient.
	who := ""
	if l.Name != "" {
		who = "Link for <b>" + htmlEscape(l.Name) + "</b> · "
	}
	html := strings.ReplaceAll(dropPageHTML, "__WHO__", who)
	html = strings.ReplaceAll(html, "__EXPIRES__", l.Expires.UTC().Format(time.RFC3339))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	io.WriteString(w, html)
}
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

	var lfs []*linkFile
	if isFolder {
		lf, err := s.storeFolderZip(token, parts, paths, inboxHas)
		if err != nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
		lfs = []*linkFile{lf}
	} else {
		for _, p := range parts {
			f, err := p.Open()
			if err != nil {
				writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
				return
			}
			base := filepath.Base(p.Filename)
			if base == "." || base == "" {
				base = "upload.bin"
			}
			lf, err := s.drops.storeFile(token, base, p.Size, f, inboxHas)
			f.Close()
			if err != nil {
				writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
				return
			}
			lfs = append(lfs, lf)
		}
	}

	files := make([]waitingFile, 0, len(lfs))
	s.history.recordArrivals(files)
	s.broadcastInboxNow()
	names := make([]string, 0, len(lfs))
	var total int64
	for _, lf := range lfs {
		names = append(names, lf.Name)
		total += lf.Size
	}
	tele.event("drop_link_used")
	writeJSON(w, map[string]any{"ok": true, "names": names, "size": total})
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

func htmlEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&#34;", "'", "&#39;").Replace(s)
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

// dropPageHTML is the minimal public upload page served at /drop/<token>.
// The URL token is embedded in the page's own origin; nothing else is.
const dropPageHTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Send a file</title>
<style>
:root{color-scheme:light;--text:#16211b;--muted:#56635b;--line:#d5dcd7;--brand:#1f6b4b;--red:#b3362a}
*{box-sizing:border-box}
body{margin:0;background:#f5f7f5;color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.card{width:100%;max-width:480px;background:#fff;border:1px solid var(--line);border-radius:12px;padding:28px}
.mark{display:block;width:40px;height:40px;margin-bottom:18px}
h1{margin:0 0 4px;font-size:24px;line-height:1.25;letter-spacing:-.02em}
.meta{color:var(--muted);font-size:14px;margin:0 0 22px;overflow-wrap:anywhere}
.meta b{color:var(--text)}
.drop{display:block;width:100%;font:inherit;color:inherit;background:#f5f7f5;border:1.5px dashed #9fb0a5;border-radius:10px;padding:40px 18px;cursor:pointer;transition:border-color .12s,background .12s}
.drop:hover,.drop.over{border-color:var(--brand);background:#e9f2ed}
.drop:focus-visible{outline:2px solid var(--brand);outline-offset:3px}
.drop:disabled{opacity:.55;cursor:default}
.drop span{display:block;color:var(--muted);font-size:14px}
.drop .t{color:var(--text);font-size:16px;font-weight:600}
#status{margin-top:16px;font-size:14px;min-height:22px;overflow-wrap:anywhere}
#status.ok{color:var(--brand);font-weight:600}
#status.err{color:var(--red)}
.bar{height:6px;border-radius:3px;background:#e1e7e3;overflow:hidden;margin-top:16px;display:none}
.bar.on{display:block}
.bar .fill{height:100%;width:0;background:var(--brand);transition:width .15s}
</style>
</head>
<body>
<div class="card">
  <svg class="mark" viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="112" fill="#1d4a3a"/><g transform="translate(0,18)"><path d="M148 116 214 178 128 190ZM364 116 298 178 384 190Z" fill="#f3f2ea"/><circle cx="192" cy="240" r="88" fill="#f3f2ea"/><circle cx="320" cy="240" r="88" fill="#f3f2ea"/><circle cx="192" cy="240" r="36" fill="#10241c"/><circle cx="320" cy="240" r="36" fill="#10241c"/><path d="M234 302H278L256 346Z" fill="#f2b33d"/></g></svg>
  <h1>Send a file</h1>
  <p class="meta">__WHO__Expires <time id="expires" datetime="__EXPIRES__"></time></p>
  <button type="button" class="drop" id="drop">
    <span class="t">Choose files</span>
    <span>or drop files or a folder here</span>
  </button>
  <input type="file" id="file" multiple hidden>
  <div class="bar" id="bar"><div class="fill" id="fill"></div></div>
  <div id="status" role="status"></div>
</div>
<script>
const token = location.pathname.split('/')[2];
const drop = document.getElementById('drop');
const status = document.getElementById('status');
const bar = document.getElementById('bar');
const fill = document.getElementById('fill');
const expires = document.getElementById('expires');
// In the visitor's own time zone.
expires.textContent = new Date(expires.dateTime).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
function setStatus(msg, kind) { status.textContent = msg; status.className = kind || ''; }
drop.addEventListener('click', () => document.getElementById('file').click());
document.getElementById('file').addEventListener('change', e => { send(Array.from(e.target.files, file => ({ file, path: file.name }))); e.target.value = ''; });
// The whole page accepts drops: a miss would make the browser open the file.
document.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) drop.classList.remove('over'); });
document.addEventListener('drop', async e => {
  e.preventDefault();
  drop.classList.remove('over');
  if (drop.disabled) return;
  // Entries must be read before the first await: the event's data is gone after.
  const entries = Array.from(e.dataTransfer.items, i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  const files = [];
  try {
    for (const entry of entries) await walk(entry, files);
  } catch (err) {
    setStatus('Could not read the dropped files: ' + err.message, 'err');
    return;
  }
  if (files.length) send(files);
  else if (entries.length) setStatus('That folder is empty.', 'err');
});
// walk collects every file under a dropped file or folder, with its path.
async function walk(entry, out) {
  const path = entry.fullPath.replace(/^\//, '');
  if (entry.isFile) {
    out.push({ file: await new Promise((ok, no) => entry.file(ok, no)), path });
    return;
  }
  const reader = entry.createReader();
  for (;;) { // readEntries returns the list in chunks
    const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
    if (!batch.length) return;
    for (const child of batch) await walk(child, out);
  }
}
async function send(files) {
  if (!files.length || drop.disabled) return;
  const fd = new FormData();
  for (const { file, path } of files) {
    // Go's multipart parser strips paths from part filenames, so the folder
    // structure travels in a parallel 'path' field; the server re-zips it.
    fd.append('file', file, file.name);
    fd.append('path', path);
  }
  const what = files.length > 1 ? files.length + ' files' : files[0].file.name;
  drop.disabled = true; // one upload at a time: each uses up the link
  setStatus('Uploading ' + what + '…');
  bar.classList.add('on');
  fill.style.width = '0';
  let data = null;
  try {
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/drop/' + token + '/upload');
      xhr.upload.onprogress = e => { if (e.lengthComputable) fill.style.width = Math.round(e.loaded * 100 / e.total) + '%'; };
      xhr.onload = () => { if (xhr.status === 200) { try { data = JSON.parse(xhr.responseText); } catch {} resolve(); } else { try { reject(new Error(JSON.parse(xhr.responseText).error || 'upload failed')); } catch { reject(new Error('upload failed (' + xhr.status + ')')); } } };
      xhr.onerror = () => reject(new Error('network error'));
      xhr.send(fd);
    });
    bar.classList.remove('on');
    setStatus('Sent! ' + what + ' arrived. You can close this page.', 'ok');
  } catch (e) {
    bar.classList.remove('on');
    setStatus(e.message, 'err');
  }
  drop.disabled = false;
}
</script>
</body>
</html>`
