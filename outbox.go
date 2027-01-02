package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"tailscale.com/tailcfg"
)

// The outbox holds sends that can't go out yet: the device is offline, or a
// send failed and the user asked to retry. Each item keeps its own copy of the
// file, so it goes out after the page is closed or Owldrop restarts.

const (
	outboxMaxBytes    = 20 << 30 // copies kept on disk, in total
	outboxMaxAge      = 7 * 24 * time.Hour
	outboxMaxAttempts = 8                // while the device is online; then the user decides
	outboxOfflineTry  = 10 * time.Minute // the online flag can be stale, so probe now and then
	outboxPoll        = 10 * time.Second
)

const (
	outboxWaiting = "waiting"
	outboxSending = "sending"
	outboxFailed  = "failed"
)

type outboxItem struct {
	ID       string               `json:"id"`
	Peer     tailcfg.StableNodeID `json:"peer"`
	PeerName string               `json:"peerName"`
	PeerOS   string               `json:"peerOS"`
	Name     string               `json:"name"`
	Size     int64                `json:"size"`
	Queued   time.Time            `json:"queued"`
	State    string               `json:"state"`
	Offline  bool                 `json:"offline"` // the device was offline when last checked
	Attempts int                  `json:"attempts"`
	Next     time.Time            `json:"next"` // earliest next try; coming online overrides it
	Err      string               `json:"err,omitempty"`
	Sent     int64                `json:"sent"`

	cancel context.CancelFunc
}

// due reports whether to try now, given the device's current state.
func (it *outboxItem) due(now time.Time, online bool) bool {
	return it.State == outboxWaiting && (!now.Before(it.Next) || (online && it.Offline))
}

type outbox struct {
	mu       sync.Mutex
	dir      string
	items    []*outboxItem
	kick     chan struct{} // wakes the worker before its next poll
	onChange func()
}

func newOutbox(dir string) *outbox {
	o := &outbox{dir: dir, kick: make(chan struct{}, 1), onChange: func() {}}
	o.load()
	return o
}

func (o *outbox) indexPath() string         { return filepath.Join(o.dir, "outbox.json") }
func (o *outbox) dataPath(id string) string { return filepath.Join(o.dir, id+".data") }

func (o *outbox) load() {
	if b, err := os.ReadFile(o.indexPath()); err == nil {
		json.Unmarshal(b, &o.items)
	}
	keep := map[string]bool{"outbox.json": true}
	o.items = slices.DeleteFunc(o.items, func(it *outboxItem) bool {
		if it == nil || !validBaseName(it.ID) {
			return true
		}
		if _, err := os.Stat(o.dataPath(it.ID)); err != nil {
			return true
		}
		if it.State == outboxSending { // interrupted by the last exit
			it.State, it.Sent = outboxWaiting, 0
		}
		keep[it.ID+".data"] = true
		return false
	})
	// Spools left behind by a crash.
	entries, _ := os.ReadDir(o.dir)
	for _, e := range entries {
		if !keep[e.Name()] {
			os.Remove(filepath.Join(o.dir, e.Name()))
		}
	}
}

func (o *outbox) persistLocked() error {
	b, err := json.Marshal(o.items)
	if err != nil {
		return err
	}
	tmp := o.indexPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, o.indexPath())
}

// spool writes a temporary file in the outbox folder. The caller removes it.
func (o *outbox) spool(write func(io.Writer) error) (path string, size int64, err error) {
	if err := os.MkdirAll(o.dir, 0o700); err != nil {
		return "", 0, err
	}
	f, err := os.CreateTemp(o.dir, "spool-*")
	if err != nil {
		return "", 0, err
	}
	err = write(f)
	if err == nil {
		size, err = f.Seek(0, io.SeekEnd)
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(f.Name())
		return "", 0, err
	}
	return f.Name(), size, nil
}

// room is how many more bytes the outbox may hold.
func (o *outbox) room() int64 {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.roomLocked()
}

func (o *outbox) roomLocked() int64 {
	room := int64(outboxMaxBytes)
	for _, it := range o.items {
		room -= it.Size
	}
	return room
}

var errOutboxFull = fmt.Errorf("the send queue is full (%s): cancel something that is waiting first", fmtSize(outboxMaxBytes))

// add queues the spooled file, linking or copying it so the caller's stays usable.
func (o *outbox) add(spooled string, it *outboxItem) error {
	it.ID = newID()
	it.Queued = time.Now()
	it.State = outboxWaiting
	if err := linkOrCopy(spooled, o.dataPath(it.ID)); err != nil {
		os.Remove(o.dataPath(it.ID))
		return err
	}
	o.mu.Lock()
	err := errOutboxFull
	if it.Size <= o.roomLocked() {
		o.items = append(o.items, it)
		if err = o.persistLocked(); err != nil {
			o.items = o.items[:len(o.items)-1]
		}
	}
	o.mu.Unlock()
	if err != nil {
		os.Remove(o.dataPath(it.ID))
		return err
	}
	o.changed()
	return nil
}

func (o *outbox) changed() {
	o.onChange()
	select {
	case o.kick <- struct{}{}:
	default:
	}
}

func (o *outbox) list() []outboxItem {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := make([]outboxItem, len(o.items))
	for i, it := range o.items {
		out[i] = *it
	}
	return out
}

func (o *outbox) indexLocked(id string) int {
	return slices.IndexFunc(o.items, func(it *outboxItem) bool { return it.ID == id })
}

// update changes an item in place; false when it is gone (cancelled).
func (o *outbox) update(id string, fn func(*outboxItem)) bool {
	o.mu.Lock()
	i := o.indexLocked(id)
	if i >= 0 {
		fn(o.items[i])
		o.persistLocked()
	}
	o.mu.Unlock()
	if i >= 0 {
		o.changed()
	}
	return i >= 0
}

// remove drops an item and its copy, stopping it if it is being sent.
func (o *outbox) remove(id string) bool {
	o.mu.Lock()
	i := o.indexLocked(id)
	if i >= 0 {
		if cancel := o.items[i].cancel; cancel != nil {
			cancel()
		}
		o.items = slices.Delete(o.items, i, i+1)
		o.persistLocked()
	}
	o.mu.Unlock()
	if i < 0 {
		return false
	}
	os.Remove(o.dataPath(id))
	o.changed()
	return true
}

// run sends queued items as their devices come online, until ctx ends.
func (s *server) runOutbox(ctx context.Context) {
	t := time.NewTicker(outboxPoll)
	defer t.Stop()
	for {
		s.outboxTick(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-s.outbox.kick:
		}
	}
}

func (s *server) outboxTick(ctx context.Context) {
	now := time.Now()
	waiting := false
	for _, it := range s.outbox.list() {
		if it.State != outboxWaiting {
			continue
		}
		if now.Sub(it.Queued) > outboxMaxAge {
			s.finishSend(it.ID, it.Peer, it.PeerName, it.PeerOS, it.Name, 0, it.Size,
				fmt.Errorf("gave up after waiting 7 days for %s", it.PeerName))
			s.outbox.remove(it.ID)
			continue
		}
		waiting = true
	}
	if !waiting {
		return
	}
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	devs, err := tsDevices(cctx)
	cancel()
	if err != nil {
		return // daemon down: the next poll tries again
	}
	byID := make(map[tailcfg.StableNodeID]device, len(devs))
	for _, d := range devs {
		byID[d.ID] = d
	}

	// One file at a time per device, oldest first.
	o := s.outbox
	o.mu.Lock()
	defer o.mu.Unlock()
	busy := map[tailcfg.StableNodeID]bool{}
	for _, it := range o.items {
		if it.State == outboxSending {
			busy[it.Peer] = true
		}
	}
	for _, it := range o.items {
		d, known := byID[it.Peer]
		if busy[it.Peer] || !known || !it.due(now, d.Online) {
			continue
		}
		busy[it.Peer] = true
		ictx, cancel := context.WithCancel(ctx)
		it.State, it.Sent, it.Offline, it.cancel = outboxSending, 0, !d.Online, cancel
		go s.sendQueued(ictx, *it)
	}
}

// sendQueued makes one attempt at an item the worker marked as sending.
func (s *server) sendQueued(ctx context.Context, it outboxItem) {
	defer it.cancel()
	s.outbox.onChange()
	var err error
	f, err := os.Open(s.outbox.dataPath(it.ID))
	if err == nil {
		err = s.push(ctx, it.ID, it.Peer, it.Name, it.Size, f, nil)
		f.Close()
	}
	if err != nil && ctx.Err() != nil {
		// Shutting down (load() resumes it), or cancelled: Windows can only
		// delete the copy now that it is closed.
		s.outbox.mu.Lock()
		gone := s.outbox.indexLocked(it.ID) < 0
		s.outbox.mu.Unlock()
		if gone {
			os.Remove(s.outbox.dataPath(it.ID))
		}
		return
	}
	if err == nil {
		s.finishSend(it.ID, it.Peer, it.PeerName, it.PeerOS, it.Name, it.Size, it.Size, nil)
		s.outbox.remove(it.ID)
		return
	}

	// The device may have gone away mid-send: that is waiting, not failing.
	online := true
	if d, ok := findDevice(ctx, it.Peer); ok {
		online = d.Online
	}
	gaveUp := false
	s.outbox.update(it.ID, func(q *outboxItem) {
		q.cancel = nil
		q.Sent = 0
		q.Err = err.Error()
		q.Offline = !online
		q.State = outboxWaiting
		if !online {
			q.Next = time.Now().Add(outboxOfflineTry)
			return
		}
		q.Attempts++
		q.Next = time.Now().Add(outboxBackoff(q.Attempts))
		if q.Attempts >= outboxMaxAttempts {
			q.State = outboxFailed
			gaveUp = true
		}
	})
	if gaveUp {
		s.finishSend(it.ID, it.Peer, it.PeerName, it.PeerOS, it.Name, 0, it.Size, err)
	}
}

// outboxBackoff is 15s, 30s, 1m, … capped at 15m.
func outboxBackoff(attempts int) time.Duration {
	return min(15*time.Second<<(attempts-1), 15*time.Minute)
}

// findDevice looks a peer up in the tailnet; false when it isn't there or the
// daemon can't be reached.
func findDevice(ctx context.Context, peer tailcfg.StableNodeID) (device, bool) {
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	devs, err := tsDevices(cctx)
	if err != nil {
		return device{}, false
	}
	i := slices.IndexFunc(devs, func(d device) bool { return d.ID == peer })
	if i < 0 {
		return device{}, false
	}
	return devs[i], true
}

// sendReq is one file for one target, from any entry point (page, tray, OS
// share, agent).
type sendReq struct {
	ID   string
	Peer tailcfg.StableNodeID // selfPeer = this machine's inbox
	Name string
	Size int64 // -1 = unknown
	Body io.Reader
	// Spooled is set when Body is already a file in the outbox folder, so it
	// needn't be written out again.
	Spooled string
	// Queue hands the send to the outbox even when the device is online, so
	// it is retried without the sender.
	Queue bool
}

// deliver sends now when the device is online, and queues otherwise.
func (s *server) deliver(ctx context.Context, q sendReq) (queued bool, err error) {
	if q.Peer == selfPeer {
		return false, s.receiveLocal(ctx, q)
	}
	d, known := findDevice(ctx, q.Peer)
	if !q.Queue && (!known || d.Online) {
		return false, s.sendOne(ctx, q.ID, q.Peer, q.Name, q.Size, q.Body, nil)
	}
	if !known {
		return false, errors.New("that device isn't on your tailnet any more")
	}
	if d.Taildrop != "available" && d.Taildrop != "offline" {
		return false, fmt.Errorf("%s can't receive files: %s", d.Name, d.Taildrop)
	}
	path, size := q.Spooled, q.Size
	if path == "" {
		room := s.outbox.room()
		if q.Size > room {
			return false, errOutboxFull
		}
		path, size, err = s.spoolBody(q, room)
		if err != nil {
			return false, err
		}
		defer os.Remove(path)
	}
	it := &outboxItem{Peer: q.Peer, PeerName: d.Name, PeerOS: d.OS, Name: q.Name, Size: size, Offline: !d.Online}
	if it.Offline {
		it.Next = time.Now().Add(outboxOfflineTry)
	}
	return true, s.outbox.add(path, it)
}

// spoolBody writes a request body to a temporary file, reporting progress as
// that of the send. limit < 0 means no limit.
func (s *server) spoolBody(q sendReq, limit int64) (path string, size int64, err error) {
	return s.outbox.spool(func(w io.Writer) error {
		body := q.Body
		if limit >= 0 {
			body = io.LimitReader(body, limit+1)
		}
		cr := &countingReader{r: body}
		stop := make(chan struct{})
		var wg sync.WaitGroup
		wg.Go(func() {
			t := time.NewTicker(150 * time.Millisecond)
			defer t.Stop()
			for {
				select {
				case <-stop:
					return
				case <-t.C:
					s.hub.broadcast(sendEvent{Type: "send", ID: q.ID, Peer: q.Peer, Name: q.Name, Sent: cr.n.Load(), Size: q.Size})
				}
			}
		})
		n, err := io.Copy(w, cr)
		close(stop)
		wg.Wait()
		if err == nil && limit >= 0 && n > limit {
			err = errOutboxFull
		}
		return err
	})
}

// handleOutbox:
//
//	GET    /api/outbox             what is waiting
//	POST   /api/outbox/<id>/retry  try now
//	DELETE /api/outbox/<id>        cancel
func (s *server) handleOutbox(w http.ResponseWriter, r *http.Request) {
	id := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/outbox"), "/")
	ok := false
	switch {
	case r.Method == http.MethodGet && id == "":
		writeJSON(w, map[string]any{"items": s.outbox.list()})
		return
	case r.Method == http.MethodDelete && id != "":
		ok = s.outbox.remove(id)
	case r.Method == http.MethodPost && strings.HasSuffix(id, "/retry"):
		ok = s.outbox.update(strings.TrimSuffix(id, "/retry"), func(it *outboxItem) {
			if it.State == outboxSending {
				return
			}
			it.State, it.Attempts, it.Next, it.Err = outboxWaiting, 0, time.Time{}, ""
			it.Queued = time.Now() // the 7 days start over
		})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !ok {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "no longer in the queue"})
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}
