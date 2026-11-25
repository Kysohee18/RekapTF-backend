package main

import (
	"context"
	"crypto/rsa"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	googleCertsURL      = "https://www.googleapis.com/oauth2/v3/certs"
	googleKeyMaxAge     = 6 * time.Hour
	googleKeyMinAge     = 5 * time.Minute
	googleKeyMaxBody    = 64 << 10
	googleKeyRetryDelay = time.Minute
)

// googleKeyCache menyimpan kunci publik Google dan menyegarkan saat kedaluwarsa.
type googleKeyCache struct {
	mu      sync.Mutex
	client  *http.Client
	url     string
	keys    map[string]*rsa.PublicKey
	expiry  time.Time
	retryAt time.Time
	now     func() time.Time
}

func newGoogleKeyCache(client *http.Client, url string) *googleKeyCache {
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}
	if url == "" {
		url = googleCertsURL
	}
	return &googleKeyCache{client: client, url: url, now: time.Now}
}

// key mengembalikan kunci untuk kid tertentu, memakai cache bila masih segar.
func (c *googleKeyCache) key(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	now := c.now()
	if len(c.keys) > 0 && now.Before(c.expiry) {
		if key, ok := c.keys[kid]; ok {
			return key, nil
		}
	}
	if now.Before(c.retryAt) {
		return nil, errGoogleKeySet
	}
	keys, maxAge, err := c.download(ctx)
	if err != nil {
		c.retryAt = now.Add(googleKeyRetryDelay)
		return nil, err
	}
	c.keys = keys
	c.expiry = now.Add(maxAge)
	if key, ok := keys[kid]; ok {
		return key, nil
	}
	// kid tidak dikenal meski kunci baru diambil: kemungkinan token lama.
	return nil, errGoogleKeySet
}

func (c *googleKeyCache) download(ctx context.Context) (map[string]*rsa.PublicKey, time.Duration, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.url, nil)
	if err != nil {
		return nil, 0, errGoogleKeySet
	}
	request.Header.Set("Accept", "application/json")
	response, err := c.client.Do(request)
	if err != nil {
		return nil, 0, errGoogleKeySet
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, 0, errGoogleKeySet
	}
	payload, err := io.ReadAll(io.LimitReader(response.Body, googleKeyMaxBody))
	if err != nil {
		return nil, 0, errGoogleKeySet
	}
	keys, err := parseGoogleJWKS(payload)
	if err != nil {
		return nil, 0, err
	}
	return keys, cacheAge(response.Header.Get("Cache-Control")), nil
}

// cacheAge mengikuti max-age pada Cache-Control dengan batas aman proyek.
func cacheAge(header string) time.Duration {
	for _, directive := range strings.Split(header, ",") {
		name, value, _ := strings.Cut(strings.TrimSpace(directive), "=")
		if !strings.EqualFold(name, "max-age") {
			continue
		}
		seconds, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil || seconds <= 0 {
			break
		}
		age := time.Duration(seconds) * time.Second
		if age < googleKeyMinAge {
			return googleKeyMinAge
		}
		if age > googleKeyMaxAge {
			return googleKeyMaxAge
		}
		return age
	}
	return googleKeyMaxAge
}
