package main

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"io/fs"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"tailscale.com/tailcfg"
)

// Taildrop only moves single files, so a folder travels as "<folder>.zip".

var errEmptyFolder = errors.New("that folder is empty")

// zipDir writes the regular files under root as <folder>/<path>. Symlinks are
// skipped: following them could leave the folder or loop.
func zipDir(ctx context.Context, w io.Writer, root string) error {
	zw := zip.NewWriter(w)
	top := filepath.Base(root)
	n := 0
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		n++
		// Stop at the size seen now: a growing file (a log, or this very zip)
		// would never end.
		return zipEntry(zw, top+"/"+filepath.ToSlash(rel), info.ModTime(), io.LimitReader(f, info.Size()))
	})
	if err != nil {
		return err
	}
	if n == 0 {
		return errEmptyFolder
	}
	return zw.Close()
}

// zipUpload writes a browser's folder upload: for every file a "path" and an
// "mtime" (ms) field, then the "file" part. Streamed, so nothing is spooled twice.
func zipUpload(w io.Writer, mr *multipart.Reader) error {
	zw := zip.NewWriter(w)
	path, mtime, n := "", time.Now(), 0
	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		switch p.FormName() {
		case "path", "mtime":
			b, err := io.ReadAll(io.LimitReader(p, 32<<10))
			if err != nil {
				return err
			}
			if p.FormName() == "path" {
				path = sanitizeZipPath(string(b))
			} else if ms, err := strconv.ParseInt(string(b), 10, 64); err == nil {
				mtime = time.UnixMilli(ms)
			}
		case "file":
			if path == "" {
				return errors.New("file without a path")
			}
			if err := zipEntry(zw, path, mtime, p); err != nil {
				return err
			}
			path, mtime = "", time.Now()
			n++
		}
	}
	if n == 0 {
		return errEmptyFolder
	}
	return zw.Close()
}

func zipEntry(zw *zip.Writer, name string, mtime time.Time, r io.Reader) error {
	w, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: mtime})
	if err != nil {
		return err
	}
	_, err = io.Copy(w, r)
	return err
}

// deliverSpooled delivers an outbox spool file; the caller still removes it.
func (s *server) deliverSpooled(ctx context.Context, q sendReq) (queued bool, err error) {
	f, err := os.Open(q.Spooled)
	if err != nil {
		return false, err
	}
	defer f.Close()
	q.Body = f
	return s.deliver(ctx, q)
}

// handleSendFolder zips an uploaded folder and sends it like a file.
func (s *server) handleSendFolder(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	id, peer, name := v.Get("id"), v.Get("peer"), v.Get("name")+".zip"
	if id == "" || peer == "" || v.Get("name") == "" || !validBaseName(name) {
		http.Error(w, "id, peer and a folder name required", http.StatusBadRequest)
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	path, size, err := s.outbox.spool(func(w io.Writer) error { return zipUpload(w, mr) })
	if err != nil {
		writeJSONStatus(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	defer os.Remove(path)
	queued, err := s.deliverSpooled(r.Context(), sendReq{
		ID: id, Peer: tailcfg.StableNodeID(peer), Name: name, Size: size, Spooled: path, Queue: v.Has("queue"),
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "queued": queued})
}

// handlePickFolder opens the desktop's own folder dialog and returns the
// choice as a pending share. Only for the person at this machine.
func (s *server) handlePickFolder(w http.ResponseWriter, r *http.Request) {
	if s.pickFolder == nil || !peerIsLoopback(r) {
		http.Error(w, "only available in the desktop app", http.StatusNotFound)
		return
	}
	dir, err := s.pickFolder()
	if err != nil {
		writeErr(w, err)
		return
	}
	if dir == "" { // dialog cancelled
		writeJSON(w, map[string]any{"files": []pendingShare{}})
		return
	}
	writeJSON(w, map[string]any{"files": s.addShares([]string{dir})})
}
