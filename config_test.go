package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadConfigKeepsEverySetting(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	if err := os.MkdirAll(filepath.Dir(configPath()), 0o755); err != nil {
		t.Fatal(err)
	}
	// No token: loading mints one and rewrites the file, which must not reset
	// the other settings.
	old := `{"save_dir":"/srv/in","auto_save":true,"lan":true,"notify_save":false,"shortcut":"CmdOrCtrl+Shift+Space","trusted_domains":null}`
	if err := os.WriteFile(configPath(), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, pass := range []string{"first load", "after rewrite"} {
		c := loadConfig()
		if c.SaveDir != "/srv/in" || !c.AutoSave || !c.LAN || c.Shortcut != "CmdOrCtrl+Shift+Space" {
			t.Fatalf("%s: lost settings: %+v", pass, c)
		}
		if c.NotifySave || !c.NotifyArrival || !c.Telemetry {
			t.Fatalf("%s: saved value or default wrong: %+v", pass, c)
		}
		if c.Token == "" || c.InstallID == "" {
			t.Fatalf("%s: token or install id not minted", pass)
		}
	}
}

func TestMullvadFavoritePersists(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	s := newServerDir(loadConfig(), t.TempDir())
	post := func(body string) int {
		r := httptest.NewRequest(http.MethodPost, "/api/mullvad/favorite", strings.NewReader(body))
		r.Host = "127.0.0.1"
		r.Header.Set("X-Owldrop-Token", s.token)
		w := httptest.NewRecorder()
		s.routes().ServeHTTP(w, r)
		return w.Code
	}
	for _, body := range []string{`{"id":"n1","favorite":true}`, `{"id":"n2","favorite":true}`, `{"id":"n1","favorite":false}`} {
		if code := post(body); code != http.StatusOK {
			t.Fatalf("%s: status %d", body, code)
		}
	}
	if code := post(`{"favorite":true}`); code != http.StatusBadRequest {
		t.Fatalf("missing id: status %d, want 400", code)
	}
	if got := loadConfig().MullvadFavorites; len(got) != 1 || !got["n2"] {
		t.Fatalf("favourites after restart = %v, want only n2", got)
	}
}
