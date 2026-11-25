package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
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

func routeStatus(t *testing.T, api http.Handler, method, path, token string, payload any) int {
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
	recorder := httptest.NewRecorder()
	api.ServeHTTP(recorder, req)
	return recorder.Code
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
