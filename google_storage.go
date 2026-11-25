package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"

	"github.com/jackc/pgx/v5/pgconn"
)

// googleAccountStore menyimpan penautan identitas Google ke akun RekapTF.
// Penautan memakai pasangan issuer dan subject, bukan email.
type googleAccountStore interface {
	googleIdentity(ctx context.Context, issuer, subject string) (account, error)
	linkGoogleIdentity(ctx context.Context, accountID, issuer, subject, email string) error
	// registerGoogleAccount menyimpan akun baru dan identitas Google sebagai satu kesatuan.
	registerGoogleAccount(ctx context.Context, entry account, refresh, issuer, subject string) error
}

func googleConflict(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return errConflict
	}
	return err
}

// registerGoogleAccount memakai satu transaksi agar akun tanpa identitas tidak tersimpan.
func (s postgresStore) registerGoogleAccount(ctx context.Context, entry account, refresh, issuer, subject string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO accounts(id,business,email,password,refresh_hash)
		VALUES($1,$2,$3,$4,$5)`, entry.ID, entry.Business, entry.Email, entry.PasswordHash, refresh); err != nil {
		return googleConflict(err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO google_identities(issuer,subject,account_id,email)
		VALUES($1,$2,$3,$4)`, issuer, subject, entry.ID, entry.Email); err != nil {
		return googleConflict(err)
	}
	return tx.Commit()
}

func (s postgresStore) googleIdentity(ctx context.Context, issuer, subject string) (account, error) {
	entry := account{}
	err := s.db.QueryRowContext(ctx, `SELECT a.id, a.business, a.email, a.password
		FROM google_identities g JOIN accounts a ON a.id = g.account_id
		WHERE g.issuer = $1 AND g.subject = $2`, issuer, subject).
		Scan(&entry.ID, &entry.Business, &entry.Email, &entry.PasswordHash)
	return entry, normalError(err)
}

func (s postgresStore) linkGoogleIdentity(ctx context.Context, accountID, issuer, subject, email string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO google_identities(issuer,subject,account_id,email)
		VALUES($1,$2,$3,$4)`, issuer, subject, accountID, email)
	return googleConflict(err)
}

type memoryGoogleIdentity struct {
	accountID string
	email     string
}

// memoryGoogleIdentities menyimpan penautan pada mode demo tanpa mengubah struct store.
var memoryGoogleIdentities = struct {
	mu    sync.Mutex
	links map[*memoryStore]map[string]memoryGoogleIdentity
}{links: make(map[*memoryStore]map[string]memoryGoogleIdentity)}

func memoryGoogleKey(issuer, subject string) string { return issuer + "\x00" + subject }

func (s *memoryStore) googleIdentity(_ context.Context, issuer, subject string) (account, error) {
	memoryGoogleIdentities.mu.Lock()
	links := memoryGoogleIdentities.links[s]
	key := memoryGoogleKey(issuer, subject)
	link, ok := links[key]
	if !ok && issuer == canonicalGoogleIssuer {
		legacy := memoryGoogleKey(legacyGoogleIssuer, subject)
		if link, ok = links[legacy]; ok {
			// Baris lama dipindahkan ke nilai baku saat dibaca.
			delete(links, legacy)
			links[key] = link
		}
	}
	memoryGoogleIdentities.mu.Unlock()
	if !ok {
		return account{}, errNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := s.accounts[link.accountID]
	if entry == nil {
		return account{}, errNotFound
	}
	return entry.account, nil
}

func (s *memoryStore) linkGoogleIdentity(_ context.Context, accountID, issuer, subject, email string) error {
	memoryGoogleIdentities.mu.Lock()
	defer memoryGoogleIdentities.mu.Unlock()
	links := memoryGoogleIdentities.links[s]
	if links == nil {
		links = make(map[string]memoryGoogleIdentity)
		memoryGoogleIdentities.links[s] = links
	}
	key := memoryGoogleKey(issuer, subject)
	if _, exists := links[key]; exists {
		return errConflict
	}
	for _, existing := range links {
		if existing.accountID == accountID {
			return errConflict
		}
	}
	links[key] = memoryGoogleIdentity{accountID: accountID, email: email}
	return nil
}

// googleTableDDL dijalankan setelah tabel accounts tersedia.
var googleTableDDL = []string{
	`CREATE TABLE IF NOT EXISTS google_identities (
			issuer text NOT NULL,
			subject text NOT NULL,
			account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
			email text NOT NULL,
			created timestamptz NOT NULL DEFAULT now(),
			PRIMARY KEY (issuer, subject),
			UNIQUE (account_id)
		)`,
}

// migrateGoogleIdentities menjaga akun lama tetap terpakai tanpa penautan paksa.
func migrateGoogleIdentities(ctx context.Context, tx *sql.Tx) error {
	for _, statement := range googleTableDDL {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}

// registerGoogleAccount pada mode demo menahan satu kunci agar akun dan identitas
// tersimpan bersamaan atau tidak sama sekali.
func (s *memoryStore) registerGoogleAccount(_ context.Context, entry account, refresh, issuer, subject string) error {
	memoryGoogleIdentities.mu.Lock()
	defer memoryGoogleIdentities.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.emailIDs[entry.Email]; exists {
		return errConflict
	}
	links := memoryGoogleIdentities.links[s]
	if links == nil {
		links = make(map[string]memoryGoogleIdentity)
		memoryGoogleIdentities.links[s] = links
	}
	key := memoryGoogleKey(issuer, subject)
	if _, exists := links[key]; exists {
		return errConflict
	}
	for _, existing := range links {
		if existing.accountID == entry.ID {
			return errConflict
		}
	}
	s.accounts[entry.ID] = &memoryAccount{entry, refresh, memoryRecords{items: make(map[string]storedRecord)}}
	s.emailIDs[entry.Email] = entry.ID
	links[key] = memoryGoogleIdentity{accountID: entry.ID, email: entry.Email}
	return nil
}

// migrateCanonicalGoogleIssuer menyatukan bentuk issuer lama ke nilai baku.
// Migrasi berhenti bila satu subjek sudah tercatat pada dua bentuk issuer.
func migrateCanonicalGoogleIssuer(ctx context.Context, tx *sql.Tx) error {
	var duplicates int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM google_identities legacy
		JOIN google_identities current ON current.subject = legacy.subject AND current.issuer = $1
		WHERE legacy.issuer = $2`, canonicalGoogleIssuer, legacyGoogleIssuer).Scan(&duplicates); err != nil {
		return err
	}
	if duplicates > 0 {
		return fmt.Errorf("migrasi issuer Google dihentikan: %d subjek memiliki dua bentuk issuer", duplicates)
	}
	_, err := tx.ExecContext(ctx, `UPDATE google_identities SET issuer = $1 WHERE issuer = $2`,
		canonicalGoogleIssuer, legacyGoogleIssuer)
	return err
}
