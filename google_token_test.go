package main

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestVerifyGoogleTokenAcceptsValidIdentity(t *testing.T) {
	fixture := newGoogleFixture(t)
	verifier := fixture.verifier(t)
	identity, err := verifier.verify(context.Background(), fixture.token(t, fixture.claims()))
	if err != nil {
		t.Fatal("valid token rejected:", err)
	}
	if identity.Subject != "google-subject-1" || identity.Email != "pemilik@example.test" ||
		!identity.EmailVerified || identity.Name != "Pemilik Sintetis" {
		t.Fatalf("unexpected identity: %+v", identity)
	}
	if !verifier.acceptsIssuer(legacyGoogleIssuer) {
		t.Fatal("issuer without scheme must be accepted")
	}
}

func TestVerifyGoogleTokenRejectsWrongClaims(t *testing.T) {
	fixture := newGoogleFixture(t)
	verifier := fixture.verifier(t)

	cases := map[string]func(*googleClaims){
		"wrong audience": func(c *googleClaims) { c.Audience = jwt.ClaimStrings{"other-client"} },
		"wrong issuer":   func(c *googleClaims) { c.Issuer = "https://evil.example.test" },
		"expired":        func(c *googleClaims) { c.ExpiresAt = jwt.NewNumericDate(time.Now().Add(-2 * time.Minute)) },
		"issued later":   func(c *googleClaims) { c.IssuedAt = jwt.NewNumericDate(time.Now().Add(10 * time.Minute)) },
		"unverified":     func(c *googleClaims) { c.EmailVerified = false },
		"empty subject":  func(c *googleClaims) { c.Subject = " " },
		"empty email":    func(c *googleClaims) { c.Email = "" },
		"long subject":   func(c *googleClaims) { c.Subject = strings.Repeat("s", googleMaxSubjectLen+1) },
	}
	for name, mutate := range cases {
		claims := fixture.claims()
		mutate(&claims)
		if _, err := verifier.verify(context.Background(), fixture.token(t, claims)); err == nil {
			t.Errorf("%s: token must be rejected", name)
		}
	}
}

func TestVerifyGoogleTokenRejectsWrongAlgorithm(t *testing.T) {
	fixture := newGoogleFixture(t)
	verifier := fixture.verifier(t)
	claims := fixture.claims()

	none := jwt.NewWithClaims(jwt.SigningMethodNone, claims)
	none.Header["kid"] = fixture.kid
	unsigned, err := none.SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatal("build unsigned token:", err)
	}
	if _, err := verifier.verify(context.Background(), unsigned); err == nil {
		t.Fatal("unsigned token must be rejected")
	}

	symmetric := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	symmetric.Header["kid"] = fixture.kid
	signed, err := symmetric.SignedString([]byte("fixture-symmetric-secret"))
	if err != nil {
		t.Fatal("build HS256 token:", err)
	}
	if _, err := verifier.verify(context.Background(), signed); err == nil {
		t.Fatal("HS256 token must be rejected")
	}
}

func TestVerifyGoogleTokenRequiresKnownKey(t *testing.T) {
	fixture := newGoogleFixture(t)
	verifier := fixture.verifier(t)
	claims := fixture.claims()
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"] = "unpublished-key"
	value, err := token.SignedString(fixture.key)
	if err != nil {
		t.Fatal("sign token:", err)
	}
	if _, err := verifier.verify(context.Background(), value); err == nil {
		t.Fatal("token with unknown kid must be rejected")
	}
}

func TestVerifyGoogleTokenRejectsMalformedValues(t *testing.T) {
	fixture := newGoogleFixture(t)
	verifier := fixture.verifier(t)
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","kid":"fixture-key","typ":"JWT"}`))
	for _, value := range []string{
		"", "abc", "a.b", header + ".payload", header + ".cGF5bG9hZA", header + "..signature",
	} {
		if _, err := verifier.verify(context.Background(), value); err == nil {
			t.Fatalf("%q must be rejected", value)
		}
	}
}

func TestGoogleVerifierRequiresClientID(t *testing.T) {
	if _, err := newGoogleVerifier(nil, googleKeys); err == nil {
		t.Fatal("verifier without client ID must fail")
	}
}
