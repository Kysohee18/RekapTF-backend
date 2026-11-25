package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

type failureBody struct {
	Message string `json:"message"`
	Code    string `json:"code"`
}

func failureCode(t *testing.T, response *httptest.ResponseRecorder) failureBody {
	t.Helper()
	var body failureBody
	decodeResponse(t, response, &body)
	return body
}

// Input penautan di atas batas ditolak dengan kode yang dapat dikoreksi pengguna,
// lalu permintaan yang sudah diperbaiki harus berhasil.
func TestGoogleLinkInputLimitThenCorrected(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	token := fixture.token(t, fixture.claims())

	tooLong := strings.Repeat("a", 73)
	failure := failureCode(t, request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": token, "email": "pemilik@example.test", "password": tooLong,
	}, 400))
	if failure.Code != codeGoogleInputInvalid {
		t.Fatalf("kode input penautan harus %q, dapat %q", codeGoogleInputInvalid, failure.Code)
	}
	if failure.Message == "" {
		t.Fatal("pesan untuk pengguna tidak boleh kosong")
	}

	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": token, "email": "pemilik@example.test", "password": "fixture-123",
	}, 200)
}

// Token yang ditolak backend memakai kode sendiri agar klien membuang token itu.
func TestGoogleLinkRejectedTokenUsesStableCode(t *testing.T) {
	api, _, _ := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	failure := failureCode(t, request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": "rusak", "email": "pemilik@example.test", "password": "fixture-123",
	}, 400))
	if failure.Code != codeGoogleTokenInvalid {
		t.Fatalf("kode token tidak sah harus %q, dapat %q", codeGoogleTokenInvalid, failure.Code)
	}
}

func TestGoogleLinkFailureCodes(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	token := fixture.token(t, fixture.claims())

	wrongPassword := failureCode(t, request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": token, "email": "pemilik@example.test", "password": "salah-sekali",
	}, 401))
	if wrongPassword.Code != codeCredentialsInvalid {
		t.Fatalf("kode kata sandi salah harus %q, dapat %q", codeCredentialsInvalid, wrongPassword.Code)
	}

	otherEmail := fixture.claims()
	otherEmail.Email = "lain@example.test"
	mismatch := failureCode(t, request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": fixture.token(t, otherEmail), "email": "pemilik@example.test", "password": "fixture-123",
	}, 409))
	if mismatch.Code != codeGoogleEmailMismatch {
		t.Fatalf("kode email berbeda harus %q, dapat %q", codeGoogleEmailMismatch, mismatch.Code)
	}

	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": token, "email": "pemilik@example.test", "password": "fixture-123",
	}, 200)
	other := fixture.claims()
	other.Subject = "google-subject-2"
	alreadyLinked := failureCode(t, request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": fixture.token(t, other), "email": "pemilik@example.test", "password": "fixture-123",
	}, 409))
	if alreadyLinked.Code != codeGoogleAlreadyLinked {
		t.Fatalf("kode akun sudah tertaut harus %q, dapat %q", codeGoogleAlreadyLinked, alreadyLinked.Code)
	}
}

func TestGoogleSignInFailureCodes(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")

	unlinked := failureCode(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": fixture.token(t, fixture.claims()),
	}, 409))
	if unlinked.Code != codeGoogleEmailTaken {
		t.Fatalf("kode email belum tertaut harus %q, dapat %q", codeGoogleEmailTaken, unlinked.Code)
	}

	invalid := failureCode(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": "rusak", "businessName": "Usaha Google",
	}, 401))
	if invalid.Code != codeGoogleTokenInvalid {
		t.Fatalf("kode token masuk tidak sah harus %q, dapat %q", codeGoogleTokenInvalid, invalid.Code)
	}

	missingName := failureCode(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": fixture.token(t, fixture.claims()),
	}, 409))
	if missingName.Code == "" {
		t.Fatal("kegagalan harus menyertakan kode stabil")
	}
}
