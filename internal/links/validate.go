package links

import (
	"errors"
	"net/url"
	"strings"
)

const maxURLBytes = 2048

func normalizeURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("url is required")
	}
	if len(raw) > maxURLBytes {
		return "", errors.New("url is too long")
	}

	u, err := url.Parse(raw)
	if err != nil {
		return "", errors.New("url is not valid")
	}
	u.Scheme = strings.ToLower(u.Scheme)
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", errors.New("url must start with http:// or https://")
	}
	if u.Hostname() == "" {
		return "", errors.New("url must include a host")
	}
	return u.String(), nil
}
