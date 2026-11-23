package main

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
)

const namedRecordColumns = "account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, " +
	"id text NOT NULL, data jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account, id)"

const namedRecordSelect = "SELECT id, data->>'name', COALESCE(data->>'note', '') FROM "

// Only registerNames' fixed category and payer constants supply the table names.
// Workspace, record ID, search and payload stay in query parameters.
func (s postgresStore) listNames(ctx context.Context, kind namedKind, workspace, query string) ([]namedRecord, error) {
	rows, err := s.db.QueryContext(ctx, namedRecordSelect+string(kind)+" WHERE account=$1 "+
		"AND ($2='' OR strpos(lower(data->>'name'), lower($2))>0 OR strpos(lower(data->>'note'), lower($2))>0) "+
		"ORDER BY created DESC, id", workspace, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []namedRecord{}
	for rows.Next() {
		var item namedRecord
		if err := rows.Scan(&item.ID, &item.Name, &item.Note); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s postgresStore) getName(ctx context.Context, kind namedKind, workspace, id string) (namedRecord, error) {
	var item namedRecord
	err := s.db.QueryRowContext(ctx, namedRecordSelect+string(kind)+" WHERE account=$1 AND id=$2", workspace, id).
		Scan(&item.ID, &item.Name, &item.Note)
	return item, normalError(err)
}

func (s postgresStore) saveName(ctx context.Context, kind namedKind, workspace string, item namedRecord, creating bool) error {
	data, err := json.Marshal(item)
	if err != nil {
		return err
	}
	if creating {
		_, err := s.db.ExecContext(ctx, "INSERT INTO "+string(kind)+"(account,id,data) VALUES($1,$2,$3::jsonb)",
			workspace, item.ID, string(data))
		return err
	}
	result, err := s.db.ExecContext(ctx, "UPDATE "+string(kind)+" SET data=$3::jsonb WHERE account=$1 AND id=$2",
		workspace, item.ID, string(data))
	return checkAffected(result, err)
}

func (s postgresStore) deleteName(ctx context.Context, kind namedKind, workspace, id string) error {
	result, err := s.db.ExecContext(ctx, "DELETE FROM "+string(kind)+" WHERE account=$1 AND id=$2", workspace, id)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23503" {
		return errConflict
	}
	return checkAffected(result, err)
}

func (s *memoryStore) listNames(_ context.Context, kind namedKind, workspace, query string) ([]namedRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	owner := s.accounts[workspace]
	if owner == nil {
		return nil, errNotFound
	}
	matching := []namedRecord{}
	query = strings.ToLower(query)
	for _, item := range slices.Backward(owner.names[kind]) {
		if strings.Contains(strings.ToLower(item.Name), query) || strings.Contains(strings.ToLower(item.Note), query) {
			matching = append(matching, item)
		}
	}
	return matching, nil
}

func (s *memoryStore) getName(_ context.Context, kind namedKind, workspace, id string) (namedRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if owner := s.accounts[workspace]; owner != nil {
		items := owner.names[kind]
		if index := nameIndex(items, id); index >= 0 {
			return items[index], nil
		}
	}
	return namedRecord{}, errNotFound
}

func (s *memoryStore) saveName(_ context.Context, kind namedKind, workspace string, item namedRecord, creating bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	owner := s.accounts[workspace]
	if owner == nil {
		return errNotFound
	}
	items := owner.names[kind]
	if creating {
		owner.names[kind] = append(items, item)
		return nil
	}
	index := nameIndex(items, item.ID)
	if index < 0 {
		return errNotFound
	}
	items[index] = item
	return nil
}

func (s *memoryStore) deleteName(_ context.Context, kind namedKind, workspace, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	owner := s.accounts[workspace]
	if owner == nil {
		return errNotFound
	}
	items := owner.names[kind]
	index := nameIndex(items, id)
	if index < 0 {
		return errNotFound
	}
	owner.names[kind] = slices.Delete(items, index, index+1)
	return nil
}

func nameIndex(items []namedRecord, id string) int {
	return slices.IndexFunc(items, func(item namedRecord) bool { return item.ID == id })
}
