package links

import (
	"context"
	"crypto/rand"
	"encoding/base32"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ErrNotFound = errors.New("link not found")

type Link struct {
	Code      string    `json:"code"`
	URL       string    `json:"url"`
	CreatedAt time.Time `json:"created_at"`
}

type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

var codeEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

func newCode() (string, error) {
	b := make([]byte, 5)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate code: %w", err)
	}
	return strings.ToLower(codeEncoding.EncodeToString(b)), nil
}

func (s *PostgresStore) Create(ctx context.Context, targetURL string) (Link, error) {
	for attempt := 0; attempt < 3; attempt++ {
		code, err := newCode()
		if err != nil {
			return Link{}, err
		}

		var link Link
		err = s.pool.QueryRow(ctx, `
			INSERT INTO links (code, target_url)
			VALUES ($1, $2)
			RETURNING code, target_url, created_at`,
			code, targetURL,
		).Scan(&link.Code, &link.URL, &link.CreatedAt)
		if err == nil {
			return link, nil
		}

		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			continue
		}
		return Link{}, fmt.Errorf("insert link: %w", err)
	}
	return Link{}, errors.New("could not allocate a unique code")
}

func (s *PostgresStore) GetByCode(ctx context.Context, code string) (Link, error) {
	var link Link
	err := s.pool.QueryRow(ctx, `
		SELECT code, target_url, created_at
		FROM links
		WHERE code = $1`,
		code,
	).Scan(&link.Code, &link.URL, &link.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Link{}, ErrNotFound
	}
	if err != nil {
		return Link{}, fmt.Errorf("get link: %w", err)
	}
	return link, nil
}
