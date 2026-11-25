package main

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestPostgresNormalizationUpgrade(t *testing.T) {
	db := testPostgresSchema(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	for _, ddl := range legacyStorageDDL {
		if _, err := db.ExecContext(ctx, ddl); err != nil {
			t.Fatal("create legacy schema:", err)
		}
	}
	seed := []string{
		`INSERT INTO accounts(id,business,email,password) VALUES ('shop','Toko Uji','test@example.test','fixture')`,
		`INSERT INTO categories(account,id,data) VALUES ('shop','cat','{"id":"cat","name":"Penjualan","note":""}')`,
		`INSERT INTO payers(account,id,data) VALUES ('shop','payer','{"id":"payer","name":"Pelanggan Uji","note":""}')`,
		`INSERT INTO drafts(account,id,data,confirmation) VALUES ('shop','proof',
		    '{"id":"proof","amount":17000,"paidOn":"2026-11-24","status":"converted","categoryId":"cat","payerId":"payer"}',
		    '{"id":"entry","amount":17000}')`,
		`INSERT INTO drafts(account,id,data) VALUES ('shop','pending','{"id":"pending","amount":0,"paidOn":"","status":"draft"}')`,
		`INSERT INTO transactions(account,id,data,draft_id) VALUES ('shop','entry',
		    '{"id":"entry","amount":17000,"paidOn":"2026-11-24","categoryId":"cat","payerId":"payer","payerName":"Nama di Bukti","extra":{"note":"uji"}}','proof')`,
		`INSERT INTO saved_recaps(account,id,data) VALUES ('shop','recent','{"id":"recent","name":"November","period":"month","from":"2026-11-01","to":"2026-11-30"}')`,
	}
	for _, statement := range seed {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatal("seed legacy rows:", err)
		}
	}
	const invalidDate = `UPDATE transactions SET data=jsonb_set(data,'{paidOn}','"bad date"') WHERE account='shop' AND id='entry'`
	if _, err := db.ExecContext(ctx, invalidDate); err != nil {
		t.Fatal("seed invalid legacy date:", err)
	}
	if err := migrate(ctx, db); err == nil {
		t.Fatal("upgrade accepted invalid legacy date")
	}
	var unchanged string
	if err := db.QueryRowContext(ctx, `SELECT data->>'paidOn' FROM transactions WHERE account='shop' AND id='entry'`).Scan(&unchanged); err != nil || unchanged != "bad date" {
		t.Fatalf("failed upgrade did not preserve input row: %q (%v)", unchanged, err)
	}
	if _, err := db.ExecContext(ctx, `UPDATE transactions SET data=jsonb_set(data,'{paidOn}','"2026-11-24"') WHERE account='shop' AND id='entry'`); err != nil {
		t.Fatal("restore valid synthetic date before retry:", err)
	}
	for range 2 {
		if err := migrate(ctx, db); err != nil {
			t.Fatal("upgrade existing schema:", err)
		}
	}

	var amount int64
	var date, payerName, extra string
	err := db.QueryRowContext(ctx, `SELECT amount, to_char(paid_date,'YYYY-MM-DD'), receipt_payer_name, data #>> '{extra,note}'
		FROM transactions WHERE account='shop' AND id='entry'`).Scan(&amount, &date, &payerName, &extra)
	if err != nil || amount != 17000 || date != "2026-11-24" || payerName != "Nama di Bukti" || extra != "uji" {
		t.Fatalf("backfilled transaction: %d %q %q %q (%v)", amount, date, payerName, extra, err)
	}
	records := postgresRecords{ctx: ctx, db: db, account: "shop"}
	draft, err := records.get("draft", "proof")
	var confirmed incomeRecord
	if err != nil || json.Unmarshal(draft.confirmation, &confirmed) != nil || confirmed.ID != "entry" || confirmed.Amount != 17000 {
		t.Fatalf("original confirmation no longer available: %s (%v)", draft.confirmation, err)
	}
	list, err := records.list("transaction", "2026-11-24", "2026-11-24")
	if err != nil || len(list) != 1 {
		t.Fatalf("inclusive date range: %d rows (%v)", len(list), err)
	}

	if _, err := db.ExecContext(ctx, `UPDATE transactions SET data=jsonb_set(data,'{amount}','23000') WHERE account='shop' AND id='entry'`); err != nil {
		t.Fatal("legacy writer:", err)
	}
	row, err := records.get("transaction", "entry")
	var edited incomeRecord
	if err != nil || json.Unmarshal(row.data, &edited) != nil || edited.Amount != 23000 {
		t.Fatalf("new reader did not see legacy write: %s (%v)", row.data, err)
	}
	edited.Amount = 25000
	payload, err := json.Marshal(edited)
	if err != nil {
		t.Fatal(err)
	}
	if err := records.update("transaction", "entry", payload, nil); err != nil {
		t.Fatal("new writer:", err)
	}
	err = db.QueryRowContext(ctx, `SELECT (data->>'amount')::bigint, data #>> '{extra,note}'
		FROM transactions WHERE account='shop' AND id='entry'`).Scan(&amount, &extra)
	if err != nil || amount != 25000 || extra != "uji" {
		t.Fatalf("legacy reader did not get updated projection: %d %q (%v)", amount, extra, err)
	}
}
