package main

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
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
	legacyGoogleIssuer = "accounts.google.com"
	googleIssuerURL    = "https://accounts.google.com"
	// canonicalGoogleIssuer dipakai untuk lookup dan penyimpanan identitas.
	canonicalGoogleIssuer = googleIssuerURL
	googleClockLeeway     = 60 * time.Second
	googleMaxSubjectLen   = 255
	googleMaxEmailLen     = 254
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
	return value == legacyGoogleIssuer || value == googleIssuerURL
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

type googleClaims struct {
	jwt.RegisteredClaims
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Name          string `json:"name"`
}

// verify menolak token dengan tanda tangan, issuer, audience, atau masa berlaku yang salah.
func (v *googleVerifier) verify(ctx context.Context, raw string) (googleIdentity, error) {
	kid, err := googleKeyID(raw)
	if err != nil {
		return googleIdentity{}, err
	}
	key, err := v.signingKey(ctx, kid)
	if err != nil {
		return googleIdentity{}, err
	}
	claims := new(googleClaims)
	token, err := jwt.ParseWithClaims(raw, claims, func(*jwt.Token) (any, error) { return key, nil },
		jwt.WithValidMethods([]string{"RS256"}), jwt.WithExpirationRequired(),
		jwt.WithIssuedAt(), jwt.WithLeeway(googleClockLeeway))
	if err != nil || !token.Valid {
		return googleIdentity{}, errGoogleToken
	}
	return v.claimsIdentity(claims)
}

func (v *googleVerifier) claimsIdentity(claims *googleClaims) (googleIdentity, error) {
	if !v.acceptsIssuer(claims.Issuer) || !v.acceptsAudience(claims.Audience) {
		return googleIdentity{}, errGoogleToken
	}
	subject := strings.TrimSpace(claims.Subject)
	email := strings.ToLower(strings.TrimSpace(claims.Email))
	if subject == "" || len(subject) > googleMaxSubjectLen || email == "" || len(email) > googleMaxEmailLen {
		return googleIdentity{}, errGoogleToken
	}
	if !claims.EmailVerified {
		return googleIdentity{}, errGoogleToken
	}
	now := v.now()
	if claims.ExpiresAt == nil || claims.ExpiresAt.Time.Before(now.Add(-googleClockLeeway)) {
		return googleIdentity{}, errGoogleToken
	}
	if claims.IssuedAt != nil && claims.IssuedAt.Time.After(now.Add(googleClockLeeway)) {
		return googleIdentity{}, errGoogleToken
	}
	return googleIdentity{
		Issuer:        canonicalGoogleIssuer,
		Subject:       subject,
		Email:         email,
		EmailVerified: true,
		Name:          strings.TrimSpace(claims.Name),
		Expires:       claims.ExpiresAt.Time,
	}, nil
}
