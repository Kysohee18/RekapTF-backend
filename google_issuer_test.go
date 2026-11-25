package main

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

func TestGoogleIssuerFormsShareOneAccount(t *testing.T) {
	api, _, fixture := newGoogleTestApp(t)

	legacyClaims := fixture.claims()
	legacyClaims.Issuer = legacyGoogleIssuer
	var created tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": fixture.token(t, legacyClaims), "businessName": "Usaha Google",
	}, 201), &created)

	// Bentuk issuer lain dengan sub yang sama harus membuka akun yang sama.
	canonical := fixture.claims()
	canonical.Email = "pemilik@example.test"
	var again tokenPair
	decodeResponse(t, request(t, api, "POST", "/v1/auth/google", "", map[string]string{
		"idToken": fixture.token(t, canonical),
	}, 200), &again)
	if again.BusinessName != "Usaha Google" {
		t.Fatalf("issuer baku harus membuka akun yang sama, dapat %q", again.BusinessName)
	}
	assertAccount(t, api, again.AccessToken, "/v1/account", "Usaha Google")
}

func TestGoogleMemoryStoreMigratesLegacyIssuerOnRead(t *testing.T) {
	store := newMemoryStore()
	entry := account{ID: newID(), Business: "Usaha Lama", Email: "pemilik@example.test", PasswordHash: "x"}
	if err := store.register(context.Background(), entry, "refresh"); err != nil {
		t.Fatal("register:", err)
	}
	// Simulasikan baris lama yang tersimpan pada bentuk issuer tanpa skema.
	memoryGoogleIdentities.mu.Lock()
	memoryGoogleIdentities.links[store] = map[string]memoryGoogleIdentity{
		memoryGoogleKey(legacyGoogleIssuer, "google-subject-1"): {accountID: entry.ID, email: entry.Email},
	}
	memoryGoogleIdentities.mu.Unlock()

	found, err := store.googleIdentity(context.Background(), canonicalGoogleIssuer, "google-subject-1")
	if err != nil || found.ID != entry.ID {
		t.Fatalf("baris lama harus terbaca lewat issuer baku, err=%v", err)
	}
	memoryGoogleIdentities.mu.Lock()
	_, legacyStillThere := memoryGoogleIdentities.links[store][memoryGoogleKey(legacyGoogleIssuer, "google-subject-1")]
	_, canonicalThere := memoryGoogleIdentities.links[store][memoryGoogleKey(canonicalGoogleIssuer, "google-subject-1")]
	memoryGoogleIdentities.mu.Unlock()
	if legacyStillThere || !canonicalThere {
		t.Fatal("baris lama harus dipindahkan ke issuer baku")
	}
}

func TestGoogleIssuerMigrationOnPostgres(t *testing.T) {
	store := testPostgres(t)
	ctx := context.Background()
	seed := account{ID: newID(), Business: "Usaha Lama", Email: "lama-" + newID() + "@example.test", PasswordHash: "x"}
	if err := store.register(ctx, seed, "refresh"); err != nil {
		t.Fatal("seed account:", err)
	}

	t.Run("rewrites legacy rows", func(t *testing.T) {
		if _, err := store.db.ExecContext(ctx, `INSERT INTO google_identities(issuer,subject,account_id,email)
			VALUES($1,$2,$3,$4)`, legacyGoogleIssuer, "legacy-subject", seed.ID, seed.Email); err != nil {
			t.Fatal("insert legacy identity:", err)
		}
		if err := inTx(ctx, store.db, migrateCanonicalGoogleIssuer); err != nil {
			t.Fatal("migrate legacy issuer:", err)
		}
		if _, err := store.googleIdentity(ctx, canonicalGoogleIssuer, "legacy-subject"); err != nil {
			t.Fatal("identity must be readable after migration:", err)
		}
	})

	t.Run("stops on conflict", func(t *testing.T) {
		accountB := account{ID: newID(), Business: "Usaha B", Email: "b-" + newID() + "@example.test", PasswordHash: "x"}
		if err := store.register(ctx, accountB, "refresh"); err != nil {
			t.Fatal("seed second account:", err)
		}
		accountC := account{ID: newID(), Business: "Usaha C", Email: "c-" + newID() + "@example.test", PasswordHash: "x"}
		if err := store.register(ctx, accountC, "refresh"); err != nil {
			t.Fatal("seed third account:", err)
		}
		for _, row := range []struct{ issuer, subject, accountID string }{
			{legacyGoogleIssuer, "conflict-subject", accountB.ID},
			{canonicalGoogleIssuer, "conflict-subject", accountC.ID},
		} {
			if _, err := store.db.ExecContext(ctx, `INSERT INTO google_identities(issuer,subject,account_id,email)
				VALUES($1,$2,$3,$4)`, row.issuer, row.subject, row.accountID, accountB.Email); err != nil {
				t.Fatal("insert conflicting identity:", err)
			}
		}
		err := inTx(ctx, store.db, migrateCanonicalGoogleIssuer)
		if err == nil || !strings.Contains(err.Error(), "migrasi issuer Google dihentikan") {
			t.Fatalf("konflik issuer harus menghentikan migrasi, dapat %v", err)
		}
	})
}

func inTx(ctx context.Context, db *sql.DB, fn func(context.Context, *sql.Tx) error) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}
