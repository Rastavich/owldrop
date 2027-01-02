package main

import (
	"context"
	"flag"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"tailscale.com/tailcfg"
)

// pendingShare is a file or folder the OS handed the app (share sheet / Open
// With / `owldrop file.pdf`). It sits until the Send tab picks a device.
type pendingShare struct {
	ID     string `json:"id"`
	Name   string `json:"name"` // a folder's is the zip it is sent as
	Size   int64  `json:"size"` // -1 for a folder: unknown until zipped
	Folder bool   `json:"folder"`
	path   string
}

// addShares queues the paths that exist and returns them.
func (s *server) addShares(paths []string) []pendingShare {
	added := []pendingShare{}
	for _, p := range paths {
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		st, err := os.Stat(abs)
		if err != nil {
			continue
		}
		it := pendingShare{ID: newSyncID(), Name: filepath.Base(abs), Size: st.Size(), path: abs}
		if st.IsDir() {
			it.Name, it.Size, it.Folder = it.Name+".zip", -1, true
			if !validBaseName(it.Name) { // a filesystem root
				continue
			}
		}
		added = append(added, it)
	}
	s.shareMu.Lock()
	s.shares = append(s.shares, added...)
	s.shareMu.Unlock()
	return added
}

func (s *server) enqueueShare(paths []string) {
	if len(s.addShares(paths)) > 0 {
		s.hub.broadcast(map[string]any{"type": "share", "n": len(s.pendingShares())})
	}
}

func (s *server) pendingShares() []pendingShare {
	s.shareMu.Lock()
	defer s.shareMu.Unlock()
	out := make([]pendingShare, len(s.shares))
	copy(out, s.shares)
	return out
}

func (s *server) takeShare(id string) (pendingShare, bool) {
	s.shareMu.Lock()
	defer s.shareMu.Unlock()
	for i, it := range s.shares {
		if it.ID == id {
			s.shares = append(s.shares[:i], s.shares[i+1:]...)
			return it, true
		}
	}
	return pendingShare{}, false
}

func (s *server) handleSharePending(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, map[string]any{"files": s.pendingShares()})
	case http.MethodDelete:
		s.shareMu.Lock()
		s.shares = nil
		s.shareMu.Unlock()
		s.hub.broadcast(map[string]any{"type": "share", "n": 0})
		writeJSON(w, map[string]any{"ok": true})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// handleShareSend POSTs {id, peer} to send a pending shared file through the
// existing send path, then drops it from the queue.
func (s *server) handleShareSend(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID    string   `json:"id"`
		Peer  string   `json:"peer"`
		Peers []string `json:"peers"`
	}
	if err := decodeJSON(r, &req); err != nil || req.ID == "" {
		writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": "id and peer required"})
		return
	}
	peers := append([]string{}, req.Peers...)
	if req.Peer != "" {
		peers = append([]string{req.Peer}, peers...)
	}
	if len(peers) == 0 {
		writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": "id and peer required"})
		return
	}
	it, ok := s.takeShare(req.ID)
	if !ok {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "no such shared file"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Minute)
	defer cancel()
	queued, err := s.sendShare(ctx, it, peers)
	if err != nil {
		s.shareMu.Lock()
		s.shares = append(s.shares, it)
		s.shareMu.Unlock()
		writeJSONStatus(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	s.hub.broadcast(map[string]any{"type": "share", "n": len(s.pendingShares())})
	writeJSON(w, map[string]any{"ok": true, "queued": queued})
}

// sendShare delivers one shared item to each peer and reports which of them
// have to wait. Progress events use the ids "share-<id>-<index>".
func (s *server) sendShare(ctx context.Context, it pendingShare, peers []string) (queued []string, err error) {
	path, size, spooled := it.path, it.Size, ""
	if it.Folder {
		spooled, size, err = s.outbox.spool(func(w io.Writer) error { return zipDir(ctx, w, it.path) })
		if err != nil {
			return nil, err
		}
		defer os.Remove(spooled)
		path = spooled
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	queued = []string{}
	for i, p := range peers {
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
		waits, err := s.deliver(ctx, sendReq{
			ID: "share-" + it.ID + "-" + strconv.Itoa(i), Peer: tailcfg.StableNodeID(p),
			Name: it.Name, Size: size, Body: f, Spooled: spooled,
		})
		if err != nil {
			return nil, err
		}
		if waits {
			queued = append(queued, p)
		}
	}
	return queued, nil
}

// fileArgs picks the paths out of launch arguments (without the program name),
// skipping flags, their values and owldrop:// links. Relative paths are
// resolved against dir, where the command was run.
func fileArgs(args []string, dir string) []string {
	var out []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if strings.HasPrefix(a, "-") {
			// "-save-dir X": X belongs to the flag, it isn't something to send.
			if f := flag.Lookup(strings.TrimLeft(a, "-")); f != nil {
				if b, ok := f.Value.(interface{ IsBoolFlag() bool }); !ok || !b.IsBoolFlag() {
					i++
				}
			}
			continue
		}
		if a == "" || strings.HasPrefix(strings.ToLower(a), "owldrop:") {
			continue
		}
		if !filepath.IsAbs(a) {
			a = filepath.Join(dir, a)
		}
		out = append(out, a)
	}
	return out
}
