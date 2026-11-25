package main

import (
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
)

// googleClientIDsEnv memuat daftar client ID OAuth yang diterima, dipisah koma.
const googleClientIDsEnv = "REKAP_GOOGLE_CLIENT_IDS"

var (
	googleKeyCacheOnce sync.Once
	googleKeys         *googleKeyCache
)

func sharedGoogleKeys() *googleKeyCache {
	googleKeyCacheOnce.Do(func() {
		googleKeys = newGoogleKeyCache(nil, googleCertsURL)
	})
	return googleKeys
}

func googleClientIDs() []string {
	raw := os.Getenv(googleClientIDsEnv)
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var ids []string
	seen := make(map[string]bool)
	for _, part := range strings.Split(raw, ",") {
		id := strings.TrimSpace(part)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	return ids
}

func (a *app) googleVerifier() (*googleVerifier, error) {
	return newGoogleVerifier(googleClientIDs(), sharedGoogleKeys())
}

func (a *app) googleStore() (googleAccountStore, bool) {
	store, ok := a.store.(googleAccountStore)
	return store, ok
}

type googleTokenInput struct {
	IDToken string `json:"idToken"`
}

// googleIdentityFailure memisahkan konfigurasi yang belum siap dari token yang ditolak.
func googleIdentityFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errGoogleVerifierMissing):
		fail(w, http.StatusServiceUnavailable, "Masuk dengan Google belum tersedia. Gunakan email dan kata sandi.")
	case errors.Is(err, errGoogleToken):
		fail(w, http.StatusUnauthorized, "Token Google tidak valid atau sudah kedaluwarsa. Coba masuk ulang.")
	default:
		fail(w, http.StatusInternalServerError, "Masuk dengan Google gagal. Coba lagi.")
	}
}
