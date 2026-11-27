package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/gofiber/fiber/v3"
	"io"
	"log"
	"net"
	"os"
	"strings"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

type app struct {
	store     storage
	secret    []byte
	extractor receiptExtractor
	providers bool
}

func main() {
	demo := envOr("REKAP_DEMO_MODE", "true")
	if demo != "true" && demo != "false" {
		log.Fatal("REKAP_DEMO_MODE harus true atau false")
	}
	addr := os.Getenv("ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
		if demo == "false" && os.Getenv("PORT") != "" {
			addr = ":" + os.Getenv("PORT")
		}
	}
	host, _, err := net.SplitHostPort(addr)
	if ip := net.ParseIP(host); err != nil || (demo == "true" && host != "localhost" && (ip == nil || !ip.IsLoopback())) {
		log.Fatal("ADDR tidak valid atau mode demo tidak memakai alamat loopback")
	}

	dsn := os.Getenv("DATABASE_URL")
	secret := os.Getenv("JWT_SECRET")
	if demo == "false" && (dsn == "" || len(secret) < 32) {
		log.Fatal("DATABASE_URL dan JWT_SECRET minimal 32 byte wajib di luar mode demo")
	}
	if (dsn != "" || secret != "") && len(secret) < 32 {
		log.Fatal("JWT_SECRET minimal 32 byte jika menggunakan PostgreSQL atau menetapkan rahasia sendiri")
	}
	if secret == "" {
		secret = newID() + newID()
	}
	var extractor receiptExtractor = demoExtractor{}
	if demo == "false" {
		provider := configuredExtractor()
		if provider == nil {
			log.Fatal("DEEPSEEK_API_KEY wajib dan konfigurasi Baidu harus lengkap jika dipakai")
		}
		extractor = provider
	}

	var store storage = newMemoryStore()
	storageMode := "memory"
	if dsn != "" {
		db, err := sql.Open("pgx", dsn)
		if err != nil {
			log.Fatal("Konfigurasi PostgreSQL tidak valid")
		}
		defer db.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		err = migrate(ctx, db)
		cancel()
		if err != nil {
			log.Fatal("PostgreSQL gagal diinisialisasi")
		}
		store = postgresStore{db: db}
		storageMode = "postgres"
	}

	api := &app{store: store, secret: []byte(secret), extractor: extractor, providers: demo == "false"}
	server := api.routes(storageMode)
	log.Printf("API RekapTF mendengarkan di %s (penyimpanan: %s, demo: %s)", addr, storageMode, demo)
	log.Fatal(server.Listen(addr, fiber.ListenConfig{DisableStartupMessage: true}))
}
func (a *app) routes(storageMode string) *fiber.App {
	server := fiber.New(fiber.Config{
		BodyLimit:   maxImageBytes + (64 << 10),
		ReadTimeout: 20 * time.Second, WriteTimeout: 65 * time.Second, IdleTimeout: 60 * time.Second,
		DisableHeadAutoRegister: true,
		ErrorHandler: func(c fiber.Ctx, err error) error {
			status := fiber.StatusInternalServerError
			var fiberErr *fiber.Error
			if errors.As(err, &fiberErr) {
				status = fiberErr.Code
			}
			if status == fiber.StatusNotFound {
				return fail(c, status, "Data tidak ditemukan.")
			}
			if status == fiber.StatusMethodNotAllowed {
				return fail(c, status, "Metode tidak didukung.")
			}
			return fail(c, status, "Permintaan tidak dapat diproses.")
		},
	})
	server.Use(func(c fiber.Ctx) error {
		c.Set("Cache-Control", "no-store")
		c.Set("X-Content-Type-Options", "nosniff")
		return c.Next()
	})
	server.Get("/health", func(c fiber.Ctx) error {
		ctx, cancel := context.WithTimeout(c.Context(), 2*time.Second)
		defer cancel()
		if err := a.store.health(ctx); err != nil {
			return fail(c, fiber.StatusServiceUnavailable, "Penyimpanan sedang tidak tersedia.")
		}
		mode := "demo"
		if a.providers {
			mode = "production"
		}
		return write(c, fiber.StatusOK, map[string]string{"status": "ok", "mode": mode, "storage": storageMode})
	})
	server.Post("/v1/auth/register", wrap(a.register))
	server.Post("/v1/auth/login", wrap(a.login))
	server.Post("/v1/auth/refresh", wrap(a.refresh))
	server.Post("/v1/auth/logout", wrap(a.logout))
	a.googleRoutes(server)
	server.Use("/v1/*", a.authMiddleware)
	server.Get("/v1/account", wrap(a.currentAccount))
	a.registerResources(server)
	return server
}

// wrap mengubah handler gaya internal menjadi handler Fiber tanpa mengubah
// bentuk respons; seluruh handler menulis respons sendiri.
func wrap(handle func(fiber.Ctx)) fiber.Handler {
	return func(c fiber.Ctx) error {
		handle(c)
		return nil
	}
}

func (a *app) authMiddleware(c fiber.Ctx) error {
	if strings.HasPrefix(c.Path(), "/v1/auth/") {
		return c.Next()
	}
	scheme, value, ok := strings.Cut(c.Get("Authorization"), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return fail(c, fiber.StatusUnauthorized, "Sesi tidak valid. Silakan masuk kembali.")
	}
	id, err := a.parse(value, "access")
	if err != nil {
		return fail(c, fiber.StatusUnauthorized, "Sesi tidak valid. Silakan masuk kembali.")
	}
	c.Locals(identityKey{}, id)
	return c.Next()
}

func (a *app) currentAccount(c fiber.Ctx) {
	business, err := a.store.businessByID(c.Context(), workspaceID(c))
	switch {
	case errors.Is(err, errNotFound):
		fail(c, fiber.StatusUnauthorized, "Sesi tidak valid. Silakan masuk kembali.")
	case err != nil:
		fail(c, fiber.StatusInternalServerError, "Akun gagal dimuat. Coba lagi.")
	default:
		write(c, fiber.StatusOK, map[string]string{"businessName": business, "role": "UMKM_USER"})
	}
}

func write(c fiber.Ctx, status int, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	data = append(data, 0x0a)
	c.Set("Content-Type", "application/json; charset=utf-8")
	return c.Status(status).Send(data)
}

func fail(c fiber.Ctx, status int, message string) error {
	return write(c, status, map[string]string{"message": message})
}

func body(c fiber.Ctx, value any) error {
	data := c.Body()
	if len(data) > 32<<10 {
		return fiber.ErrRequestEntityTooLarge
	}
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	var object json.RawMessage
	if err := decoder.Decode(&object); err != nil {
		return err
	}
	if len(object) == 0 || object[0] != '{' {
		return errors.New("expected a JSON object")
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		return errors.New("expected one JSON value")
	}
	return json.Unmarshal(object, value)
}

func envOr(name, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(name)); value != "" {
		return value
	}
	return fallback
}

// Kode kegagalan yang stabil dipakai klien Android untuk membedakan sebab kegagalan.
const (
	codeGoogleNotConfigured = "google_not_configured"
	codeGoogleTokenInvalid  = "google_token_invalid"
	codeGoogleUnavailable   = "google_unavailable"
	codeGoogleInputInvalid  = "google_input_invalid"
	codeGoogleEmailTaken    = "email_registered"
	codeCredentialsInvalid  = "credentials_invalid"
	codeGoogleEmailMismatch = "google_email_mismatch"
	codeGoogleAlreadyLinked = "google_already_linked"
	codeBusinessNameInvalid = "business_name_invalid"
)

// failCode menyertakan kode stabil di samping pesan yang ditampilkan ke pengguna.
func failCode(c fiber.Ctx, status int, code, message string) {
	write(c, status, map[string]string{"message": message, "code": code})
}
