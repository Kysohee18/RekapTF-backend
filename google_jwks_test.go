package main

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const googleFixtureClientID = "fixture-client.apps.googleusercontent.com"

type googleFixture struct {
	key    *rsa.PrivateKey
	kid    string
	server *httptest.Server
}

// newGoogleFixture menyajikan JWKS sintetis dan kunci privat untuk menandatangani token uji.
func newGoogleFixture(t *testing.T) *googleFixture {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal("generate fixture key:", err)
	}
	fixture := &googleFixture{key: key, kid: "fixture-key"}
	modulus := base64.RawURLEncoding.EncodeToString(key.N.Bytes())
	exponent := base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes())
	fixture.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]string{{
				"kid": fixture.kid, "kty": "RSA", "alg": "RS256", "use": "sig", "n": modulus, "e": exponent,
			}},
		})
	}))
	t.Cleanup(fixture.server.Close)
	googleKeys = newGoogleKeyCache(fixture.server.Client(), fixture.server.URL)
	t.Cleanup(func() { googleKeys = nil })
	return fixture
}

func (f *googleFixture) claims() googleClaims {
	return googleClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    googleIssuerURL,
			Audience:  jwt.ClaimStrings{googleFixtureClientID},
			Subject:   "google-subject-1",
			IssuedAt:  jwt.NewNumericDate(time.Now().Add(-time.Minute)),
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(5 * time.Minute)),
		},
		Email:         "pemilik@example.test",
		EmailVerified: true,
		Name:          "Pemilik Sintetis",
	}
}

func (f *googleFixture) token(t *testing.T, claims googleClaims) string {
	t.Helper()
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"] = f.kid
	value, err := token.SignedString(f.key)
	if err != nil {
		t.Fatal("sign fixture token:", err)
	}
	return value
}

func (f *googleFixture) verifier(t *testing.T, clientIDs ...string) *googleVerifier {
	t.Helper()
	if len(clientIDs) == 0 {
		clientIDs = []string{googleFixtureClientID}
	}
	verifier, err := newGoogleVerifier(clientIDs, googleKeys)
	if err != nil {
		t.Fatal("new verifier:", err)
	}
	return verifier
}

func TestParseGoogleJWKS(t *testing.T) {
	fixture := newGoogleFixture(t)
	response, err := http.Get(fixture.server.URL)
	if err != nil {
		t.Fatal("fetch fixture JWKS:", err)
	}
	defer response.Body.Close()
	payload := make([]byte, 0)
	buffer := make([]byte, 4096)
	for {
		count, readErr := response.Body.Read(buffer)
		payload = append(payload, buffer[:count]...)
		if readErr != nil {
			break
		}
	}
	keys, err := parseGoogleJWKS(payload)
	if err != nil {
		t.Fatal("parse JWKS:", err)
	}
	key, ok := keys[fixture.kid]
	if !ok || key.E != fixture.key.E {
		t.Fatal("fixture key must be preserved")
	}
}

func TestParseGoogleJWKSRejectsUnusableKeys(t *testing.T) {
	cases := map[string]string{
		"not json":    "not json",
		"no keys":     `{"keys":[]}`,
		"wrong kty":   `{"keys":[{"kid":"a","kty":"EC","alg":"RS256","n":"AAAA","e":"AQAB"}]}`,
		"wrong alg":   `{"keys":[{"kid":"a","kty":"RSA","alg":"HS256","n":"AAAA","e":"AQAB"}]}`,
		"short key":   `{"keys":[{"kid":"a","kty":"RSA","alg":"RS256","n":"AAAA","e":"AQAB"}]}`,
		"even exp":    `{"keys":[{"kid":"a","kty":"RSA","alg":"RS256","n":"` + bigModulus() + `","e":"Ag"}]}`,
		"without kid": `{"keys":[{"kty":"RSA","alg":"RS256","n":"` + bigModulus() + `","e":"AQAB"}]}`,
		"encryption":  `{"keys":[{"kid":"a","kty":"RSA","alg":"RS256","use":"enc","n":"` + bigModulus() + `","e":"AQAB"}]}`,
	}
	for name, payload := range cases {
		if _, err := parseGoogleJWKS([]byte(payload)); err == nil {
			t.Errorf("%s: JWKS must be rejected", name)
		}
	}
}

func bigModulus() string {
	value := new(big.Int).Lsh(big.NewInt(1), 2047)
	value.Add(value, big.NewInt(1))
	return base64.RawURLEncoding.EncodeToString(value.Bytes())
}

func TestCacheAgeUsesSafeBounds(t *testing.T) {
	cases := map[string]time.Duration{
		"":                                   googleKeyMaxAge,
		"public, max-age=3600":               time.Hour,
		"max-age=1":                          googleKeyMinAge,
		"max-age=31536000":                   googleKeyMaxAge,
		"no-store":                           googleKeyMaxAge,
		"max-age=abc":                        googleKeyMaxAge,
		"max-age=0":                          googleKeyMaxAge,
		"private, max-age=7200, s-maxage=30": 2 * time.Hour,
	}
	for header, want := range cases {
		if got := cacheAge(header); got != want {
			t.Errorf("cacheAge(%q) = %v, want %v", header, got, want)
		}
	}
}
