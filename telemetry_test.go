package main

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// newTestTelemetry returns a sender for the given app version whose requests
// are captured instead of sent; sent() lists the event names posted so far.
func newTestTelemetry(version string) (tl *telemetry, sent func() []string) {
	var names []string
	tl = &telemetry{installID: "test", version: version}
	tl.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		var body struct {
			Events []tEvent `json:"events"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			return nil, err
		}
		for _, e := range body.Events {
			names = append(names, e.Name)
		}
		return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody}, nil
	})}
	tl.setEnabled(true)
	return tl, func() []string { return names }
}

func TestTelemetryHeartbeatOncePerUTCDay(t *testing.T) {
	tl, sent := newTestTelemetry("1.2.3")
	launch := time.Date(2026, 12, 23, 23, 58, 0, 0, time.UTC)
	for i := range 5 { // 23:58 … 00:02
		tl.heartbeat(launch.Add(time.Duration(i) * time.Minute))
	}
	tl.flushOnExit()
	if got := sent(); !slices.Equal(got, []string{"heartbeat", "heartbeat"}) {
		t.Fatalf("sent %v, want one heartbeat per UTC day", got)
	}
}

func TestTelemetryDevBuildNeverReports(t *testing.T) {
	tl, sent := newTestTelemetry("dev")
	tl.setEnabled(true) // toggling the setting must not bypass the check
	tl.heartbeat(time.Now())
	tl.event("file_sent")
	tl.flushOnExit()
	if got := sent(); len(got) != 0 {
		t.Fatalf("dev build sent %v", got)
	}
}

func TestTelemetryOptOutDiscardsBuffer(t *testing.T) {
	tl, sent := newTestTelemetry("1.2.3")
	tl.event("file_sent")
	tl.setEnabled(false)
	tl.flushOnExit()
	if got := sent(); len(got) != 0 {
		t.Fatalf("sent %v after opting out", got)
	}
}

func TestTelemetryExitDoesNotHangOnDeadNetwork(t *testing.T) {
	tl, _ := newTestTelemetry("1.2.3")
	release := make(chan struct{})
	defer close(release)
	tl.client.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
		<-release
		return nil, http.ErrHandlerTimeout
	})
	tl.event("file_sent")
	start := time.Now()
	tl.flushOnExit()
	if d := time.Since(start); d > telemetryExitTimeout+time.Second {
		t.Fatalf("exit took %v", d)
	}
}

func TestTelemetryDropLinkUploadIsNotAReceivedFile(t *testing.T) {
	old := tele
	defer func() { tele = old }()
	var sent func() []string
	tele, sent = newTestTelemetry("1.2.3")
	newTestHistory(t).recordArrivals([]waitingFile{
		{Name: "a.jpg"},
		{Name: "b.jpg", Source: "link"},
	})
	tele.flushOnExit()
	if got := sent(); !slices.Equal(got, []string{"file_received"}) {
		t.Fatalf("sent %v, want file_received for the Taildrop file only", got)
	}
}
