package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestFileArgsSkipsFlags(t *testing.T) {
	// test.run takes a value and test.v doesn't, like -save-dir and -lan.
	dir := t.TempDir()
	abs := filepath.Join(dir, "a.pdf")
	got := fileArgs([]string{"-test.v", abs, "--test.run", "/skipped", "-test.run=x", "b.pdf", "", "owldrop://x"}, dir)
	if want := []string{abs, filepath.Join(dir, "b.pdf")}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestEnqueueShareIgnoresMissing(t *testing.T) {
	s := newServerDir(&config{SaveDir: t.TempDir()}, t.TempDir())
	s.enqueueShare([]string{"/no/such/file.bin", "/"})
	if n := len(s.pendingShares()); n != 0 {
		t.Fatalf("pending = %d, want 0", n)
	}
	f := filepath.Join(t.TempDir(), "hello.txt")
	if err := os.WriteFile(f, []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}
	s.enqueueShare([]string{f})
	got := s.pendingShares()
	if len(got) != 1 || got[0].Name != "hello.txt" || got[0].Size != 2 {
		t.Fatalf("pending = %+v", got)
	}
	if _, ok := s.takeShare(got[0].ID); !ok {
		t.Fatal("take missed")
	}
	if len(s.pendingShares()) != 0 {
		t.Fatal("queue not empty after take")
	}
}
