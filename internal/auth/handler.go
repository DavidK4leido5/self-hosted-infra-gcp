package auth

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

const (
	sessionCookieName = "session"
	sessionTTL        = 24 * time.Hour
)

// Store is the persistence the auth handler depends on.
type Store interface {
	UserByEmail(ctx context.Context, email string) (User, string, error)
	CreateSession(ctx context.Context, tokenHash []byte, userID int64, expiresAt time.Time) error
	UserBySession(ctx context.Context, tokenHash []byte) (User, error)
	DeleteSession(ctx context.Context, tokenHash []byte) error
}

type handler struct {
	store         Store
	secureCookies bool
}

// NewHandler returns the HTTP routes owned by the auth service.
func NewHandler(store Store, secureCookies bool) http.Handler {
	h := &handler{store: store, secureCookies: secureCookies}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz)
	mux.HandleFunc("POST /api/auth/login", h.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", h.handleLogout)
	mux.HandleFunc("GET /api/auth/me", h.handleMe)
	mux.HandleFunc("GET /internal/sessions/validate", h.handleValidateSession)
	return mux
}

func handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *handler) handleLogin(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 4096)

	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	email := strings.ToLower(strings.TrimSpace(req.Email))
	if email == "" || req.Password == "" {
		writeError(w, http.StatusBadRequest, "email and password are required")
		return
	}

	user, passwordHash, err := h.store.UserByEmail(r.Context(), email)
	if errors.Is(err, ErrNotFound) {
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}
	if err != nil {
		slog.Error("look up user failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not log in")
		return
	}

	ok, err := VerifyPassword(req.Password, passwordHash)
	if err != nil {
		slog.Error("verify password failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not log in")
		return
	}
	if !ok {
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}

	token, err := newSessionToken()
	if err != nil {
		slog.Error("create session token failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not log in")
		return
	}

	expiresAt := time.Now().Add(sessionTTL)
	if err := h.store.CreateSession(r.Context(), hashSessionToken(token), user.ID, expiresAt); err != nil {
		slog.Error("save session failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not log in")
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   h.secureCookies,
		SameSite: http.SameSiteLaxMode,
		Expires:  expiresAt,
		MaxAge:   int(sessionTTL.Seconds()),
	})

	writeJSON(w, http.StatusOK, user)
}

func (h *handler) handleLogout(w http.ResponseWriter, r *http.Request) {
	if token, ok := sessionFromRequest(r); ok {
		if err := h.store.DeleteSession(r.Context(), hashSessionToken(token)); err != nil {
			slog.Error("delete session failed", "err", err)
			writeError(w, http.StatusInternalServerError, "could not log out")
			return
		}
	}

	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   h.secureCookies,
		SameSite: http.SameSiteLaxMode,
		Expires:  time.Unix(1, 0),
		MaxAge:   -1,
	})
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) handleMe(w http.ResponseWriter, r *http.Request) {
	user, ok := h.sessionUser(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, user)
}

func (h *handler) handleValidateSession(w http.ResponseWriter, r *http.Request) {
	user, ok := h.sessionUser(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user_id": user.ID,
		"email":   user.Email,
	})
}

func (h *handler) sessionUser(w http.ResponseWriter, r *http.Request) (User, bool) {
	token, ok := sessionFromRequest(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return User{}, false
	}

	user, err := h.store.UserBySession(r.Context(), hashSessionToken(token))
	if errors.Is(err, ErrNotFound) {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return User{}, false
	}
	if err != nil {
		slog.Error("load session failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not verify session")
		return User{}, false
	}
	return user, true
}

func sessionFromRequest(r *http.Request) (string, bool) {
	c, err := r.Cookie(sessionCookieName)
	if err != nil || c.Value == "" {
		return "", false
	}
	return c.Value, true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
