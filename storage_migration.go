package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
)

// All identifiers below are internal constants, never client input.
type recordField struct {
	column string
	key    string
	ddl    string
}

var namedFields = []recordField{
	{"name", "name", "text NOT NULL"},
	{"note", "note", "text NOT NULL"},
}

var incomeColumns = []recordField{
	{"amount", "amount", "bigint NOT NULL"},
	{"paid_date", "paidOn", "date"},
	{"receipt_payer_name", "payerName", "text NOT NULL"},
	{"receipt_reference", "reference", "text NOT NULL"},
	{"note", "note", "text NOT NULL"},
	{"source", "source", "text NOT NULL"},
	{"category_ref", "categoryId", "text"},
	{"payer_ref", "payerId", "text"},
	{"type", "type", "text NOT NULL DEFAULT 'income'"},
	{"wallet_ref", "walletId", "text"},
}

var categoryFields = []recordField{
	{"name", "name", "text NOT NULL"},
	{"note", "note", "text NOT NULL"},
	{"type", "type", "text NOT NULL DEFAULT 'income'"},
}

var walletFields = []recordField{
	{"name", "name", "text NOT NULL"},
	{"note", "note", "text NOT NULL"},
	{"archived", "archived", "boolean NOT NULL DEFAULT false"},
	{"is_default", "isDefault", "boolean NOT NULL DEFAULT false"},
}

var savedRecapFields = []recordField{
	{"name", "name", "text NOT NULL"},
	{"period", "period", "text NOT NULL"},
	{"from_date", "from", "date NOT NULL"},
	{"to_date", "to", "date NOT NULL"},
}

func fieldsFor(kind string) []recordField {
	switch kind {
	case "category":
		return categoryFields
	case "payer":
		return namedFields
	case "wallet":
		return walletFields
	case "savedRecap":
		return savedRecapFields
	case "draft":
		return append(append([]recordField(nil), incomeColumns...), recordField{"status", "status", "text NOT NULL"})
	case "transaction":
		return incomeColumns
	default:
		panic("unexpected record kind")
	}
}

func (f recordField) fromJSON(payload string) string {
	extracted := "(" + payload + "->>'" + f.key + "')"
	switch {
	case strings.HasPrefix(f.ddl, "bigint"):
		return extracted + "::bigint"
	case strings.HasPrefix(f.ddl, "date"):
		return "nullif(" + extracted + ",'')::date"
	case strings.HasPrefix(f.ddl, "boolean"):
		return "coalesce(" + extracted + ",'false')::boolean"
	case strings.HasPrefix(f.ddl, "text NOT NULL DEFAULT "):
		return "coalesce(" + extracted + "," + strings.TrimPrefix(f.ddl, "text NOT NULL DEFAULT ") + ")"
	case f.ddl == "text":
		return "nullif(" + extracted + ",'')"
	default:
		return "coalesce(" + extracted + ",'')"
	}
}

// Build the API shape from the typed columns. The legacy payload is carried
// forward for keys this backend does not own.
func recordJSON(kind, prefix string) string {
	args := []string{"'id'", prefix + "id"}
	for _, field := range fieldsFor(kind) {
		value := prefix + field.column
		if strings.HasPrefix(field.ddl, "date") {
			value = "coalesce(to_char(" + value + ",'YYYY-MM-DD'),'')"
		} else if field.ddl == "text" {
			value = "coalesce(" + value + ",'')"
		}
		args = append(args, "'"+field.key+"'", value)
	}
	return "coalesce(" + prefix + "data,'{}'::jsonb) || jsonb_build_object(" + strings.Join(args, ",") + ")"
}

func migrateNormalizedRecords(ctx context.Context, tx *sql.Tx) error {
	// The outer transaction also owns the migration advisory lock. A migration
	// marker is committed only after every table and index is ready.
	const version = "typed_business_records_v4"
	if err := execNormalization(ctx, tx, "schema", "create migration ledger",
		"CREATE TABLE IF NOT EXISTS rekaptf_schema_migrations (version text PRIMARY KEY)"); err != nil {
		return err
	}
	var applied bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM rekaptf_schema_migrations WHERE version=$1)", version).Scan(&applied); err != nil || applied {
		return err
	}
	for _, kind := range []string{"category", "payer", "wallet", "savedRecap", "draft", "transaction"} {
		if err := normalizeRecordTable(ctx, tx, kind); err != nil {
			return err
		}
	}
	if err := execNormalization(ctx, tx, "transactions", "create date index",
		"CREATE INDEX IF NOT EXISTS transactions_workspace_paid_date ON transactions (account, paid_date)"); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO rekaptf_schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING", version)
	return err
}

func migrateDefaultWallets(ctx context.Context, tx *sql.Tx) error {
	const version = "wallet_default_v1"
	var applied bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM rekaptf_schema_migrations WHERE version=$1)", version).Scan(&applied); err != nil || applied {
		return err
	}
	for _, step := range []struct{ name, query string }{
		{"create default index", `CREATE UNIQUE INDEX IF NOT EXISTS wallets_account_default
			ON wallets (account) WHERE is_default`},
		{"seed default wallets", `INSERT INTO wallets (account, id, data)
			SELECT a.id, md5(a.id || ':wallet-default'),
				jsonb_build_object('name','Dompet utama','note','','archived',false,'isDefault',true)
			FROM accounts a
			WHERE NOT EXISTS (SELECT 1 FROM wallets w WHERE w.account = a.id)
			ON CONFLICT DO NOTHING`},
	} {
		if _, err := tx.ExecContext(ctx, step.query); err != nil {
			return fmt.Errorf("default wallet: %s failed: %w", step.name, err)
		}
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO rekaptf_schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING", version)
	return err
}

func migrateWalletRefs(ctx context.Context, tx *sql.Tx) error {
	const version = "wallet_backfill_v1"
	var applied bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM rekaptf_schema_migrations WHERE version=$1)", version).Scan(&applied); err != nil || applied {
		return err
	}
	query := `UPDATE transactions t
		SET data = jsonb_set(t.data, '{walletId}', to_jsonb(w.id), true)
		FROM wallets w
		WHERE w.account = t.account AND w.is_default AND w.archived = false
		  AND coalesce(t.data->>'walletId','') = ''`
	if _, err := tx.ExecContext(ctx, query); err != nil {
		return fmt.Errorf("wallet backfill failed: %w", err)
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO rekaptf_schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING", version)
	return err
}
func migrateDefaultWalletRecovery(ctx context.Context, tx *sql.Tx) error {
	const version = "wallet_default_v2"
	var applied bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM rekaptf_schema_migrations WHERE version=$1)", version).Scan(&applied); err != nil || applied {
		return err
	}
	promote := `UPDATE wallets w
		SET is_default = true, data = jsonb_set(w.data, '{isDefault}', 'true', true)
		WHERE w.archived = false AND w.is_default = false
		  AND NOT EXISTS (SELECT 1 FROM wallets d WHERE d.account = w.account AND d.is_default)
		  AND w.id = (SELECT min(x.id) FROM wallets x WHERE x.account = w.account AND x.archived = false)`
	if _, err := tx.ExecContext(ctx, promote); err != nil {
		return fmt.Errorf("default wallet recovery: promote failed: %w", err)
	}
	seed := `INSERT INTO wallets (account, id, data)
		SELECT a.id, md5(a.id || ':wallet-default-v2'),
			jsonb_build_object('name','Dompet utama','note','','archived',false,'isDefault',true)
		FROM accounts a
		WHERE NOT EXISTS (SELECT 1 FROM wallets w WHERE w.account = a.id AND w.is_default)
		ON CONFLICT DO NOTHING`
	if _, err := tx.ExecContext(ctx, seed); err != nil {
		return fmt.Errorf("default wallet recovery: seed failed: %w", err)
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO rekaptf_schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING", version)
	return err
}
func migrateWalletRecoveryV3(ctx context.Context, tx *sql.Tx) error {
	const version = "wallet_default_v3"
	var applied bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM rekaptf_schema_migrations WHERE version=$1)", version).Scan(&applied); err != nil || applied {
		return err
	}
	steps := []struct{ name, query string }{
		{"clear archived default", `UPDATE wallets
			SET is_default = false, data = jsonb_set(data, '{isDefault}', 'false', true)
			WHERE archived = true AND is_default = true`},
		{"promote active default", `UPDATE wallets w
			SET is_default = true, data = jsonb_set(w.data, '{isDefault}', 'true', true)
			WHERE w.archived = false AND w.is_default = false
			  AND NOT EXISTS (SELECT 1 FROM wallets d WHERE d.account = w.account AND d.is_default)
			  AND w.id = (SELECT min(x.id) FROM wallets x WHERE x.account = w.account AND x.archived = false)`},
		{"seed missing default", `INSERT INTO wallets (account, id, data)
			SELECT a.id, md5(a.id || ':wallet-default-v3'),
				jsonb_build_object('name','Dompet utama','note','','archived',false,'isDefault',true)
			FROM accounts a
			WHERE NOT EXISTS (SELECT 1 FROM wallets w WHERE w.account = a.id AND w.is_default)
			ON CONFLICT DO NOTHING`},
		{"backfill late transactions", `UPDATE transactions t
			SET data = jsonb_set(t.data, '{walletId}', to_jsonb(w.id), true)
			FROM wallets w
			WHERE w.account = t.account AND w.is_default AND w.archived = false
			  AND coalesce(t.data->>'walletId','') = ''`},
	}
	for _, step := range steps {
		if _, err := tx.ExecContext(ctx, step.query); err != nil {
			return fmt.Errorf("wallet recovery: %s failed: %w", step.name, err)
		}
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO rekaptf_schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING", version)
	return err
}
func normalizeRecordTable(ctx context.Context, tx *sql.Tx, kind string) error {
	table := recordTable(kind)
	fields := fieldsFor(kind)
	add := make([]string, 0, len(fields))
	backfill := make([]string, 0, len(fields))
	required := make([]string, 0, len(fields)+1)
	legacy := make([]string, 0, len(fields))
	for _, field := range fields {
		add = append(add, "ADD COLUMN IF NOT EXISTS "+field.column+" "+strings.TrimSuffix(field.ddl, " NOT NULL"))
		backfill = append(backfill, field.column+"="+field.fromJSON("data"))
		if strings.HasSuffix(field.ddl, " NOT NULL") {
			required = append(required, "ALTER COLUMN "+field.column+" SET NOT NULL")
		}
		legacy = append(legacy, "NEW."+field.column+" := "+field.fromJSON("NEW.data")+";")
	}
	switch kind {
	case "draft":
		required = append(required, "DROP CONSTRAINT IF EXISTS drafts_typed_check, ADD CONSTRAINT drafts_typed_check CHECK (amount >= 0 AND status IN ('draft','converted'))")
	case "transaction":
		required = append(required, "DROP CONSTRAINT IF EXISTS transactions_typed_check, ADD CONSTRAINT transactions_typed_check CHECK (amount > 0 AND paid_date IS NOT NULL AND type IN ('income','expense'))")
	case "savedRecap":
		required = append(required, "DROP CONSTRAINT IF EXISTS saved_recaps_typed_check, ADD CONSTRAINT saved_recaps_typed_check CHECK (period IN ('day','week','month','custom') AND from_date <= to_date)")
	}
	function := "rekaptf_sync_" + table
	for _, step := range []struct{ name, query string }{
		{"add typed columns", "ALTER TABLE " + table + " " + strings.Join(add, ",")},
		{"backfill typed columns", "UPDATE " + table + " SET " + strings.Join(backfill, ",")},
		{"enforce typed columns", "ALTER TABLE " + table + " " + strings.Join(required, ",")},
		{"create compatibility function", "CREATE OR REPLACE FUNCTION " + function + "() RETURNS trigger LANGUAGE plpgsql AS $$" +
			" BEGIN IF NEW.data IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.data IS DISTINCT FROM OLD.data) THEN " +
			strings.Join(legacy, " ") + " END IF; NEW.data := " + recordJSON(kind, "NEW.") +
			"; RETURN NEW; END; $$"},
		{"drop compatibility trigger", "DROP TRIGGER IF EXISTS rekaptf_record_projection ON " + table},
		{"enable compatibility trigger", "CREATE TRIGGER rekaptf_record_projection BEFORE INSERT OR UPDATE ON " +
			table + " FOR EACH ROW EXECUTE FUNCTION " + function + "()"},
	} {
		if err := execNormalization(ctx, tx, table, step.name, step.query); err != nil {
			return err
		}
	}
	return nil
}

func execNormalization(ctx context.Context, tx *sql.Tx, table, step, query string) error {
	if _, err := tx.ExecContext(ctx, query); err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) {
			// PostgreSQL errors can include row values. Keep them out of startup logs.
			return fmt.Errorf("normalize %s: %s failed (SQLSTATE %s)", table, step, pgErr.Code)
		}
		return fmt.Errorf("normalize %s: %s: %w", table, step, err)
	}
	return nil
}
