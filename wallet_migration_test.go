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

	if err := migrate(ctx, db); err != nil {
		t.Fatal("initial migration:", err)
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO accounts(id,business,email,password) VALUES ('shop','Toko Uji','wallet@example.test','fixture')`); err != nil {
		t.Fatal("seed account:", err)
	}
	if err := migrate(ctx, db); err != nil {
		t.Fatal("wallet default migration:", err)
	}

	var walletID string
	var isDefault bool
	if err := db.QueryRowContext(ctx,
		`SELECT id, is_default FROM wallets WHERE account='shop'`).Scan(&walletID, &isDefault); err != nil {
		t.Fatal("default wallet was not seeded:", err)
	}
	if !validRecordID(walletID) {
		t.Fatalf("seeded wallet id is not usable: %q", walletID)
	}
	if !isDefault {
		t.Fatal("seeded wallet is not the default")
	}

	var columns, index, trigger bool
	for query, target := range map[string]*bool{
		`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='categories' AND column_name='type')`:       &columns,
		`SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname='wallets_account_default')`:                                 &index,
		`SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='rekaptf_record_projection')`:                                  &trigger,
	} {
		if err := db.QueryRowContext(ctx, query).Scan(target); err != nil {
			t.Fatal("inspect migrated schema:", err)
		}
	}
	if !columns || !index || !trigger {
		t.Fatalf("migration incomplete: type column=%v default index=%v trigger=%v", columns, index, trigger)
	}

	if _, err := db.ExecContext(ctx,
		`INSERT INTO transactions(account,id,data) VALUES ('shop','legacy','{"id":"legacy","amount":15000,"paidOn":"2026-11-01"}')`); err != nil {
		t.Fatal("seed legacy transaction:", err)
	}
	for range 2 {
		if err := migrate(ctx, db); err != nil {
			t.Fatal("repeated migration:", err)
		}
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
		`SELECT count(*) FROM rekaptf_schema_migrations WHERE version IN ('wallet_default_v1','wallet_backfill_v1','typed_business_records_v4')`).Scan(&versioned); err != nil || versioned != 3 {
		t.Fatalf("migration markers missing: %d (%v)", versioned, err)
	}
}
