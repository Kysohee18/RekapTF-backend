package main

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// googleIdentity adalah hasil verifikasi token identitas Google.
type googleIdentity struct {
	Issuer        string
	Subject       string
	Email         string
	EmailVerified bool
	Name          string
	Expires       time.Time
}

// errGoogleToken dipakai untuk semua token yang ditolak verifikasi.
var errGoogleToken = errors.New("token Google tidak valid")

const (
	googleIssuer        = "accounts.google.com"
	googleIssuerURL     = "https://accounts.google.com"
	googleClockLeeway   = 60 * time.Second
	googleMaxSubjectLen = 255
	googleMaxEmailLen   = 254
)

// googleVerifier memvalidasi token identitas Google tanpa memanggil tokeninfo.
type googleVerifier struct {
	keys      *googleKeyCache
	clientIDs []string
	now       func() time.Time
}

var errGoogleVerifierMissing = errors.New("klien Google belum dikonfigurasi")

func newGoogleVerifier(clientIDs []string, keys *googleKeyCache) (*googleVerifier, error) {
	if len(clientIDs) == 0 {
		return nil, errGoogleVerifierMissing
	}
	return &googleVerifier{keys: keys, clientIDs: clientIDs, now: time.Now}, nil
}

type googleHeader struct {
	Algorithm string `json:"alg"`
	KeyID     string `json:"kid"`
	Type      string `json:"typ"`
}

// googleKeyID membaca header tanpa memverifikasi tanda tangan.
func googleKeyID(raw string) (string, error) {
	parts := strings.Split(raw, ".")
	if len(parts) != 3 || parts[0] == "" || parts[1] == "" || parts[2] == "" {
		return "", errGoogleToken
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil || len(payload) > 4096 {
		return "", errGoogleToken
	}
	var header googleHeader
	if err := json.Unmarshal(payload, &header); err != nil {
		return "", errGoogleToken
	}
	if header.Algorithm != "RS256" || header.KeyID == "" {
		return "", errGoogleToken
	}
	return header.KeyID, nil
}

func (v *googleVerifier) signingKey(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	key, err := v.keys.key(ctx, kid)
	if err != nil {
		return nil, errGoogleToken
	}
	return key, nil
}

func (v *googleVerifier) acceptsIssuer(value string) bool {
	return value == googleIssuer || value == googleIssuerURL
}

func (v *googleVerifier) acceptsAudience(values []string) bool {
	for _, candidate := range values {
		for _, allowed := range v.clientIDs {
			if candidate == allowed {
				return true
			}
		}
	}
	return false
}
