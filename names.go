package main

import (
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"
)

type namedKind string

const (
	categories namedKind = "categories"
	payers     namedKind = "payers"
)

type namedRecord struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Note string `json:"note"`
}

type namedList struct {
	Items []namedRecord `json:"items"`
}

func (a *app) registerNames(mux *http.ServeMux, kind namedKind) {
	path := "/v1/" + string(kind)
	item := path + "/{id}"
	for _, route := range []struct {
		pattern string
		handle  func(http.ResponseWriter, *http.Request, namedKind)
	}{
		{"GET " + path, a.listNames},
		{"POST " + path, a.saveName},
		{"GET " + item, a.getName},
		{"PUT " + item, a.saveName},
		{"DELETE " + item, a.deleteName},
	} {
		mux.Handle(route.pattern, a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if id := r.PathValue("id"); id != "" && !validNamedID(id) {
				fail(w, http.StatusNotFound, "Data tidak ditemukan.")
				return
			}
			route.handle(w, r, kind)
		})))
	}
}

func validNamedID(id string) bool {
	if len(id) != 32 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (a *app) listNames(w http.ResponseWriter, r *http.Request, kind namedKind) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if !utf8.ValidString(query) || strings.ContainsRune(query, 0) {
		fail(w, http.StatusBadRequest, "Kata kunci tidak valid.")
		return
	}
	items, err := a.store.listNames(r.Context(), kind, workspaceID(r), query)
	if err != nil {
		namedError(w, err, "Daftar gagal dimuat. Coba lagi.")
		return
	}
	write(w, http.StatusOK, namedList{Items: items})
}

func (a *app) getName(w http.ResponseWriter, r *http.Request, kind namedKind) {
	item, err := a.store.getName(r.Context(), kind, workspaceID(r), r.PathValue("id"))
	if err != nil {
		namedError(w, err, "Data gagal dimuat. Coba lagi.")
		return
	}
	write(w, http.StatusOK, item)
}

func (a *app) saveName(w http.ResponseWriter, r *http.Request, kind namedKind) {
	var input struct {
		Name string `json:"name"`
		Note string `json:"note"`
	}
	if err := body(w, r, &input); err != nil {
		fail(w, http.StatusBadRequest, "Data tidak valid.")
		return
	}
	item := namedRecord{
		ID:   r.PathValue("id"),
		Name: strings.TrimSpace(input.Name),
		Note: strings.TrimSpace(input.Note),
	}
	if item.Name == "" || utf8.RuneCountInString(item.Name) > 120 || utf8.RuneCountInString(item.Note) > 1000 ||
		strings.ContainsRune(item.Name, 0) || strings.ContainsRune(item.Note, 0) {
		fail(w, http.StatusBadRequest, "Isi nama maksimal 120 karakter dan catatan maksimal 1000 karakter.")
		return
	}
	creating := item.ID == ""
	status := http.StatusOK
	if creating {
		item.ID = newID()
		status = http.StatusCreated
	}
	if err := a.store.saveName(r.Context(), kind, workspaceID(r), item, creating); err != nil {
		namedError(w, err, "Data gagal disimpan. Coba lagi.")
		return
	}
	write(w, status, item)
}

func (a *app) deleteName(w http.ResponseWriter, r *http.Request, kind namedKind) {
	err := a.store.deleteName(r.Context(), kind, workspaceID(r), r.PathValue("id"))
	switch {
	case errors.Is(err, errConflict):
		fail(w, http.StatusConflict, "Data masih digunakan.")
	case err != nil:
		namedError(w, err, "Data gagal dihapus. Coba lagi.")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func namedError(w http.ResponseWriter, err error, message string) {
	if errors.Is(err, errNotFound) {
		fail(w, http.StatusNotFound, "Data tidak ditemukan.")
		return
	}
	fail(w, http.StatusInternalServerError, message)
}
