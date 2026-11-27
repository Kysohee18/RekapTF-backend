package main

import (
	"context"
	"testing"
	"time"
)

// Uji ini hanya berjalan bila REKAP_TEST_DATABASE_URL diisi database uji
// terpisah. Eksekusinya sengaja ditunda sampai Codex atau pengguna menyetujui.
func TestPostgresWalletMigration(t *testing.T) {
	db := testPostgresSchema(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// Skema dan data lama harus ada sebelum migrasi pertama, karena penanda
	// versi membuat seed dan backfill hanya berjalan sekali.
	for _, ddl := range legacyStorageDDL {
		if _, err := db.ExecContext(ctx, ddl); err != nil {
			t.Fatal("create legacy schema:", err)
		}
	}
	seed := []string{
		`INSERT INTO accounts(id,business,email,password) VALUES ('shop','Toko Uji','wallet@example.test','fixture')`,
		`INSERT INTO accounts(id,business,email,password) VALUES ('store','Toko Lama','store@example.test','fixture')`,
		`INSERT INTO wallets(account,id,data) VALUES ('store','lama','{"id":"lama","name":"Dompet lama","note":""}')`,
		`INSERT INTO transactions(account,id,data) VALUES ('shop','legacy','{"id":"legacy","amount":15000,"paidOn":"2026-11-01"}')`,
	}
	for _, statement := range seed {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatal("seed legacy rows:", err)
		}
	}

	for range 2 {
		if err := migrate(ctx, db); err != nil {
			t.Fatal("wallet migration:", err)
		}
	}

	var walletID string
	var isDefault bool
	if err := db.QueryRowContext(ctx,
		`SELECT id, is_default FROM wallets WHERE account='shop'`).Scan(&walletID, &isDefault); err != nil {
		t.Fatal("default wallet was not seeded:", err)
	}
	if !validRecordID(walletID) || !isDefault {
		t.Fatalf("seeded wallet is not usable: %q default=%v", walletID, isDefault)
	}

	var storeWallet string
	var storeDefault bool
	if err := db.QueryRowContext(ctx,
		`SELECT id, is_default FROM wallets WHERE account='store'`).Scan(&storeWallet, &storeDefault); err != nil {
		t.Fatal("legacy wallet disappeared:", err)
	}
	if storeWallet != "lama" || !storeDefault {
		t.Fatalf("legacy wallet without a default was not recovered: id=%q default=%v", storeWallet, storeDefault)
	}

	var columns, index, trigger bool
	for query, target := range map[string]*bool{
		`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='categories' AND column_name='type')`: &columns,
		`SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname='wallets_account_default')`:                            &index,
		`SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='rekaptf_record_projection')`:                             &trigger,
	} {
		if err := db.QueryRowContext(ctx, query).Scan(target); err != nil {
			t.Fatal("inspect migrated schema:", err)
		}
	}
	if !columns || !index || !trigger {
		t.Fatalf("migration incomplete: type column=%v default index=%v trigger=%v", columns, index, trigger)
	}

	var amount int64
	var paidOn, walletJSON, walletColumn, kind string
	err := db.QueryRowContext(ctx, `SELECT amount, to_char(paid_date,'YYYY-MM-DD'),
		coalesce(data->>'walletId',''), coalesce(wallet_ref,''), type
		FROM transactions WHERE account='shop' AND id='legacy'`).Scan(&amount, &paidOn, &walletJSON, &walletColumn, &kind)
	if err != nil {
		t.Fatal("legacy transaction was not migrated:", err)
	}
	if amount != 15000 || paidOn != "2026-11-01" || kind != "income" {
		t.Fatalf("legacy values changed: amount=%d date=%q type=%q", amount, paidOn, kind)
	}
	if walletJSON != walletID || walletColumn != walletID {
		t.Fatalf("legacy wallet backfill mismatch: json=%q column=%q want=%q", walletJSON, walletColumn, walletID)
	}

	var wallets int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM wallets WHERE account='shop'`).Scan(&wallets); err != nil || wallets != 1 {
		t.Fatalf("repeated migration created extra wallets: %d (%v)", wallets, err)
	}
	var versioned int
	if err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM rekaptf_schema_migrations WHERE version IN
		 ('wallet_default_v1','wallet_default_v2','wallet_backfill_v1','typed_business_records_v4')`).Scan(&versioned); err != nil || versioned != 4 {
		t.Fatalf("migration markers missing: %d (%v)", versioned, err)
	}
}

// Uji jalur upgrade dari database yang sudah pernah menjalankan migrasi lama.
func TestPostgresWalletUpgradeWithOldMarkers(t *testing.T) {
	db := testPostgresSchema(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	for _, ddl := range legacyStorageDDL {
		if _, err := db.ExecContext(ctx, ddl); err != nil {
			t.Fatal("create legacy schema:", err)
		}
	}
	if err := migrate(ctx, db); err != nil {
		t.Fatal("baseline migration:", err)
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO accounts(id,business,email,password) VALUES ('old','Toko Lama','old@example.test','fixture')`); err != nil {
		t.Fatal("seed old account:", err)
	}
	// Bawaan terarsip dari versi sebelumnya dan transaksi yang terlewat backfill.
	seed := []string{
		`INSERT INTO wallets(account,id,data) VALUES ('old','arsip',
		 '{"id":"arsip","name":"Dompet lama","note":"","archived":true,"isDefault":true}')`,
		`INSERT INTO transactions(account,id,data) VALUES ('old','lewat',
		 '{"id":"lewat","amount":21000,"paidOn":"2026-10-02"}')`,
		`DELETE FROM rekaptf_schema_migrations WHERE version IN ('wallet_default_v2','wallet_default_v3')`,
	}
	for _, statement := range seed {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatal("seed upgrade state:", err)
		}
	}
	if err := migrate(ctx, db); err != nil {
		t.Fatal("upgrade migration:", err)
	}

	var archivedDefault bool
	if err := db.QueryRowContext(ctx,
		`SELECT is_default FROM wallets WHERE account='old' AND id='arsip'`).Scan(&archivedDefault); err != nil {
		t.Fatal("archived wallet disappeared:", err)
	}
	if archivedDefault {
		t.Fatal("archived wallet is still the default")
	}
	var activeID string
	if err := db.QueryRowContext(ctx,
		`SELECT id FROM wallets WHERE account='old' AND archived=false AND is_default`).Scan(&activeID); err != nil {
		t.Fatal("no active default wallet after upgrade:", err)
	}
	var walletJSON, walletColumn string
	var amount int64
	err := db.QueryRowContext(ctx, `SELECT coalesce(data->>'walletId',''), coalesce(wallet_ref,''), amount
		FROM transactions WHERE account='old' AND id='lewat'`).Scan(&walletJSON, &walletColumn, &amount)
	if err != nil {
		t.Fatal("late transaction was not migrated:", err)
	}
	if walletJSON != activeID || walletColumn != activeID || amount != 21000 {
		t.Fatalf("late backfill mismatch: json=%q column=%q amount=%d want=%q", walletJSON, walletColumn, amount, activeID)
	}
	var duplicates int
	if err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM wallets WHERE account='old' AND is_default`).Scan(&duplicates); err != nil || duplicates != 1 {
		t.Fatalf("upgrade must keep exactly one default: %d (%v)", duplicates, err)
	}
}
