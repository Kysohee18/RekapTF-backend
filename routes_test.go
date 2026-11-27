package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"github.com/gofiber/fiber/v3"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// androidRoutes adalah rute yang dipanggil RekapRepository dari aplikasi Android.
var androidRoutes = []struct{ method, path string }{
	{"GET", "/v1/categories"},
	{"POST", "/v1/categories"},
	{"GET", "/v1/payers"},
	{"GET", "/v1/drafts"},
	{"GET", "/v1/transactions"},
	{"POST", "/v1/drafts/extract-text"},
	{"GET", "/v1/recap?from=2026-11-01&to=2026-11-30"},
	{"GET", "/v1/saved-recaps"},
}

func routeStatus(t *testing.T, api *fiber.App, method, path, token string, payload any) int {
	t.Helper()
	var body []byte
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		body = encoded
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	got, err := api.Test(req, fiber.TestConfig{Timeout: 70 * time.Second})
	if err != nil {
		panic(fmt.Errorf("fiber test request: %w", err))
	}
	defer got.Body.Close()
	return got.StatusCode
}

// Rute bisnis yang dipakai Android harus terdaftar dan hanya melayani sesi bertoken.
func TestAndroidRoutesAvailableAfterLogin(t *testing.T) {
	api, _, _ := newGoogleTestApp(t)
	var pair tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/register", "", map[string]string{
		"email": "rute@example.test", "password": "fixture-123", "businessName": "Usaha Rute",
	}, 201), &pair)

	for _, route := range androidRoutes {
		anonymous := routeStatus(t, api, route.method, route.path, "", nil)
		if anonymous != http.StatusUnauthorized {
			t.Fatalf("%s %s tanpa token harus 401, dapat %d", route.method, route.path, anonymous)
		}
		signedIn := routeStatus(t, api, route.method, route.path, pair.AccessToken, map[string]string{})
		if signedIn == http.StatusNotFound || signedIn == http.StatusMethodNotAllowed {
			t.Fatalf("%s %s harus tersedia setelah login, dapat %d", route.method, route.path, signedIn)
		}
	}
}

// Unggah bukti memakai multipart sehingga didaftarkan terpisah dari route JSON.
func TestAndroidEvidenceUploadRouteAvailable(t *testing.T) {
	api, _, _ := newGoogleTestApp(t)
	var pair tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/register", "", map[string]string{
		"email": "bukti@example.test", "password": "fixture-123", "businessName": "Usaha Bukti",
	}, 201), &pair)
	if code := routeStatus(t, api, "POST", "/v1/drafts/extract", pair.AccessToken, nil); code == http.StatusNotFound || code == http.StatusMethodNotAllowed {
		t.Fatalf("POST /v1/drafts/extract harus tersedia setelah login, dapat %d", code)
	}
}

func TestManualIncomeInRecap(t *testing.T) {
	api, _, _ := newGoogleTestApp(t)
	owner := registerFixture(t, api, "Usaha Manual", "manual@example.test")
	other := registerFixture(t, api, "Usaha Lain", "other-manual@example.test")
	fields := incomeFields{Amount: 125000, PaidOn: "2026-11-25", Source: sourceLivin}
	payload := struct {
		incomeFields
		RequestID string `json:"requestId"`
	}{fields, newID()}
	var created incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/transactions", owner.AccessToken, payload, 201), &created)
	if created.Source != sourceManual || created.Amount != fields.Amount {
		t.Fatalf("unexpected manual transaction: id=%s source=%s amount=%d", created.ID, created.Source, created.Amount)
	}
	path := "/v1/transactions/" + created.ID
	var replayed incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/transactions", owner.AccessToken, payload, 200), &replayed)
	if replayed.ID != created.ID {
		t.Fatal("retry created a second transaction")
	}
	request(t, api, "GET", path, other.AccessToken, nil, 404)
	fields.Amount = 150000
	var updated incomeRecord
	decodeResponse(t, request(t, api, "PUT", path, owner.AccessToken, fields, 200), &updated)
	if updated.Source != sourceManual {
		t.Fatalf("editing changed the transaction source to %q", updated.Source)
	}
	assertRecap(t, api, "/v1/recap?from=2026-11-25&to=2026-11-25", owner.AccessToken, 150000, 1)
	payload.Amount = 0
	payload.RequestID = newID()
	request(t, api, "POST", "/v1/transactions", owner.AccessToken, payload, 400)
}

func TestFiberRouteContract(t *testing.T) {
	api, _, _ := newGoogleTestApp(t)
	token := registerFixture(t, api, "Usaha Rute", "fiber-route@example.test").AccessToken
	cases := []struct {
		method, path, token string
		status              int
	}{
		{"HEAD", "/health", "", http.StatusOK},
		{"HEAD", "/v1/account", token, http.StatusOK},
		{"HEAD", "/v1/account", "", http.StatusUnauthorized},
		{"GET", "/v1/wallets", token, http.StatusOK},
		{"GET", "/v1/wallets/", token, http.StatusNotFound},
		{"GET", "/v1/Wallets", token, http.StatusNotFound},
		{"GET", "/v1/inexistent", "", http.StatusNotFound},
		{"POST", "/v1/account", "", http.StatusMethodNotAllowed},
	}
	for _, tc := range cases {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			if got := routeStatus(t, api, tc.method, tc.path, tc.token, nil); got != tc.status {
				t.Fatalf("status = %d, want %d", got, tc.status)
			}
		})
	}
}

func TestFiberMultipartContract(t *testing.T) {
	_, application, _ := newGoogleTestApp(t)
	application.extractor = demoExtractor{}
	api := application.routes("memory")
	token := registerFixture(t, api, "Usaha Bukti", "fiber-upload@example.test").AccessToken
	var fixture bytes.Buffer
	if err := png.Encode(&fixture, image.NewGray(image.Rect(0, 0, 32, 32))); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, extra string
		size, want  int
	}{
		{"plain", "", fixture.Len(), http.StatusCreated},
		{"extra text field", "note", fixture.Len(), http.StatusBadRequest},
		{"exactly 4 MiB", "", maxImageBytes, http.StatusCreated},
		{"4 MiB plus one byte", "", maxImageBytes + 1, http.StatusRequestEntityTooLarge},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var body bytes.Buffer
			writer := multipart.NewWriter(&body)
			part, err := writer.CreateFormFile("image", "synthetic.png")
			if err != nil {
				t.Fatal(err)
			}
			// Pad the synthetic PNG without changing the header or dimensions.
			payload := make([]byte, tc.size)
			copy(payload, fixture.Bytes())
			if _, err := part.Write(payload); err != nil {
				t.Fatal(err)
			}
			if tc.extra != "" {
				if err := writer.WriteField(tc.extra, "synthetic"); err != nil {
					t.Fatal(err)
				}
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "/v1/drafts/extract", &body)
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Content-Type", writer.FormDataContentType())
			resp, err := api.Test(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != tc.want {
				t.Fatalf("status = %d, want %d", resp.StatusCode, tc.want)
			}
		})
	}
}
