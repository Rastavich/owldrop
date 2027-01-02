package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func testRequest(t *testing.T, s *server, labels ...string) *dropLink {
	t.Helper()
	msg, items, err := newRequest("Hi <b>Priya</b>", labels)
	if len(items) == 0 || err != nil {
		t.Fatalf("items = %v, err = %v", items, err)
	}
	return s.drops.createRequest("Priya", time.Hour, msg, items)
}

// postItem uploads files for one item and returns the status and reply.
func postItem(t *testing.T, base, token, item string, files ...string) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for _, f := range files {
		fw, _ := w.CreateFormFile("file", f)
		fw.Write([]byte("data"))
	}
	w.Close()
	res, err := http.Post(base+"/drop/"+token+"/upload?item="+item, w.FormDataContentType(), &buf)
	if err != nil {
		t.Error(err)
		return 0, nil
	}
	defer res.Body.Close()
	var out map[string]any
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func getPage(t *testing.T, base, token string) string {
	t.Helper()
	res, err := http.Get(base + "/drop/" + token)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return string(b)
}

func TestRequestProgress(t *testing.T) {
	s, base := newDropTestServer(t)
	l := testRequest(t, s, "Passport scan", "Signed lease")

	page := getPage(t, base, l.Token)
	if !strings.Contains(page, "Hi &lt;b&gt;Priya&lt;/b&gt;") || strings.Count(page, "Not sent yet") != 2 {
		t.Fatalf("new request page:\n%s", page)
	}
	code, out := postItem(t, base, l.Token, "0", "secret-name.pdf", "back.pdf")
	if code != 200 || out["received"] != 2.0 {
		t.Fatalf("upload = %d %v", code, out)
	}
	if _, leaked := out["names"]; leaked {
		t.Fatalf("reply names the stored files: %v", out)
	}
	got := s.drops.get(l.Token)
	if !slices.Equal(got.Items[0].Files, []string{"secret-name.pdf", "back.pdf"}) || got.missing() != 1 {
		t.Fatalf("items = %+v", got.Items)
	}

	// Someone else opening the link learns that it arrived, not what it was,
	// and has no URL that serves it.
	page = getPage(t, base, l.Token)
	if !strings.Contains(page, "Received, 2 files") || strings.Contains(page, "secret-name") {
		t.Fatalf("page after upload:\n%s", page)
	}
	if p := getPage(t, base, l.Token+"/secret-name.pdf"); strings.Contains(p, "secret-name") || p == "data" {
		t.Fatalf("file reachable: %s", p)
	}

	for _, f := range s.drops.linkInbox() {
		if f.Request != "Passport scan" || f.Sender != "Priya" {
			t.Fatalf("inbox item = %+v", f)
		}
	}
	// The label survives a restart.
	again := newDropManager(filepath.Dir(s.drops.path))
	if f := again.file("back.pdf"); f == nil || f.Request != "Passport scan" {
		t.Fatalf("after restart: %+v", f)
	}
}

func TestRequestNeedsAnItem(t *testing.T) {
	s, base := newDropTestServer(t)
	l := testRequest(t, s, "Passport scan")
	for _, item := range []string{"", "1", "-1", "x"} {
		if code, _ := postItem(t, base, l.Token, item, "a.pdf"); code != 400 {
			t.Errorf("item %q = %d, want 400", item, code)
		}
	}
	if got := s.drops.get(l.Token); got.Uses != 0 || got.missing() != 1 {
		t.Fatalf("rejected uploads counted: %+v", got)
	}
}

// A file saved out of the inbox keeps its name on the checklist, so the next
// one with that name has to get another.
func TestRequestNamesStayUnique(t *testing.T) {
	s, base := newDropTestServer(t)
	l := testRequest(t, s, "Passport scan", "Signed lease")
	postItem(t, base, l.Token, "0", "scan.pdf")
	if _, err := s.linkSave("scan.pdf", t.TempDir()); err != nil {
		t.Fatal(err)
	}
	postItem(t, base, l.Token, "1", "scan.pdf")
	got := s.drops.get(l.Token)
	if got.Items[0].Files[0] != "scan.pdf" || got.Items[1].Files[0] != "scan (1).pdf" {
		t.Fatalf("items = %+v", got.Items)
	}
}

func TestRequestReopenAndClose(t *testing.T) {
	s, base := newDropTestServer(t)
	l := testRequest(t, s, "Passport scan")
	postItem(t, base, l.Token, "0", "blurry.jpg")
	if page := getPage(t, base, l.Token); !strings.Contains(page, "Everything has been received") {
		t.Fatalf("complete page:\n%s", page)
	}
	post := func(path, body string) int {
		req, _ := http.NewRequest("POST", base+"/api/droplinks/"+l.Token+path, strings.NewReader(body))
		req.Header.Set("X-Owldrop-Token", s.token)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	for body, want := range map[string]int{`{}`: 400, `{"item":1}`: 400, `{"item":0}`: 200} {
		if code := post("/reopen", body); code != want {
			t.Errorf("reopen %s = %d, want %d", body, code, want)
		}
	}
	if page := getPage(t, base, l.Token); !strings.Contains(page, "Not sent yet") {
		t.Fatalf("reopened page:\n%s", page)
	}
	if s.drops.file("blurry.jpg") == nil {
		t.Fatal("asking again deleted the file")
	}
	post("/revoke", "{}")
	if page := getPage(t, base, l.Token); !strings.Contains(page, "has been closed") || strings.Contains(page, "Passport") {
		t.Fatalf("closed page:\n%s", page)
	}
	if code, _ := postItem(t, base, l.Token, "0", "late.jpg"); code != http.StatusGone {
		t.Fatalf("upload to a closed request = %d", code)
	}
}

// Run with -race: uploads change the checklist while the app lists it.
func TestRequestConcurrentUploads(t *testing.T) {
	s, base := newDropTestServer(t)
	l := testRequest(t, s, "a", "b", "c", "d")
	events := s.hub.subscribeWeb()
	defer s.hub.unsubscribeWeb(events)
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			if code, out := postItem(t, base, l.Token, fmt.Sprint(i%4), "same.txt"); code != 200 {
				t.Errorf("upload = %d %v", code, out)
			}
		})
		wg.Go(func() { json.Marshal(s.drops.list()) })
	}
	wg.Wait()
	names := map[string]bool{}
	for _, it := range s.drops.get(l.Token).Items {
		for _, n := range it.Files {
			names[n] = true
		}
	}
	if len(names) != 8 {
		t.Fatalf("names = %v, want 8 distinct", names)
	}
	completed := 0
	for len(events) > 0 {
		if strings.Contains(string(<-events), `"completed":true`) {
			completed++
		}
	}
	if completed != 1 {
		t.Fatalf("completed announced %d times, want once", completed)
	}
}

func TestRequestUploadCeiling(t *testing.T) {
	s, base := newDropTestServer(t)
	l := testRequest(t, s, "a")
	for range requestUploadsPerItem {
		s.drops.useOnce(l.Token)
	}
	if code, _ := postItem(t, base, l.Token, "0", "x.txt"); code != http.StatusGone {
		t.Fatalf("upload past the ceiling = %d", code)
	}
}

func TestNewRequestLimits(t *testing.T) {
	_, items, err := newRequest(" hi ", []string{"", "  a \t b ", " "})
	if err != nil || len(items) != 1 || items[0].Label != "a b" {
		t.Fatalf("items = %v, err = %v", items, err)
	}
	for name, c := range map[string]struct {
		msg   string
		items []string
	}{
		"message only": {"hi", []string{" "}},
		"long message": {strings.Repeat("é", requestMaxMessage+1), []string{"a"}},
		"long item":    {"", []string{strings.Repeat("é", requestMaxLabel+1)}},
		"many items":   {"", slices.Repeat([]string{"a"}, requestMaxItems+1)},
	} {
		if _, _, err := newRequest(c.msg, c.items); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestMcpRequestFiles(t *testing.T) {
	s := newServerDir(&config{}, t.TempDir())
	call := func(items any) (any, error) {
		return s.mcpCallTool(t.Context(), "create_drop_link", map[string]any{"name": "Priya", "message": "For the lease", "items": items})
	}
	out, err := call([]any{"Passport scan", "Signed lease"})
	if err != nil {
		t.Fatal(err)
	}
	l := out.(map[string]any)["link"].(*dropLink)
	if l.Message != "For the lease" || len(l.Items) != 2 {
		t.Fatalf("link = %+v", l)
	}
	for _, bad := range []any{"Passport", []any{1.0}, []any{}} {
		if _, err := call(bad); err == nil {
			t.Errorf("items %v accepted", bad)
		}
	}
	if n := len(s.drops.list()); n != 1 {
		t.Fatalf("%d links, want 1", n)
	}
}

// A batch is all or nothing: a half-stored one would leave files nobody was
// told about.
func TestUploadFailureKeepsNothing(t *testing.T) {
	s, base := newDropTestServer(t)
	l := testRequest(t, s, "a")
	// "b.txt" can't be created: a folder is in its place.
	if err := os.MkdirAll(filepath.Join(s.drops.dir, l.Token, "b.txt"), 0o755); err != nil {
		t.Fatal(err)
	}
	if code, _ := postItem(t, base, l.Token, "0", "a.txt", "b.txt"); code != 400 {
		t.Fatalf("upload = %d", code)
	}
	if s.drops.file("a.txt") != nil || s.drops.get(l.Token).missing() != 1 {
		t.Fatal("failed upload left files behind")
	}
}
