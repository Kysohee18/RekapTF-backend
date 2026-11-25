package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"sync"

	"github.com/jackc/pgx/v5/pgconn"
)

var (
	errNotFound = errors.New("not found")
	errConflict = errors.New("conflict")
)

type account struct {
	ID, Business, Email, PasswordHash string
}

type storage interface {
	health(context.Context) error
	register(context.Context, account, string) error
	accountByEmail(context.Context, string) (account, error)
	businessByID(context.Context, string) (string, error)
	setRefresh(context.Context, string, string) error
	rotateRefresh(context.Context, string, string, string) (string, error)
	revokeRefresh(context.Context, string, string) error
	listNames(context.Context, namedKind, string, string) ([]namedRecord, error)
	getName(context.Context, namedKind, string, string) (namedRecord, error)
	saveName(context.Context, namedKind, string, namedRecord, bool) error
	deleteName(context.Context, namedKind, string, string) error
}

func newID() string {
	var value [16]byte
	_, _ = rand.Read(value[:])
	return hex.EncodeToString(value[:])
}

func migrate(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, statement := range []string{
		"SELECT pg_advisory_xact_lock(904235510)",
		"CREATE TABLE IF NOT EXISTS accounts (" +
			"id text PRIMARY KEY, business text NOT NULL, email text UNIQUE NOT NULL, " +
			"password text NOT NULL, refresh_hash text)",
		"CREATE TABLE IF NOT EXISTS categories (" + namedRecordColumns + ")",
		"CREATE TABLE IF NOT EXISTS payers (" + namedRecordColumns + ")",
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	if err := migrateGoogleIdentities(ctx, tx); err != nil {
		return err
	}
	if err := migrateCanonicalGoogleIssuer(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

type postgresStore struct{ db *sql.DB }

func (s postgresStore) health(ctx context.Context) error { return s.db.PingContext(ctx) }

func (s postgresStore) register(ctx context.Context, a account, refresh string) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO accounts(id,business,email,password,refresh_hash) VALUES($1,$2,$3,$4,$5)",
		a.ID, a.Business, a.Email, a.PasswordHash, refresh)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return errConflict
	}
	return err
}

func (s postgresStore) accountByEmail(ctx context.Context, email string) (account, error) {
	a := account{Email: email}
	err := s.db.QueryRowContext(ctx, "SELECT id,business,password FROM accounts WHERE email=$1", email).
		Scan(&a.ID, &a.Business, &a.PasswordHash)
	return a, normalError(err)
}

func (s postgresStore) businessByID(ctx context.Context, id string) (string, error) {
	var business string
	err := s.db.QueryRowContext(ctx, "SELECT business FROM accounts WHERE id=$1", id).Scan(&business)
	return business, normalError(err)
}

func (s postgresStore) setRefresh(ctx context.Context, id, refresh string) error {
	result, err := s.db.ExecContext(ctx, "UPDATE accounts SET refresh_hash=$2 WHERE id=$1", id, refresh)
	return checkAffected(result, err)
}

func (s postgresStore) rotateRefresh(ctx context.Context, id, previous, next string) (string, error) {
	var business string
	err := s.db.QueryRowContext(ctx, "UPDATE accounts SET refresh_hash=$3 WHERE id=$1 AND refresh_hash=$2 RETURNING business",
		id, previous, next).Scan(&business)
	return business, normalError(err)
}

func (s postgresStore) revokeRefresh(ctx context.Context, id, refresh string) error {
	_, err := s.db.ExecContext(ctx, "UPDATE accounts SET refresh_hash=NULL WHERE id=$1 AND refresh_hash=$2", id, refresh)
	return err
}

func normalError(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	}
	return err
}

func checkAffected(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return errNotFound
	}
	return err
}

type memoryAccount struct {
	account
	refresh string
	names   map[namedKind][]namedRecord
}

type memoryStore struct {
	mu       sync.Mutex
	accounts map[string]*memoryAccount
	emailIDs map[string]string
}

func newMemoryStore() *memoryStore {
	return &memoryStore{accounts: make(map[string]*memoryAccount), emailIDs: make(map[string]string)}
}

func (*memoryStore) health(context.Context) error { return nil }

func (s *memoryStore) register(_ context.Context, a account, refresh string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.emailIDs[a.Email]; exists {
		return errConflict
	}
	s.accounts[a.ID] = &memoryAccount{account: a, refresh: refresh, names: make(map[namedKind][]namedRecord)}
	s.emailIDs[a.Email] = a.ID
	return nil
}

func (s *memoryStore) accountByEmail(_ context.Context, email string) (account, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if a := s.accounts[s.emailIDs[email]]; a != nil {
		return a.account, nil
	}
	return account{}, errNotFound
}

func (s *memoryStore) businessByID(_ context.Context, id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if a := s.accounts[id]; a != nil {
		return a.Business, nil
	}
	return "", errNotFound
}

func (s *memoryStore) setRefresh(_ context.Context, id, refresh string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := s.accounts[id]
	if a == nil {
		return errNotFound
	}
	a.refresh = refresh
	return nil
}

func (s *memoryStore) rotateRefresh(_ context.Context, id, previous, next string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := s.accounts[id]
	if a == nil || a.refresh != previous {
		return "", errNotFound
	}
	a.refresh = next
	return a.Business, nil
}

func (s *memoryStore) revokeRefresh(_ context.Context, id, refresh string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if a := s.accounts[id]; a != nil && a.refresh == refresh {
		a.refresh = ""
	}
	return nil
}
