package main

import (
	"context"
	"errors"
	"net/http"
	"testing"
)

// failingGoogleStore menggagalkan penyimpanan identitas sekali untuk menguji atomisitas.
type failingGoogleStore struct {
	*memoryStore
	pending bool
}

func (s *failingGoogleStore) registerGoogleAccount(ctx context.Context, entry account, refresh, issuer, subject string) error {
	if s.pending {
		s.pending = false
		return errors.New("simulasi kegagalan penautan identitas")
	}
	return s.memoryStore.registerGoogleAccount(ctx, entry, refresh, issuer, subject)
}

func TestGoogleRegistrationRollsBackOnFailure(t *testing.T) {
	t.Setenv(googleClientIDsEnv, googleFixtureClientID)
	fixture := newGoogleFixture(t)
	store := &failingGoogleStore{memoryStore: newMemoryStore(), pending: true}
	application := &app{store: store, secret: []byte("fixture-secret-for-google-tests")}
	api := application.routes("memory")
	token := fixture.token(t, fixture.claims())

	request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token, "businessName": "Usaha Google",
	}, 500)
	if _, err := application.store.accountByEmail(context.Background(), "pemilik@example.test"); !errors.Is(err, errNotFound) {
		t.Fatalf("akun parsial harus dibatalkan, dapat %v", err)
	}
	if _, err := application.store.(googleAccountStore).googleIdentity(context.Background(), googleIssuerURL, "google-subject-1"); !errors.Is(err, errNotFound) {
		t.Fatalf("identitas tidak boleh tersimpan, dapat %v", err)
	}

	// Email yang sama harus dapat dicoba ulang setelah kegagalan.
	var created tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token, "businessName": "Usaha Google",
	}, 201), &created)
	if created.BusinessName != "Usaha Google" {
		t.Fatal("percobaan ulang harus membuat akun dengan nama usaha yang diminta")
	}
	assertAccount(t, api, created.AccessToken, "/v1/account", "Usaha Google")
}

func TestGoogleRegistrationRejectsDuplicateIdentityWithoutSecondAccount(t *testing.T) {
	api, application, fixture := newGoogleTestApp(t)
	token := fixture.token(t, fixture.claims())
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token, "businessName": "Usaha Google",
	}, 201)

	// Identitas yang sama dengan nama usaha lain tidak boleh membuat akun kedua.
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token, "businessName": "Usaha Kedua",
	}, 200)
	if _, err := application.store.accountByEmail(context.Background(), "usaha-kedua@example.test"); !errors.Is(err, errNotFound) {
		t.Fatal("nama usaha lain tidak boleh membuat akun baru untuk identitas yang sama")
	}
	request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": token, "businessName": "Usaha Ketiga",
	}, http.StatusOK)
}
