package main

import (
	"context"
	"errors"
	"github.com/gofiber/fiber/v3"
	"os"
	"strings"
	"sync"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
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
	keys := googleKeys
	if keys == nil {
		keys = sharedGoogleKeys()
	}
	return newGoogleVerifier(googleClientIDs(), keys)
}

func (a *app) googleStore() (googleAccountStore, bool) {
	store, ok := a.store.(googleAccountStore)
	return store, ok
}

type googleTokenInput struct {
	IDToken string `json:"idToken"`
}

// googleIdentityFailure memisahkan konfigurasi yang belum siap dari token yang ditolak.
func googleIdentityFailure(c fiber.Ctx, err error) {
	googleTokenFailure(c, err, fiber.StatusUnauthorized)
}

// googleTokenFailure memakai status berbeda untuk token yang tidak sah, sehingga
// klien dapat membedakan token kedaluwarsa dari kata sandi yang salah.
func googleTokenFailure(c fiber.Ctx, err error, invalid int) {
	switch {
	case errors.Is(err, errGoogleVerifierMissing):
		failCode(c, fiber.StatusServiceUnavailable, codeGoogleNotConfigured, "Masuk dengan Google belum tersedia. Gunakan email dan kata sandi.")
	case errors.Is(err, errGoogleToken):
		failCode(c, invalid, codeGoogleTokenInvalid, "Token Google tidak valid atau sudah kedaluwarsa. Coba masuk ulang.")
	default:
		failCode(c, fiber.StatusInternalServerError, codeGoogleUnavailable, "Masuk dengan Google gagal. Coba lagi.")
	}
}

type googleSignInInput struct {
	IDToken  string `json:"idToken"`
	Business string `json:"businessName"`
}

func (a *app) googleSession(ctx context.Context, entry account) (tokenPair, error) {
	pair, err := a.tokens(entry.ID, entry.Business)
	if err != nil {
		return tokenPair{}, err
	}
	return pair, a.store.setRefresh(ctx, entry.ID, tokenHash(pair.RefreshToken))
}

// googleSignIn menautkan identitas Google yang sudah tersimpan, bukan email.
func (a *app) googleSignIn(c fiber.Ctx) {
	var input googleSignInInput
	if err := body(c, &input); err != nil || strings.TrimSpace(input.IDToken) == "" || len(input.IDToken) > 8192 {
		failCode(c, fiber.StatusBadRequest, codeGoogleInputInvalid, "Data masuk Google tidak valid.")
		return
	}
	verifier, err := a.googleVerifier()
	if err != nil {
		googleIdentityFailure(c, err)
		return
	}
	store, ok := a.googleStore()
	if !ok {
		failCode(c, fiber.StatusServiceUnavailable, codeGoogleNotConfigured, "Masuk dengan Google belum tersedia. Gunakan email dan kata sandi.")
		return
	}
	identity, err := verifier.verify(c.Context(), strings.TrimSpace(input.IDToken))
	if err != nil {
		googleIdentityFailure(c, err)
		return
	}
	entry, err := store.googleIdentity(c.Context(), identity.Issuer, identity.Subject)
	switch {
	case err == nil:
		pair, err := a.googleSession(c.Context(), entry)
		if err != nil {
			fail(c, fiber.StatusInternalServerError, "Tidak dapat masuk. Coba lagi.")
			return
		}
		write(c, fiber.StatusOK, pair)
	case errors.Is(err, errNotFound):
		a.googleNewAccount(c, store, identity, input.Business)
	default:
		fail(c, fiber.StatusInternalServerError, "Tidak dapat masuk. Coba lagi.")
	}
}

// googleNewAccount mendaftarkan UMKM baru; akun lama harus menautkan lewat kata sandi.
func (a *app) googleNewAccount(c fiber.Ctx, store googleAccountStore, identity googleIdentity, business string) {
	if _, err := a.store.accountByEmail(c.Context(), identity.Email); err == nil {
		failCode(c, fiber.StatusConflict, codeGoogleEmailTaken, "Email ini sudah terdaftar. Masuk dengan kata sandi, lalu tautkan Google dari layar akun.")
		return
	} else if !errors.Is(err, errNotFound) {
		fail(c, fiber.StatusInternalServerError, "Tidak dapat masuk. Coba lagi.")
		return
	}
	name := strings.TrimSpace(business)
	if name == "" || utf8.RuneCountInString(name) > 120 {
		failCode(c, fiber.StatusBadRequest, codeBusinessNameInvalid, "Isi nama usaha untuk mendaftar dengan Google.")
		return
	}
	secret, err := bcrypt.GenerateFromPassword([]byte(newID()+newID()), bcrypt.DefaultCost)
	if err != nil {
		fail(c, fiber.StatusInternalServerError, "Akun gagal dibuat.")
		return
	}
	entry := account{ID: newID(), Business: name, Email: identity.Email, PasswordHash: string(secret)}
	pair, err := a.tokens(entry.ID, entry.Business)
	if err != nil {
		fail(c, fiber.StatusInternalServerError, "Akun gagal dibuat.")
		return
	}
	if err := a.store.registerWithWallet(c.Context(), entry, tokenHash(pair.RefreshToken), walletRecord{ID: newID(), Name: "Dompet utama", IsDefault: true}, identity.Issuer, identity.Subject); err != nil {
		if errors.Is(err, errConflict) {
			failCode(c, fiber.StatusConflict, codeGoogleEmailTaken, "Email ini sudah terdaftar. Masuk dengan kata sandi, lalu tautkan Google dari layar akun.")
			return
		}
		fail(c, fiber.StatusInternalServerError, "Akun gagal dibuat.")
		return
	}
	write(c, fiber.StatusCreated, pair)
}

type googleLinkInput struct {
	IDToken  string `json:"idToken"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

// googleLink menautkan Google ke akun lama hanya setelah kata sandi terbukti benar.
func (a *app) googleLink(c fiber.Ctx) {
	var input googleLinkInput
	if err := body(c, &input); err != nil || strings.TrimSpace(input.IDToken) == "" || len(input.IDToken) > 8192 ||
		len(input.Email) > 254 || len(input.Password) > 72 {
		failCode(c, fiber.StatusBadRequest, codeGoogleInputInvalid, "Data penautan Google tidak valid.")
		return
	}
	verifier, err := a.googleVerifier()
	if err != nil {
		googleTokenFailure(c, err, fiber.StatusBadRequest)
		return
	}
	store, ok := a.googleStore()
	if !ok {
		failCode(c, fiber.StatusServiceUnavailable, codeGoogleNotConfigured, "Penautan Google belum tersedia. Gunakan email dan kata sandi.")
		return
	}
	identity, err := verifier.verify(c.Context(), strings.TrimSpace(input.IDToken))
	if err != nil {
		googleTokenFailure(c, err, fiber.StatusBadRequest)
		return
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))
	entry, err := a.store.accountByEmail(c.Context(), email)
	if errors.Is(err, errNotFound) {
		_ = bcrypt.CompareHashAndPassword(dummyPasswordHash, []byte(input.Password))
		failCode(c, fiber.StatusUnauthorized, codeCredentialsInvalid, "Email atau kata sandi salah.")
		return
	}
	if err != nil {
		fail(c, fiber.StatusInternalServerError, "Penautan gagal. Coba lagi.")
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(entry.PasswordHash), []byte(input.Password)) != nil {
		failCode(c, fiber.StatusUnauthorized, codeCredentialsInvalid, "Email atau kata sandi salah.")
		return
	}
	if entry.Email != identity.Email {
		failCode(c, fiber.StatusConflict, codeGoogleEmailMismatch, "Email Google berbeda dengan email akun RekapTF. Masuk memakai email akun itu.")
		return
	}
	if err := store.linkGoogleIdentity(c.Context(), entry.ID, identity.Issuer, identity.Subject, identity.Email); err != nil {
		if errors.Is(err, errConflict) {
			failCode(c, fiber.StatusConflict, codeGoogleAlreadyLinked, "Akun ini sudah tertaut ke identitas Google lain.")
			return
		}
		fail(c, fiber.StatusInternalServerError, "Penautan gagal. Coba lagi.")
		return
	}
	pair, err := a.googleSession(c.Context(), entry)
	if err != nil {
		fail(c, fiber.StatusInternalServerError, "Tidak dapat masuk. Coba lagi.")
		return
	}
	write(c, fiber.StatusOK, pair)
}

// googleRoutes mendaftarkan endpoint tambahan tanpa mengubah rute lama.
func (a *app) googleRoutes(server *fiber.App) {
	server.Post("/v1/auth/google", wrap(a.googleSignIn))
	server.Post("/v1/auth/google/link", wrap(a.googleLink))
}
