package main

import "testing"

func TestGoogleLinkConnectsExistingAccount(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	legacy := registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	token := fixture.token(t, fixture.claims())

	var linked tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": token, "email": "Pemilik@Example.test", "password": "fixture-123",
	}, 200), &linked)
	if linked.BusinessName != "Usaha Lama" {
		t.Fatal("linking must keep the existing workspace")
	}
	assertAccount(t, api, linked.AccessToken, "/v1/account", "Usaha Lama")

	var signedIn tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token,
	}, 200), &signedIn)
	if signedIn.BusinessName != "Usaha Lama" || signedIn.RefreshToken == legacy.RefreshToken {
		t.Fatal("google sign-in after linking must open the same workspace")
	}
}

func TestGoogleLinkRequiresCorrectPassword(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	token := fixture.token(t, fixture.claims())

	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": token, "email": "pemilik@example.test", "password": "salah-sekali",
	}, 401)
	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": token, "email": "tidak-ada@example.test", "password": "fixture-123",
	}, 401)
	// Kata sandi salah tidak boleh menautkan akun.
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{"idToken": token}, 409)
}

func TestGoogleLinkRejectsDifferentEmail(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lain", "lain@example.test")
	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": fixture.token(t, fixture.claims()), "email": "lain@example.test", "password": "fixture-123",
	}, 409)
}

func TestGoogleLinkRejectsSecondIdentity(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	first := fixture.token(t, fixture.claims())
	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": first, "email": "pemilik@example.test", "password": "fixture-123",
	}, 200)

	other := fixture.claims()
	other.Subject = "google-subject-2"
	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": fixture.token(t, other), "email": "pemilik@example.test", "password": "fixture-123",
	}, 409)
}

func TestGoogleLinkRejectsInvalidToken(t *testing.T) {
	api, _, _ := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	// Token tidak sah dibalas 400 agar berbeda dari kata sandi salah (401).
	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": "rusak", "email": "pemilik@example.test", "password": "fixture-123",
	}, 400)
	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"email": "pemilik@example.test", "password": "fixture-123",
	}, 400)
}
