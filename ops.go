package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"time"

	"tailscale.com/tailcfg"
)

// saveOne streams an inbox file out of the daemon into dir, broadcasting
// progress to the UI hub as it goes. The file stays in the daemon inbox
// until the save fully succeeds (see tsSaveFile).
func (s *server) saveOne(ctx context.Context, name, dir string, onProgress func(written, size int64)) (string, error) {
	var lastEmit time.Time
	path, _, err := tsSaveFile(ctx, name, dir, func(w, sz int64) {
		if onProgress != nil {
			onProgress(w, sz)
		}
		if now := time.Now(); now.Sub(lastEmit) >= 150*time.Millisecond {
			lastEmit = now
			s.hub.broadcast(saveEvent{Type: "save", Name: name, Written: w, Size: sz})
		}
	})
	if err != nil {
		s.hub.broadcast(saveEvent{Type: "save", Name: name, Done: true, Err: err.Error()})
		return "", err
	}
	s.hub.broadcast(saveEvent{Type: "save", Name: name, Done: true, Path: path})
	s.history.recordSaved(name, path)
	s.broadcastInboxNow()
	return path, nil
}

// sendOne pushes a file to a peer and reports the outcome (UI, history,
// phone push). size -1 means unknown.
func (s *server) sendOne(ctx context.Context, id string, peer tailcfg.StableNodeID, name string, size int64, body io.Reader, onProgress func(sent int64)) error {
	var sent int64
	err := s.push(ctx, id, peer, name, size, body, func(n int64) {
		sent = n
		if onProgress != nil {
			onProgress(n)
		}
	})
	if err != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	peerName, peerOS := peerDisplayInfo(peer)
	s.finishSend(id, peer, peerName, peerOS, name, sent, size, err)
	return err
}

// finishSend reports a send's final outcome.
func (s *server) finishSend(id string, peer tailcfg.StableNodeID, peerName, peerOS, name string, sent, size int64, err error) {
	ev := sendEvent{Type: "send", ID: id, Peer: peer, Name: name, Sent: sent, Size: size, Done: true}
	if err != nil {
		ev.Err = err.Error()
	}
	s.hub.broadcast(ev)
	s.history.recordSend(peerName, peerOS, name, size, err)
	if err == nil {
		s.ntfySendDone(peerName, peerOS, name, size)
	}
}

// pushStall is how long a push may sit without moving a byte. A device that
// fell asleep can still look online, and the daemon would wait on it forever.
var pushStall = 2 * time.Minute

var errPushStalled = errors.New("the device stopped responding")

// push makes one attempt at sending a file via the local daemon, broadcasting
// progress but not the outcome.
func (s *server) push(ctx context.Context, id string, peer tailcfg.StableNodeID, name string, size int64, body io.Reader, onProgress func(sent int64)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cr := &countingReader{r: body}
	done := make(chan error, 1)
	go func() {
		done <- tsClient.PushFile(ctx, peer, size, name, cr)
	}()

	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	var last int64
	moved := time.Now()
	for {
		select {
		case err := <-done:
			if onProgress != nil {
				onProgress(cr.n.Load())
			}
			return err
		case now := <-ticker.C:
			n := cr.n.Load()
			if n == last {
				if now.Sub(moved) > pushStall {
					return errPushStalled
				}
				continue
			}
			last, moved = n, now
			if onProgress != nil {
				onProgress(n)
			}
			s.hub.broadcast(sendEvent{Type: "send", ID: id, Peer: peer, Name: name, Sent: n, Size: size})
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// peerDisplayInfo resolves a StableNodeID to the device name and OS shown in
// the UI (falling back to the raw ID when the tailnet lookup fails).
func peerDisplayInfo(peer tailcfg.StableNodeID) (name, osName string) {
	cctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if devs, err := tsDevices(cctx); err == nil {
		for _, d := range devs {
			if d.ID == peer {
				return d.Name, d.OS
			}
		}
	}
	return string(peer), ""
}

// deleteInboxFile discards an inbox file, then pushes a fresh inbox snapshot
// to all clients right away (the watcher's long-poll can take up to 30s to
// notice a deletion).
func (s *server) deleteInboxFile(ctx context.Context, name string) error {
	if err := tsDeleteFile(ctx, name); err != nil {
		return err
	}
	s.history.recordDeleted(name)
	s.broadcastInboxNow()
	return nil
}

// broadcastInboxNow fetches the current inbox (waitsec=0, so it returns
// immediately) and broadcasts it, keeping the UI in sync right after local
// mutations instead of waiting for the daemon's long-poll to fire.
func (s *server) broadcastInboxNow() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if files, err := s.combinedInbox(ctx); err == nil {
		s.hub.broadcast(inboxEvent{Type: "inbox", Files: files})
	}
}

// fmtSize renders a byte count the way the UI does (KiB/MiB/GiB/TiB).
func fmtSize(n int64) string {
	if n < 1024 {
		return fmt.Sprintf("%d B", n)
	}
	units := []string{"KiB", "MiB", "GiB", "TiB"}
	v := float64(n)
	i := -1
	for v >= 1024 && i < len(units)-1 {
		v /= 1024
		i++
	}
	if v >= 100 {
		return fmt.Sprintf("%.0f %s", v, units[i])
	}
	return fmt.Sprintf("%.1f %s", v, units[i])
}
