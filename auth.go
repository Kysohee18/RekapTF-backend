package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"github.com/gofiber/fiber/v3"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

const (
	issuer          = "rekaptf-api"
	audience        = "rekaptf-android"
	accessLifetime  = 15 * time.Minute
	refreshLifetime = 30 * 24 * time.Hour
)

var dummyPasswordHash, _ = bcrypt.GenerateFromPassword([]byte("rekaptf-dummy-password"), bcrypt.DefaultCost)

type authClaims struct {
	Kind string `json:"kind"`
	jwt.RegisteredClaims
}

type tokenPair struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	BusinessName string `json:"businessName"`
}

type refreshInput struct {
	RefreshToken string `json:"refreshToken"`
}

type identityKey struct{}

func workspaceID(c fiber.Ctx) string {
	id, _ := c.Locals(identityKey{}).(string)
	return id
}

func (a *app) sign(id, kind string, lifetime time.Duration) (string, error) {
	now := time.Now()
	return jwt.NewWithClaims(jwt.SigningMethodHS256, authClaims{
		Kind: kind,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer: issuer, Audience: jwt.ClaimStrings{audience}, Subject: id, ID: newID(),
			IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(lifetime)),
		},
	}).SignedString(a.secret)
}

func (a *app) parse(value, kind string) (string, error) {
	claims := new(authClaims)
	token, err := jwt.ParseWithClaims(value, claims, func(*jwt.Token) (any, error) {
		return a.secret, nil
	}, jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(issuer), jwt.WithAudience(audience),
		jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	if err != nil || !token.Valid || claims.Kind != kind || claims.Subject == "" || claims.ID == "" {
		return "", errors.New("invalid session token")
	}
	return claims.Subject, nil
}

func tokenHash(value string) string {
	hash := sha256.Sum256([]byte(value))
	return hex.EncodeToString(hash[:])
}

func (a *app) tokens(id, business string) (tokenPair, error) {
	access, err := a.sign(id, "access", accessLifetime)
	if err != nil {
		return tokenPair{}, err
	}
	refresh, err := a.sign(id, "refresh", refreshLifetime)
	if err != nil {
		return tokenPair{}, err
	}
	return tokenPair{access, refresh, business}, nil
}

func (a *app) register(c fiber.Ctx) {
	var input struct {
		Business string `json:"businessName"`
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := body(c, &input); err != nil {
		fail(c, fiber.StatusBadRequest, "Data pendaftaran tidak valid.")
		return
	}
	business := strings.TrimSpace(input.Business)
	email := strings.ToLower(strings.TrimSpace(input.Email))
	parsed, err := mail.ParseAddress(email)
	if business == "" || utf8.RuneCountInString(business) > 120 || len(email) > 254 ||
		err != nil || parsed.Address != email || utf8.RuneCountInString(input.Password) < 8 || len(input.Password) > 72 {
		fail(c, fiber.StatusBadRequest, "Isi nama usaha, email yang valid, dan kata sandi minimal 8 karakter (maksimal 72 byte).")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(input.Password), bcrypt.DefaultCost)
	if err != nil {
		fail(c, fiber.StatusInternalServerError, "Akun gagal dibuat.")
		return
	}
	id := newID()
	pair, err := a.tokens(id, business)
	if err == nil {
		err = a.store.registerWithWallet(c.Context(), account{id, business, email, string(hash)}, tokenHash(pair.RefreshToken), walletRecord{ID: newID(), Name: "Dompet utama", IsDefault: true}, "", "")
	}
	switch {
	case errors.Is(err, errConflict):
		fail(c, fiber.StatusConflict, "Email sudah terdaftar.")
	case err != nil:
		fail(c, fiber.StatusInternalServerError, "Akun gagal dibuat.")
	default:
		write(c, fiber.StatusCreated, pair)
	}
}

func (a *app) login(c fiber.Ctx) {
	var input struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := body(c, &input); err != nil || len(input.Email) > 254 || len(input.Password) > 72 {
		fail(c, fiber.StatusBadRequest, "Data masuk tidak valid.")
		return
	}
	entry, err := a.store.accountByEmail(c.Context(), strings.ToLower(strings.TrimSpace(input.Email)))
	if errors.Is(err, errNotFound) {
		// Do comparable password work even when no email matches.
		_ = bcrypt.CompareHashAndPassword(dummyPasswordHash, []byte(input.Password))
		fail(c, fiber.StatusUnauthorized, "Email atau kata sandi salah.")
		return
	}
	if err != nil {
		fail(c, fiber.StatusInternalServerError, "Tidak dapat masuk. Coba lagi.")
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(entry.PasswordHash), []byte(input.Password)) != nil {
		fail(c, fiber.StatusUnauthorized, "Email atau kata sandi salah.")
		return
	}
	pair, err := a.tokens(entry.ID, entry.Business)
	if err == nil {
		err = a.store.setRefresh(c.Context(), entry.ID, tokenHash(pair.RefreshToken))
	}
	if err != nil {
		fail(c, fiber.StatusInternalServerError, "Tidak dapat masuk. Coba lagi.")
		return
	}
	write(c, fiber.StatusOK, pair)
}

func (a *app) refresh(c fiber.Ctx) {
	var input refreshInput
	if err := body(c, &input); err != nil {
		fail(c, fiber.StatusBadRequest, "Token sesi tidak valid.")
		return
	}
	id, err := a.parse(input.RefreshToken, "refresh")
	if err != nil {
		fail(c, fiber.StatusUnauthorized, "Sesi berakhir. Silakan masuk kembali.")
		return
	}
	pair, err := a.tokens(id, "")
	if err == nil {
		pair.BusinessName, err = a.store.rotateRefresh(c.Context(), id, tokenHash(input.RefreshToken), tokenHash(pair.RefreshToken))
	}
	switch {
	case errors.Is(err, errNotFound):
		fail(c, fiber.StatusUnauthorized, "Sesi berakhir. Silakan masuk kembali.")
	case err != nil:
		fail(c, fiber.StatusInternalServerError, "Sesi gagal diperbarui. Coba lagi.")
	default:
		write(c, fiber.StatusOK, pair)
	}
}

func (a *app) logout(c fiber.Ctx) {
	var input refreshInput
	if err := body(c, &input); err != nil {
		fail(c, fiber.StatusBadRequest, "Token sesi tidak valid.")
		return
	}
	id, err := a.parse(input.RefreshToken, "refresh")
	if err == nil {
		if err := a.store.revokeRefresh(c.Context(), id, tokenHash(input.RefreshToken)); err != nil {
			fail(c, fiber.StatusInternalServerError, "Sesi gagal diakhiri. Coba lagi.")
			return
		}
	}
	c.SendStatus(fiber.StatusNoContent)
}
