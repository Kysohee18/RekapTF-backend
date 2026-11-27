package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
)

type walletFixture struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Note      string `json:"note"`
	Archived  bool   `json:"archived"`
	IsDefault bool   `json:"isDefault"`
}

func TestWalletAPI(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testWalletAPI(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testWalletAPI(t, testPostgres(t), "postgres") })
}

func testWalletAPI(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-wallet-test-only")}
	api := a.routes(storageMode)
	alice := registerFixture(t, api, "Usaha Dompet A", "wallet-a@example.test")
	bob := registerFixture(t, api, "Usaha Dompet B", "wallet-b@example.test")

	var seeded struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", alice.AccessToken, nil, 200), &seeded)
	if len(seeded.Items) != 1 || !seeded.Items[0].IsDefault {
		t.Fatalf("registration must seed one default wallet: %+v", seeded.Items)
	}

	var created walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", alice.AccessToken, map[string]any{
		"name": "Dompet usaha", "note": "Kas toko",
	}, 201), &created)
	if created.ID == "" || created.Name != "Dompet usaha" || created.Archived {
		t.Fatalf("unexpected created wallet: %+v", created)
	}

	var list struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", alice.AccessToken, nil, 200), &list)
	if len(list.Items) != 2 {
		t.Fatalf("expected the seeded wallet and the new one, got %+v", list.Items)
	}

	var fetched walletFixture
	decodeResponse(t, request(t, api, "GET", "/v1/wallets/"+created.ID, alice.AccessToken, nil, 200), &fetched)
	if fetched.Note != "Kas toko" {
		t.Fatalf("wallet note was not stored: %+v", fetched)
	}

	var archived walletFixture
	decodeResponse(t, request(t, api, "PUT", "/v1/wallets/"+created.ID, alice.AccessToken, map[string]any{
		"name": "Dompet usaha", "note": "Kas toko", "archived": true,
	}, 200), &archived)
	if !archived.Archived {
		t.Fatalf("archived flag was not stored: %+v", archived)
	}

	var other struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", bob.AccessToken, nil, 200), &other)
	if len(other.Items) != 1 || other.Items[0].ID == created.ID {
		t.Fatalf("another account saw the wrong wallets: %+v", other.Items)
	}
	request(t, api, "GET", "/v1/wallets/"+created.ID, bob.AccessToken, nil, 404)
	request(t, api, "PUT", "/v1/wallets/"+created.ID, bob.AccessToken, map[string]any{"name": "Milik B"}, 404)
	request(t, api, "DELETE", "/v1/wallets/"+created.ID, bob.AccessToken, nil, 404)

	request(t, api, "POST", "/v1/wallets", alice.AccessToken, map[string]any{"name": "  "}, 400)
	request(t, api, "POST", "/v1/wallets", alice.AccessToken, map[string]any{
		"name": "Dompet panjang", "note": strings.Repeat("a", 1001),
	}, 400)

	request(t, api, "DELETE", "/v1/wallets/"+created.ID, alice.AccessToken, nil, 204)
	request(t, api, "GET", "/v1/wallets/"+created.ID, alice.AccessToken, nil, 404)
}

func TestWalletSearch(t *testing.T) {
	a := &app{store: newMemoryStore(), secret: []byte("fixture-secret-for-wallet-search")}
	api := a.routes("memory")
	owner := registerFixture(t, api, "Usaha Cari", "wallet-search@example.test")
	request(t, api, "POST", "/v1/wallets", owner.AccessToken, map[string]any{"name": "Kas harian", "note": "belanja"}, 201)
	request(t, api, "POST", "/v1/wallets", owner.AccessToken, map[string]any{"name": "Tabungan", "note": ""}, 201)

	var result struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets?q=kas", owner.AccessToken, nil, 200), &result)
	if len(result.Items) != 1 || result.Items[0].Name != "Kas harian" {
		t.Fatalf("unexpected search result: %+v", result.Items)
	}
	var byNote struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets?q=belanja", owner.AccessToken, nil, 200), &byNote)
	if len(byNote.Items) != 1 {
		t.Fatalf("wallet note was not searched: %+v", byNote.Items)
	}
	_ = http.StatusOK
	raw, err := json.Marshal(walletFixture{})
	if err != nil || len(raw) == 0 {
		t.Fatal("wallet JSON shape must be encodable")
	}
}

func TestTransactionWalletAndType(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testTransactionWalletAndType(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testTransactionWalletAndType(t, testPostgres(t), "postgres") })
}

func testTransactionWalletAndType(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-transaction-wallet")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Transaksi", "wallet-transaction@example.test")

	var wallet walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas toko"}, 201), &wallet)

	var income incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 100000, "paidOn": "2026-11-10", "walletId": wallet.ID,
	}, 201), &income)
	if income.Type != "income" || income.WalletID != wallet.ID {
		t.Fatalf("income did not default to a wallet-bound type: %+v", income)
	}

	var expense incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 40000, "paidOn": "2026-11-11", "type": "expense", "walletId": wallet.ID,
	}, 201), &expense)
	if expense.Type != "expense" || expense.WalletID != wallet.ID {
		t.Fatalf("expense type or wallet was not stored: %+v", expense)
	}

	var recap recapResponse
	decodeResponse(t, request(t, api, "GET", "/v1/recap?from=2026-11-01&to=2026-11-30", owner.AccessToken, nil, 200), &recap)
	if recap.Total != 100000 || recap.Count != 1 || len(recap.Items) != 1 {
		t.Fatalf("legacy recap must keep income-only totals: %+v", recap)
	}
	var stats recapStatsResponse
	decodeResponse(t, request(t, api, "GET", "/v1/recap/stats?from=2026-11-01&to=2026-11-30", owner.AccessToken, nil, 200), &stats)
	if stats.Income != 100000 || stats.Expense != 40000 || stats.Net != 60000 || stats.Count != 2 ||
		stats.IncomeCount != 1 || stats.ExpenseCount != 1 {
		t.Fatalf("unexpected recap stats: %+v", stats)
	}

	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"amount": 1000, "paidOn": "2026-11-12", "type": "transfer",
	}, 400)
	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"amount": 1000, "paidOn": "2026-11-12", "walletId": "missing-wallet",
	}, 400)
}

func TestCategoryTypeMatchesTransaction(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testCategoryTypeMatchesTransaction(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testCategoryTypeMatchesTransaction(t, testPostgres(t), "postgres") })
}

func testCategoryTypeMatchesTransaction(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-category-type")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Kategori", "wallet-category@example.test")

	request(t, api, "POST", "/v1/categories", owner.AccessToken,
		map[string]any{"name": "Belanja", "type": "transfer"}, 400)

	var category namedRecord
	decodeResponse(t, request(t, api, "POST", "/v1/categories", owner.AccessToken,
		map[string]any{"name": "Belanja", "type": "expense"}, 201), &category)
	if category.Type != "expense" {
		t.Fatalf("category type was not stored: %+v", category)
	}

	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 25000, "paidOn": "2026-11-13",
		"type": "expense", "categoryId": category.ID,
	}, 201)
	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 25000, "paidOn": "2026-11-13",
		"type": "income", "categoryId": category.ID,
	}, 400)
}

func TestRecapFiltersByWallet(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testRecapFiltersByWallet(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testRecapFiltersByWallet(t, testPostgres(t), "postgres") })
}

func testRecapFiltersByWallet(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-recap-wallet")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Rekap Dompet", "recap-wallet@example.test")
	other := registerFixture(t, api, "Usaha Lain", "recap-wallet-other@example.test")

	var incomeWallet, expenseWallet walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas masuk"}, 201), &incomeWallet)
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas keluar"}, 201), &expenseWallet)

	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 100000, "paidOn": "2026-11-14", "walletId": incomeWallet.ID,
	}, 201)
	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 40000, "paidOn": "2026-11-15",
		"type": "expense", "walletId": expenseWallet.ID,
	}, 201)

	var out recapResponse
	decodeResponse(t, request(t, api, "GET",
		"/v1/recap?from=2026-11-01&to=2026-11-30&walletId="+expenseWallet.ID, owner.AccessToken, nil, 200), &out)
	if out.WalletID != expenseWallet.ID || out.Total != 0 || out.Count != 0 || len(out.Items) != 0 {
		t.Fatalf("expense-only wallet must have an empty legacy recap: %+v", out)
	}
	var outStats recapStatsResponse
	decodeResponse(t, request(t, api, "GET",
		"/v1/recap/stats?from=2026-11-01&to=2026-11-30&walletId="+expenseWallet.ID, owner.AccessToken, nil, 200), &outStats)
	if outStats.Income != 0 || outStats.Expense != 40000 || outStats.Net != -40000 ||
		outStats.Count != 1 || outStats.ExpenseCount != 1 {
		t.Fatalf("unexpected wallet-filtered stats: %+v", outStats)
	}

	var all recapResponse
	decodeResponse(t, request(t, api, "GET", "/v1/recap?from=2026-11-01&to=2026-11-30", owner.AccessToken, nil, 200), &all)
	if all.WalletID != "" || all.Count != 1 || all.Total != 100000 {
		t.Fatalf("unfiltered legacy recap changed: %+v", all)
	}
	var allStats recapStatsResponse
	decodeResponse(t, request(t, api, "GET", "/v1/recap/stats?from=2026-11-01&to=2026-11-30", owner.AccessToken, nil, 200), &allStats)
	if allStats.Count != 2 || allStats.Net != 60000 {
		t.Fatalf("unfiltered stats changed: %+v", allStats)
	}

	request(t, api, "GET", "/v1/recap?from=2026-11-01&to=2026-11-30&walletId="+expenseWallet.ID, other.AccessToken, nil, 404)
	request(t, api, "GET", "/v1/recap?from=2026-11-01&to=2026-11-30&walletId=missing", owner.AccessToken, nil, 400)
}

func TestDeleteWalletArchivesWhenUsed(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testDeleteWalletArchivesWhenUsed(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testDeleteWalletArchivesWhenUsed(t, testPostgres(t), "postgres") })
}

func testDeleteWalletArchivesWhenUsed(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-wallet-archive")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Arsip Dompet", "wallet-archive@example.test")

	var used, empty walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas dipakai"}, 201), &used)
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas kosong"}, 201), &empty)
	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 15000, "paidOn": "2026-11-16", "walletId": used.ID,
	}, 201)
	request(t, api, "DELETE", "/v1/wallets/"+used.ID, owner.AccessToken, nil, 204)

	var archived walletFixture
	decodeResponse(t, request(t, api, "GET", "/v1/wallets/"+used.ID, owner.AccessToken, nil, 200), &archived)
	if !archived.Archived {
		t.Fatalf("used wallet was deleted instead of archived: %+v", archived)
	}
	request(t, api, "GET", "/v1/transactions", owner.AccessToken, nil, 200)

	var renamed walletFixture
	decodeResponse(t, request(t, api, "PUT", "/v1/wallets/"+used.ID, owner.AccessToken,
		map[string]any{"name": "Kas dipakai"}, 200), &renamed)
	if !renamed.Archived || renamed.IsDefault {
		t.Fatalf("wallet flags were not preserved on rename: %+v", renamed)
	}

	request(t, api, "PUT", "/v1/wallets/"+used.ID, owner.AccessToken,
		map[string]any{"isDefault": true}, 400)

	request(t, api, "DELETE", "/v1/wallets/"+empty.ID, owner.AccessToken, nil, 204)
	request(t, api, "GET", "/v1/wallets/"+empty.ID, owner.AccessToken, nil, 404)
}

func TestTransactionUsesDefaultWallet(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testTransactionUsesDefaultWallet(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testTransactionUsesDefaultWallet(t, testPostgres(t), "postgres") })
}

func testTransactionUsesDefaultWallet(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-default-wallet")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Dompet Bawaan", "default-wallet@example.test")

	var seeded struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", owner.AccessToken, nil, 200), &seeded)
	if len(seeded.Items) != 1 || !seeded.Items[0].IsDefault {
		t.Fatalf("registration did not seed a default wallet: %+v", seeded.Items)
	}
	first := seeded.Items[0]
	var second walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas cadangan"}, 201), &second)

	var created incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 30000, "paidOn": "2026-11-17",
	}, 201), &created)
	if created.WalletID != first.ID {
		t.Fatalf("transaction did not fall back to the default wallet: %+v", created)
	}

	var recap recapResponse
	decodeResponse(t, request(t, api, "GET",
		"/v1/recap?from=2026-11-01&to=2026-11-30&walletId="+first.ID, owner.AccessToken, nil, 200), &recap)
	if recap.Count != 1 || recap.Total != 30000 {
		t.Fatalf("default wallet recap mismatch: %+v", recap)
	}
}

func TestDraftConfirmSelectsWallet(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testDraftConfirmSelectsWallet(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testDraftConfirmSelectsWallet(t, testPostgres(t), "postgres") })
}

func testDraftConfirmSelectsWallet(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-confirm-wallet"), extractor: demoExtractor{}}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Konfirmasi", "confirm-wallet@example.test")

	var wallet, archived walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas belanja"}, 201), &wallet)
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas lama"}, 201), &archived)

	var draft incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/drafts/extract-text", owner.AccessToken,
		map[string]string{"text": supportedOCRText}, 201), &draft)

	var confirmed incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/drafts/"+draft.ID+"/confirm", owner.AccessToken, map[string]any{
		"amount": 125000, "paidOn": "2026-11-18", "walletId": wallet.ID,
	}, 201), &confirmed)
	if confirmed.WalletID != wallet.ID {
		t.Fatalf("confirmation ignored the chosen wallet: %+v", confirmed)
	}
	var replay incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/drafts/"+draft.ID+"/confirm", owner.AccessToken, map[string]any{
		"amount": 125000, "paidOn": "2026-11-18", "walletId": wallet.ID,
	}, 200), &replay)
	if replay.ID != confirmed.ID {
		t.Fatalf("replayed confirmation returned another transaction: %+v", replay)
	}

	request(t, api, "DELETE", "/v1/wallets/"+archived.ID, owner.AccessToken, nil, 204)

	var secondDraft incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/drafts/extract-text", owner.AccessToken,
		map[string]string{"text": supportedOCRText}, 201), &secondDraft)
	var fallback incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/drafts/"+secondDraft.ID+"/confirm", owner.AccessToken, map[string]any{
		"amount": 125000, "paidOn": "2026-11-19",
	}, 201), &fallback)
	if fallback.WalletID == "" || fallback.WalletID == archived.ID {
		t.Fatalf("draft confirmation did not fall back to the active wallet: %+v", fallback)
	}

	var thirdDraft incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/drafts/extract-text", owner.AccessToken,
		map[string]string{"text": supportedOCRText}, 201), &thirdDraft)
	request(t, api, "POST", "/v1/drafts/"+thirdDraft.ID+"/confirm", owner.AccessToken, map[string]any{
		"amount": 125000, "paidOn": "2026-11-20", "walletId": "missing-wallet",
	}, 400)
}

func TestDefaultWalletLifecycle(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testDefaultWalletLifecycle(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testDefaultWalletLifecycle(t, testPostgres(t), "postgres") })
}

func testDefaultWalletLifecycle(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-default-lifecycle")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Ganti Default", "default-lifecycle@example.test")

	var seeded struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", owner.AccessToken, nil, 200), &seeded)
	if len(seeded.Items) != 1 || !seeded.Items[0].IsDefault {
		t.Fatalf("registration did not seed a default wallet: %+v", seeded.Items)
	}
	old := seeded.Items[0]

	request(t, api, "PUT", "/v1/wallets/"+old.ID, owner.AccessToken,
		map[string]any{"name": old.Name, "archived": true}, 400)
	request(t, api, "DELETE", "/v1/wallets/"+old.ID, owner.AccessToken, nil, 400)

	var replacement walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas baru", "isDefault": true}, 201), &replacement)

	var previous walletFixture
	decodeResponse(t, request(t, api, "GET", "/v1/wallets/"+old.ID, owner.AccessToken, nil, 200), &previous)
	if previous.IsDefault {
		t.Fatalf("old wallet kept the default flag: %+v", previous)
	}
	request(t, api, "PUT", "/v1/wallets/"+old.ID, owner.AccessToken,
		map[string]any{"name": old.Name, "archived": true}, 200)

	var archived walletFixture
	decodeResponse(t, request(t, api, "GET", "/v1/wallets/"+old.ID, owner.AccessToken, nil, 200), &archived)
	if !archived.Archived {
		t.Fatalf("archived wallet is not readable as archived: %+v", archived)
	}
}

func TestRegistrationRollsBackOnWalletFailure(t *testing.T) {
	a := &app{store: newMemoryStore(), secret: []byte("fixture-secret-for-registration-rollback")}
	api := a.routes("memory")
	const email = "rollback@example.test"
	seedWalletError = errors.New("wallet seed failure")
	request(t, api, "POST", "/v1/auth/register", "", map[string]string{
		"businessName": "Usaha Gagal", "email": email, "password": "fixture-123",
	}, 500)
	seedWalletError = nil
	pair := registerFixture(t, api, "Usaha Ulang", email)
	if pair.AccessToken == "" {
		t.Fatal("registration could not be retried after wallet failure")
	}
	var list struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", pair.AccessToken, nil, 200), &list)
	if len(list.Items) != 1 || !list.Items[0].IsDefault {
		t.Fatalf("retried registration has no default wallet: %+v", list.Items)
	}
}

func TestWalletDefaultRules(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testWalletDefaultRules(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testWalletDefaultRules(t, testPostgres(t), "postgres") })
}

func testWalletDefaultRules(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-default-rules")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Aturan Default", "default-rules@example.test")

	var seeded struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", owner.AccessToken, nil, 200), &seeded)
	current := seeded.Items[0]

	request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Arsip bawaan", "archived": true, "isDefault": true}, 400)
	request(t, api, "PUT", "/v1/wallets/"+current.ID, owner.AccessToken,
		map[string]any{"isDefault": false}, 400)
	request(t, api, "PUT", "/v1/wallets/"+current.ID, owner.AccessToken,
		map[string]any{"archived": true, "isDefault": true}, 400)

	var archived walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas lama", "archived": true}, 201), &archived)
	request(t, api, "PUT", "/v1/wallets/"+archived.ID, owner.AccessToken,
		map[string]any{"isDefault": true}, 400)

	var replacement walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas utama baru", "isDefault": true}, 201), &replacement)
	var previous walletFixture
	decodeResponse(t, request(t, api, "GET", "/v1/wallets/"+current.ID, owner.AccessToken, nil, 200), &previous)
	if previous.IsDefault || !replacement.IsDefault {
		t.Fatalf("default transfer did not revoke the old default: old=%+v new=%+v", previous, replacement)
	}

	request(t, api, "DELETE", "/v1/wallets/"+replacement.ID, owner.AccessToken, nil, 400)
	request(t, api, "PUT", "/v1/wallets/"+replacement.ID, owner.AccessToken,
		map[string]any{"archived": true}, 400)
}

func TestUpdateKeepsWalletAndType(t *testing.T) {
	t.Run("memory", func(t *testing.T) { testUpdateKeepsWalletAndType(t, newMemoryStore(), "memory") })
	t.Run("postgres", func(t *testing.T) { testUpdateKeepsWalletAndType(t, testPostgres(t), "postgres") })
}

func testUpdateKeepsWalletAndType(t *testing.T, store storage, storageMode string) {
	t.Helper()
	a := &app{store: store, secret: []byte("fixture-secret-for-update-merge")}
	api := a.routes(storageMode)
	owner := registerFixture(t, api, "Usaha Koreksi", "update-merge@example.test")

	var seeded struct {
		Items []walletFixture `json:"items"`
	}
	decodeResponse(t, request(t, api, "GET", "/v1/wallets", owner.AccessToken, nil, 200), &seeded)
	first := seeded.Items[0]
	var second walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas kedua"}, 201), &second)

	var created incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 40000, "paidOn": "2026-11-22",
		"type": "expense", "walletId": first.ID, "note": "awal",
	}, 201), &created)

	var corrected incomeRecord
	decodeResponse(t, request(t, api, "PUT", "/v1/transactions/"+created.ID, owner.AccessToken, map[string]any{
		"amount": 45000, "paidOn": "2026-11-22", "note": "koreksi nominal",
	}, 200), &corrected)
	if corrected.Amount != 45000 || corrected.Type != "expense" || corrected.WalletID != first.ID {
		t.Fatalf("legacy update changed wallet or type: %+v", corrected)
	}

	var moved incomeRecord
	decodeResponse(t, request(t, api, "PUT", "/v1/transactions/"+created.ID, owner.AccessToken, map[string]any{
		"amount": 50000, "paidOn": "2026-11-22", "type": "income", "walletId": second.ID,
	}, 200), &moved)
	if moved.Type != "income" || moved.WalletID != second.ID {
		t.Fatalf("explicit wallet or type change was ignored: %+v", moved)
	}
	request(t, api, "PUT", "/v1/transactions/"+created.ID, owner.AccessToken, map[string]any{
		"amount": 50000, "paidOn": "2026-11-22", "walletId": "missing-wallet",
	}, 400)
}

func TestConfirmRequiresActiveWallet(t *testing.T) {
	store := newMemoryStore()
	a := &app{store: store, secret: []byte("fixture-secret-for-confirm-no-wallet")}
	api := a.routes("memory")
	entry := account{ID: newID(), Business: "Usaha Lama", Email: "legacy-confirm@example.test", PasswordHash: "x"}
	if err := store.register(context.Background(), entry, "refresh"); err != nil {
		t.Fatal(err)
	}
	draftID := newID()
	payload := []byte(`{"id":"` + draftID + `","amount":0,"paidOn":"","status":"draft"}`)
	if err := store.records(context.Background(), entry.ID, true, func(s recordStore) error {
		return s.insert("draft", draftID, payload, "")
	}); err != nil {
		t.Fatal(err)
	}
	pair, err := a.tokens(entry.ID, entry.Business)
	if err != nil {
		t.Fatal(err)
	}
	request(t, api, "POST", "/v1/drafts/"+draftID+"/confirm", pair.AccessToken, map[string]any{
		"amount": 10000, "paidOn": "2026-11-23",
	}, 400)
}

func TestArchivedWalletSelection(t *testing.T) {
	a := &app{store: newMemoryStore(), secret: []byte("fixture-secret-for-archived-selection")}
	api := a.routes("memory")
	owner := registerFixture(t, api, "Usaha Arsip Pilihan", "archived-selection@example.test")

	var oldWallet, active walletFixture
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas lama", "archived": true}, 201), &oldWallet)
	decodeResponse(t, request(t, api, "POST", "/v1/wallets", owner.AccessToken,
		map[string]any{"name": "Kas aktif"}, 201), &active)

	request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 12000, "paidOn": "2026-11-23", "walletId": oldWallet.ID,
	}, 400)

	var created incomeRecord
	decodeResponse(t, request(t, api, "POST", "/v1/transactions", owner.AccessToken, map[string]any{
		"requestId": newID(), "amount": 12000, "paidOn": "2026-11-23", "walletId": active.ID,
	}, 201), &created)
	request(t, api, "PUT", "/v1/transactions/"+created.ID, owner.AccessToken, map[string]any{
		"amount": 12000, "paidOn": "2026-11-23", "walletId": oldWallet.ID,
	}, 400)

	legacy := incomeRecord{ID: newID(), incomeFields: incomeFields{
		Amount: 9000, PaidOn: "2026-11-01", Type: "income", WalletID: oldWallet.ID, Source: sourceManual,
	}}
	rawLegacy, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.store.records(context.Background(), func() string {
		id, _ := a.parse(owner.AccessToken, "access")
		return id
	}(), true, func(s recordStore) error {
		return s.insert("transaction", legacy.ID, rawLegacy, "")
	}); err != nil {
		t.Fatal(err)
	}

	var corrected incomeRecord
	decodeResponse(t, request(t, api, "PUT", "/v1/transactions/"+legacy.ID, owner.AccessToken, map[string]any{
		"amount": 9500, "paidOn": "2026-11-01",
	}, 200), &corrected)
	if corrected.WalletID != oldWallet.ID || corrected.Amount != 9500 {
		t.Fatalf("historical correction moved the archived wallet: %+v", corrected)
	}
	var moved incomeRecord
	decodeResponse(t, request(t, api, "PUT", "/v1/transactions/"+legacy.ID, owner.AccessToken, map[string]any{
		"amount": 9500, "paidOn": "2026-11-01", "walletId": active.ID,
	}, 200), &moved)
	if moved.WalletID != active.ID {
		t.Fatalf("moving to an active wallet failed: %+v", moved)
	}
}
