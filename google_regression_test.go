package main

import "testing"

// Login email dan kata sandi harus tetap berjalan setelah fitur Google ditambahkan.
func TestEmailLoginUnaffectedByGoogle(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	request(t, api, "POST", "/v1/auth/google/link", "", map[string]string{
		"idToken": fixture.token(t, fixture.claims()), "email": "pemilik@example.test", "password": "fixture-123",
	}, 200)

	var pair tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/login", "", map[string]string{
		"email": "pemilik@example.test", "password": "fixture-123",
	}, 200), &pair)
	assertAccount(t, api, pair.AccessToken, "/v1/account", "Usaha Lama")
	request(t, api, "POST", "/v1/auth/login", "", map[string]string{
		"email": "pemilik@example.test", "password": "salah-sekali",
	}, 401)
}
