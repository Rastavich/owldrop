package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

// fakeDaemon stands in for tailscaled: one peer ("laptop"), an empty inbox,
// and a log of what was pushed.
type fakeDaemon struct {
	mu      sync.Mutex
	online  bool
	fail    bool          // refuse pushes
	hang    chan struct{} // when set, pushes block until it closes
	pushed  map[string][]byte
	pushes  int
	started chan struct{} // one value per push that began
	aborted chan struct{} // one value per push that was cut off
}

func startFakeDaemon(t *testing.T, online bool) *fakeDaemon {
	t.Helper()
	d := &fakeDaemon{online: online, pushed: map[string][]byte{}, started: make(chan struct{}, 100), aborted: make(chan struct{}, 100)}
	dir, err := os.MkdirTemp("", "ts") // t.TempDir can exceed the socket path limit
	if err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(dir, "s")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: d}
	go srv.Serve(ln)
	old := tsClient
	tsClient = &local.Client{Socket: sock, UseSocketOnly: true}
	t.Cleanup(func() {
		tsClient = old
		srv.Close()
		os.RemoveAll(dir)
	})
	return d
}

func (d *fakeDaemon) set(fn func()) { d.mu.Lock(); fn(); d.mu.Unlock() }

func (d *fakeDaemon) got(name string) (string, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	b, ok := d.pushed[name]
	return string(b), ok
}

func (d *fakeDaemon) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	online, fail, hang := d.online, d.fail, d.hang
	d.mu.Unlock()
	path := strings.TrimPrefix(r.URL.Path, "/localapi/v0/")
	switch {
	case path == "file-targets":
		json.NewEncoder(w).Encode([]apitype.FileTarget{{Node: &tailcfg.Node{StableID: "n1", ComputedName: "laptop"}}})
	case path == "status":
		json.NewEncoder(w).Encode(&ipnstate.Status{
			Self: &ipnstate.PeerStatus{HostName: "nas", OS: "linux"},
			Peer: map[key.NodePublic]*ipnstate.PeerStatus{
				key.NewNode().Public(): {ID: "n1", HostName: "laptop", OS: "linux", Online: online},
			},
		})
	case path == "files/":
		io.WriteString(w, "[]")
	case strings.HasPrefix(path, "file-put/n1/"):
		d.set(func() { d.pushes++ })
		b, err := io.ReadAll(r.Body) // first: a disconnect only shows once the body is read
		d.started <- struct{}{}
		if hang != nil {
			select {
			case <-hang:
			case <-r.Context().Done():
				d.aborted <- struct{}{}
				return
			}
		}
		if fail || err != nil {
			http.Error(w, "peer refused", http.StatusBadGateway)
			return
		}
		d.set(func() { d.pushed[strings.TrimPrefix(path, "file-put/n1/")] = b })
	default:
		http.NotFound(w, r)
	}
}

func newSendTestServer(t *testing.T) (*server, string) {
	t.Helper()
	data := t.TempDir()
	return newServerDir(&config{SaveDir: t.TempDir()}, data), data
}

// call makes an authenticated request and decodes the JSON answer.
func call(t *testing.T, s *server, method, url, contentType string, body io.Reader) (int, map[string]any) {
	t.Helper()
	r := httptest.NewRequest(method, "http://localhost"+url, body)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("X-Owldrop-Token", s.token)
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	w := httptest.NewRecorder()
	s.routes().ServeHTTP(w, r)
	out := map[string]any{}
	json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for: %s", what)
}

// leftovers lists what is in the outbox folder besides the index.
func leftovers(t *testing.T, s *server) []string {
	t.Helper()
	entries, _ := os.ReadDir(s.outbox.dir)
	var out []string
	for _, e := range entries {
		if e.Name() != "outbox.json" {
			out = append(out, e.Name())
		}
	}
	return out
}

func TestSendToThisMachine(t *testing.T) {
	startFakeDaemon(t, true)
	s, data := newSendTestServer(t)

	_, res := call(t, s, "GET", "/api/devices", "", nil)
	if first := res["devices"].([]any)[0].(map[string]any); first["id"] != "self" || first["name"] != "nas" || first["self"] != true {
		t.Fatalf("first target = %v", first)
	}

	for _, body := range []string{"one", "two"} { // same name twice: both are kept
		if code, res := call(t, s, "POST", "/api/send?id=a&peer=self&name=a.txt", "", strings.NewReader(body)); code != 200 || res["queued"] != false {
			t.Fatalf("send = %d %v", code, res)
		}
	}
	files := s.drops.linkInbox()
	if len(files) != 2 || files[0].Name != "a.txt" || files[1].Name != "a (1).txt" || files[0].Source != "local" {
		t.Fatalf("inbox = %+v", files)
	}
	if left := leftovers(t, s); len(left) != 0 {
		t.Fatalf("spool files left behind: %v", left)
	}
	s.history.mu.Lock()
	n := len(s.history.events)
	s.history.mu.Unlock()
	if n != 2 {
		t.Fatalf("history has %d arrivals, want 2", n)
	}

	// Survives a restart, and saves and deletes like any inbox file.
	s = newServerDir(s.cfg, data)
	if code, res := call(t, s, "POST", "/api/save", "application/json", strings.NewReader(`{"name":"a (1).txt","source":"local"}`)); code != 200 {
		t.Fatalf("save = %d %v", code, res)
	}
	if b, _ := os.ReadFile(filepath.Join(s.cfg.SaveDir, "a (1).txt")); string(b) != "two" {
		t.Fatalf("saved %q", b)
	}
	if code, _ := call(t, s, "POST", "/api/delete", "application/json", strings.NewReader(`{"name":"a.txt","source":"local"}`)); code != 200 {
		t.Fatalf("delete = %d", code)
	}
	if left := s.drops.linkInbox(); len(left) != 0 {
		t.Fatalf("inbox after save and delete = %+v", left)
	}
}

func TestSendToThisMachineAutoSaves(t *testing.T) {
	startFakeDaemon(t, true)
	s, _ := newSendTestServer(t)
	s.cfg.AutoSave = true
	call(t, s, "POST", "/api/send?id=a&peer=self&name=a.txt", "", strings.NewReader("hi"))
	eventually(t, "auto-save", func() bool {
		s.autosaveMu.Lock()
		defer s.autosaveMu.Unlock()
		b, _ := os.ReadFile(filepath.Join(s.cfg.SaveDir, "a.txt"))
		return string(b) == "hi" && len(s.drops.linkInbox()) == 0 && len(s.autosaving) == 0
	})
}

func TestSendRejectsPathNames(t *testing.T) {
	startFakeDaemon(t, true)
	s, _ := newSendTestServer(t)
	for _, url := range []string{"/api/send?id=a&peer=self&name=..%2Fx", "/api/send/folder?id=a&peer=self&name=..%2Fx"} {
		if code, _ := call(t, s, "POST", url, "multipart/form-data; boundary=x", strings.NewReader("")); code != 400 {
			t.Errorf("%s = %d, want 400", url, code)
		}
	}
}

func zipNames(t *testing.T, b string) map[string]string {
	t.Helper()
	zr, err := zip.NewReader(strings.NewReader(b), int64(len(b)))
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, f := range zr.File {
		rc, _ := f.Open()
		c, _ := io.ReadAll(rc)
		rc.Close()
		out[f.Name] = string(c)
	}
	return out
}

func TestSendFolderUpload(t *testing.T) {
	d := startFakeDaemon(t, true)
	s, _ := newSendTestServer(t)
	form := func(paths ...string) (string, io.Reader) {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		for _, p := range paths {
			mw.WriteField("path", p)
			mw.WriteField("mtime", "1700000000000")
			fw, _ := mw.CreateFormFile("file", filepath.Base(p))
			io.WriteString(fw, "data of "+p)
		}
		mw.Close()
		return mw.FormDataContentType(), &buf
	}
	ct, body := form("Trip/a.txt", "Trip/sub/b.txt", "../../evil.txt")
	if code, res := call(t, s, "POST", "/api/send/folder?id=a&peer=n1&name=Trip", ct, body); code != 200 {
		t.Fatalf("send = %d %v", code, res)
	}
	sent, ok := d.got("Trip.zip")
	if !ok {
		t.Fatal("Trip.zip was not sent")
	}
	names := zipNames(t, sent)
	if len(names) != 3 || names["Trip/a.txt"] != "data of Trip/a.txt" || names["Trip/sub/b.txt"] == "" || names["evil.txt"] == "" {
		t.Fatalf("zip = %v", names)
	}
	ct, body = form()
	if code, res := call(t, s, "POST", "/api/send/folder?id=a&peer=n1&name=Empty", ct, body); code != 400 || res["error"] != errEmptyFolder.Error() {
		t.Fatalf("empty folder = %d %v", code, res)
	}
	if left := leftovers(t, s); len(left) != 0 {
		t.Fatalf("spool files left behind: %v", left)
	}
}

// A folder handed over by the OS goes to every target from one zip: here this
// machine, and a device that has to wait.
func TestShareFolderToSelfAndOffline(t *testing.T) {
	startFakeDaemon(t, false)
	s, _ := newSendTestServer(t)
	dir := filepath.Join(t.TempDir(), "Trip")
	os.MkdirAll(filepath.Join(dir, "sub"), 0o755)
	os.WriteFile(filepath.Join(dir, "sub", "b.txt"), []byte("b"), 0o644)
	if err := os.Symlink("/etc/passwd", filepath.Join(dir, "link")); err != nil {
		t.Skip(err)
	}
	s.enqueueShare([]string{dir})
	it := s.pendingShares()[0]
	code, res := call(t, s, "POST", "/api/share/send", "application/json", strings.NewReader(`{"id":"`+it.ID+`","peers":["self","n1"]}`))
	if code != 200 || len(res["queued"].([]any)) != 1 {
		t.Fatalf("send = %d %v", code, res)
	}
	lf := s.drops.file("Trip.zip")
	if lf == nil {
		t.Fatal("not in the inbox")
	}
	for _, p := range []string{lf.Path, s.outbox.dataPath(s.outbox.list()[0].ID)} {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if names := zipNames(t, string(b)); len(names) != 1 || names["Trip/sub/b.txt"] != "b" {
			t.Fatalf("zip = %v", names) // the symlink must not be followed
		}
	}
	if left := leftovers(t, s); len(left) != 1 { // the queued copy only
		t.Fatalf("outbox folder = %v", left)
	}
}

func TestQueueWaitsForDeviceAcrossRestart(t *testing.T) {
	d := startFakeDaemon(t, false)
	s, data := newSendTestServer(t)
	if code, res := call(t, s, "POST", "/api/send?id=a&peer=n1&name=a.txt", "", strings.NewReader("hello")); code != 200 || res["queued"] != true {
		t.Fatalf("send = %d %v", code, res)
	}
	s.outboxTick(t.Context())
	if d.pushes != 0 {
		t.Fatal("pushed to an offline device")
	}

	os.WriteFile(filepath.Join(s.outbox.dir, "spool-crashed"), nil, 0o600)
	s = newServerDir(s.cfg, data)
	if got := s.outbox.list(); len(got) != 1 || got[0].PeerName != "laptop" || !got[0].Offline {
		t.Fatalf("after restart = %+v", got)
	}
	if left := leftovers(t, s); len(left) != 1 {
		t.Fatalf("crashed spool not cleaned up: %v", left)
	}

	d.set(func() { d.online = true })
	s.outboxTick(t.Context())
	eventually(t, "delivery", func() bool { return len(s.outbox.list()) == 0 })
	if got, _ := d.got("a.txt"); got != "hello" {
		t.Fatalf("delivered %q", got)
	}
	if left := leftovers(t, s); len(left) != 0 {
		t.Fatalf("copy left behind: %v", left)
	}
}

func TestQueueRetriesThenFails(t *testing.T) {
	d := startFakeDaemon(t, true)
	d.fail = true
	s, _ := newSendTestServer(t)

	// A direct send reports the failure; it isn't queued behind the user's back.
	if code, _ := call(t, s, "POST", "/api/send?id=a&peer=n1&name=a.txt", "", strings.NewReader("x")); code == 200 {
		t.Fatal("failed send reported success")
	}
	if len(s.outbox.list()) != 0 {
		t.Fatal("failed send was queued")
	}

	if code, res := call(t, s, "POST", "/api/send?id=a&peer=n1&name=a.txt&queue=1", "", strings.NewReader("x")); code != 200 || res["queued"] != true {
		t.Fatalf("queue = %d %v", code, res)
	}
	id := s.outbox.list()[0].ID
	for i := 1; i <= outboxMaxAttempts; i++ {
		s.outboxTick(t.Context())
		eventually(t, "attempt", func() bool { it := s.outbox.list()[0]; return it.Attempts == i && it.State != outboxSending })
		s.outboxTick(t.Context()) // backing off: must not try again yet
		if it := s.outbox.list()[0]; it.State == outboxSending {
			t.Fatal("no backoff between attempts")
		}
		s.outbox.update(id, func(it *outboxItem) { it.Next = time.Time{} })
	}
	if it := s.outbox.list()[0]; it.State != outboxFailed || it.Err == "" {
		t.Fatalf("after all attempts = %+v", it)
	}

	d.set(func() { d.fail = false })
	if code, _ := call(t, s, "POST", "/api/outbox/"+id+"/retry", "", nil); code != 200 {
		t.Fatalf("retry = %d", code)
	}
	s.outboxTick(t.Context())
	eventually(t, "delivery after retry", func() bool { return len(s.outbox.list()) == 0 })
}

func TestQueueCancelWhileSending(t *testing.T) {
	d := startFakeDaemon(t, true)
	d.hang = make(chan struct{})
	s, _ := newSendTestServer(t)
	for _, n := range []string{"a.txt", "b.txt"} {
		call(t, s, "POST", "/api/send?id=a&peer=n1&queue=1&name="+n, "", strings.NewReader("x"))
	}
	s.outboxTick(t.Context())
	<-d.started
	s.outboxTick(t.Context())
	if got := s.outbox.list(); got[0].State != outboxSending || got[1].State != outboxWaiting {
		t.Fatalf("want one send at a time per device: %+v", got)
	}
	if code, _ := call(t, s, "DELETE", "/api/outbox/"+s.outbox.list()[0].ID, "", nil); code != 200 {
		t.Fatalf("cancel = %d", code)
	}
	if code, _ := call(t, s, "DELETE", "/api/outbox/nope", "", nil); code != 404 {
		t.Fatalf("cancel unknown = %d", code)
	}
	<-d.aborted
	d.set(func() { d.hang = nil })
	s.outboxTick(t.Context())
	eventually(t, "the next item", func() bool { return len(s.outbox.list()) == 0 })
	if _, ok := d.got("a.txt"); ok {
		t.Fatal("cancelled file was delivered")
	}
	if left := leftovers(t, s); len(left) != 0 {
		t.Fatalf("copies left behind: %v", left)
	}
}

func TestQueueLimits(t *testing.T) {
	startFakeDaemon(t, false)
	s, _ := newSendTestServer(t)
	send := func() (int, map[string]any) {
		return call(t, s, "POST", "/api/send?id=a&peer=n1&name=a.txt", "", strings.NewReader("hello"))
	}
	send()
	id := s.outbox.list()[0].ID
	s.outbox.update(id, func(it *outboxItem) { it.Size = outboxMaxBytes - 2 })
	if code, res := send(); code == 200 || !strings.Contains(res["error"].(string), "full") {
		t.Fatalf("over the limit = %d %v", code, res)
	}
	s.outbox.update(id, func(it *outboxItem) { it.Queued = time.Now().Add(-outboxMaxAge - time.Hour) })
	s.outboxTick(t.Context())
	if len(s.outbox.list()) != 0 || len(leftovers(t, s)) != 0 {
		t.Fatal("expired item was kept")
	}
	s.history.mu.Lock()
	defer s.history.mu.Unlock()
	if ev := s.history.events; len(ev) != 1 || ev[0].Kind != "send_failed" {
		t.Fatalf("history = %+v", ev)
	}
}

func TestPushStalls(t *testing.T) {
	d := startFakeDaemon(t, true)
	d.hang = make(chan struct{})
	defer close(d.hang)
	old := pushStall
	pushStall = 300 * time.Millisecond
	defer func() { pushStall = old }()
	s, _ := newSendTestServer(t)
	err := s.push(t.Context(), "a", "n1", "a.txt", 1, strings.NewReader("x"), nil)
	if err != errPushStalled {
		t.Fatalf("err = %v, want %v", err, errPushStalled)
	}
}
