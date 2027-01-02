package main

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// A file request is a drop link with a checklist: every upload answers one
// item, and both sides see what is still missing. It stays open until it
// expires or is closed, so a wrong file can be followed by the right one.

const (
	requestMaxItems       = 20
	requestMaxLabel       = 120  // characters
	requestMaxMessage     = 2000 // characters
	requestUploadsPerItem = 20   // the link is public, so there has to be a ceiling
)

type requestItem struct {
	Label string `json:"label"`
	// Files are the inbox names of what was uploaded for this item. They are
	// for the requester only: the public page shows just how many.
	Files []string `json:"files,omitempty"`
}

// newRequest checks a request's message and checklist. No items (after
// dropping blanks) makes it a plain drop link.
func newRequest(message string, labels []string) (string, []requestItem, error) {
	message = strings.TrimSpace(message)
	if utf8.RuneCountInString(message) > requestMaxMessage {
		return "", nil, fmt.Errorf("the message is too long (%d characters at most)", requestMaxMessage)
	}
	var items []requestItem
	for _, l := range labels {
		l = strings.Join(strings.Fields(l), " ")
		if l == "" {
			continue
		}
		if utf8.RuneCountInString(l) > requestMaxLabel {
			return "", nil, fmt.Errorf("an item is too long (%d characters at most)", requestMaxLabel)
		}
		items = append(items, requestItem{Label: l})
	}
	if len(items) > requestMaxItems {
		return "", nil, fmt.Errorf("too many items (%d at most)", requestMaxItems)
	}
	if message != "" && len(items) == 0 {
		return "", nil, errors.New("list at least one thing to ask for")
	}
	return message, items, nil
}

// missing counts the items nothing has been uploaded for.
func (l *dropLink) missing() int {
	n := 0
	for _, it := range l.Items {
		if len(it.Files) == 0 {
			n++
		}
	}
	return n
}

// createRequest makes a link from newRequest's results.
func (m *dropManager) createRequest(name string, ttl time.Duration, message string, items []requestItem) *dropLink {
	return m.add(dropLink{Name: name, Message: message, Items: items, MaxUses: len(items) * requestUploadsPerItem}, ttl)
}

// setItemFilesLocked replaces an item's files. Items are copied on write
// because get and list hand out shallow copies of the link.
func (m *dropManager) setItemFilesLocked(l *dropLink, item int, files []string) {
	l.Items = slices.Clone(l.Items)
	l.Items[item].Files = files
}

// fulfil files uploads under a request item. completed is true when they were
// the last thing missing.
func (m *dropManager) fulfil(token string, item int, lfs []*linkFile) (received int, completed bool) {
	m.mu.Lock()
	l := m.links[token]
	before := l.missing()
	files := slices.Clone(l.Items[item].Files)
	for _, lf := range lfs {
		lf.Request = l.Items[item].Label
		files = append(files, lf.Name)
	}
	m.setItemFilesLocked(l, item, files)
	completed = before > 0 && l.missing() == 0
	m.mu.Unlock()
	m.persist()
	return len(files), completed
}

// reopenItem asks for an item again, say because the scan was unreadable. The
// files that were sent are left alone.
func (m *dropManager) reopenItem(token string, item int) error {
	m.mu.Lock()
	l := m.links[token]
	if l == nil || item < 0 || item >= len(l.Items) {
		m.mu.Unlock()
		return errors.New("no such request item")
	}
	m.setItemFilesLocked(l, item, nil)
	m.mu.Unlock()
	m.persist()
	return nil
}

// requestLabel finds the item a stored file was uploaded for.
func (l *dropLink) requestLabel(name string) string {
	for _, it := range l.Items {
		if slices.Contains(it.Files, name) {
			return it.Label
		}
	}
	return ""
}
