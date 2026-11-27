package main

import (
	"github.com/gofiber/fiber/v3"
	"testing"
)

func newGoogleTestApp(t *testing.T) (*fiber.App, *app, *googleFixture) {
	t.Helper()
	t.Setenv(googleClientIDsEnv, googleFixtureClientID)
	fixture := newGoogleFixture(t)
	application := &app{store: newMemoryStore(), secret: []byte("fixture-secret-for-google-tests")}
	return application.routes("memory"), application, fixture
}

func TestGoogleSignInCreatesAndReusesWorkspace(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	token := fixture.token(t, fixture.claims())

	var created tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token, "businessName": "Usaha Google",
	}, 201), &created)
	if created.BusinessName != "Usaha Google" || created.AccessToken == "" || created.RefreshToken == "" {
		t.Fatalf("unexpected registration response: %+v", created)
	}
	assertAccount(t, api, created.AccessToken, "/v1/account", "Usaha Google")

	var again tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token,
	}, 200), &again)
	if again.BusinessName != "Usaha Google" || again.RefreshToken == created.RefreshToken {
		t.Fatal("second sign-in must reuse the workspace with a new refresh token")
	}
}

func TestGoogleSignInRequiresBusinessNameForNewAccount(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": fixture.token(t, fixture.claims()),
	}, 400)
}

func TestGoogleSignInRejectsUnlinkedEmail(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)
	registerFixture(t, api, "Usaha Lama", "pemilik@example.test")
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": fixture.token(t, fixture.claims()), "businessName": "Usaha Google",
	}, 409)
}

func TestGoogleSignInRejectsInvalidToken(t *testing.T) {
	api, _, _ := newGoogleTestApp(t)
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": "not-a-google-token", "businessName": "Usaha Google",
	}, 401)
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{}, 400)
}

func TestGoogleSignInUnavailableWithoutClientID(t *testing.T) {
	fixture := newGoogleFixture(t)
	t.Setenv(googleClientIDsEnv, "")
	application := &app{store: newMemoryStore(), secret: []byte("fixture-secret-for-google-tests")}
	request(t, application.routes("memory"), "POST", "/v1/auth/google", "", map[string]string{
		"idToken": fixture.token(t, fixture.claims()), "businessName": "Usaha Google",
	}, 503)
}
