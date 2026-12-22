package links

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type fakeStore struct {
	links map[string]Link
	next  int
}

func newFakeStore() *fakeStore {
	return &fakeStore{links: make(map[string]Link)}
}

func (f *fakeStore) Create(_ context.Context, targetURL string) (Link, error) {
	f.next++
	link := Link{
		Code:      fmt.Sprintf("code%d", f.next),
		URL:       targetURL,
		CreatedAt: time.Now().UTC(),
	}
	f.links[link.Code] = link
	return link, nil
}

func (f *fakeStore) GetByCode(_ context.Context, code string) (Link, error) {
	link, ok := f.links[code]
	if !ok {
		return Link{}, ErrNotFound
	}
	return link, nil
}

func TestHealthz(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()

	NewHandler(newFakeStore()).ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}

	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if body["status"] != "ok" {
		t.Fatalf("status field = %q, want %q", body["status"], "ok")
	}
}

func TestCreateLink(t *testing.T) {
	store := newFakeStore()
	req := httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"https://example.com/a/long/path"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	NewHandler(store).ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d; body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}

	var got Link
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if got.Code == "" {
		t.Fatal("code is empty")
	}
	if got.URL != "https://example.com/a/long/path" {
		t.Fatalf("url = %q", got.URL)
	}
	if _, ok := store.links[got.Code]; !ok {
		t.Fatalf("store does not contain code %q", got.Code)
	}
}

func TestCreateLinkRejectsInvalidURL(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"ftp://example.com/file"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	NewHandler(newFakeStore()).ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusBadRequest)
	}
}

func TestRedirect(t *testing.T) {
	store := newFakeStore()
	store.links["abc12345"] = Link{
		Code:      "abc12345",
		URL:       "https://example.com/landing",
		CreatedAt: time.Now().UTC(),
	}

	req := httptest.NewRequest(http.MethodGet, "/abc12345", nil)
	rec := httptest.NewRecorder()

	NewHandler(store).ServeHTTP(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusFound)
	}
	if got := rec.Header().Get("Location"); got != "https://example.com/landing" {
		t.Fatalf("Location = %q", got)
	}
}

func TestRedirectNotFound(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/missing", nil)
	rec := httptest.NewRecorder()

	NewHandler(newFakeStore()).ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}
