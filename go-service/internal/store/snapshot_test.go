package store_test

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"dsh-memory-service/internal/search"
	"dsh-memory-service/internal/store"
)

func TestSnapshotRoundTripAndScopeBeforeLimit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "memory.sqlite3")
	db, err := store.Open(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { db.Close() }()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	ws, sid, quote, rationale, asset, daily := "/project/a", "session-a", "literal", "explanation", "asset", "daily"
	project, event, pitfall, actor := "project", "event", "pitfall", "author"
	from := store.Source{Kind: "agent", Workspace: &ws, SessionID: &sid, Quote: &quote, Rationale: &rationale, ProjectID: &project, Actor: &actor}
	assetRecord := json.RawMessage(`{"schemaVersion":2,"kind":"asset","revision":2,"parentItemId":"a-project"}`)
	eventRecord := json.RawMessage(`{"schemaVersion":2,"kind":"event","revision":3,"authority":"observation","payload":{"event":"inspection","observation":"one reading","opinion":"compare readings","opinionBy":"Operator"}}`)
	migration := json.RawMessage(`{"version":1,"category":"project","projectId":"project","profile":"default","needsReview":false}`)
	rows := []store.Item{
		{ID: "a-asset", Type: "note", Notebook: &asset, Layer: "L4", Title: "needle", Content: "longer description", Source: from, Refs: []string{"a-daily"}, Record: assetRecord, Version: 2, Status: "archived", CreatedAt: now, UpdatedAt: now, Importance: 8},
		{ID: "a-daily", Type: "note", Notebook: &daily, Layer: "L5", Title: "journal", Content: "separate scope", Source: from, Refs: []string{"a-asset"}, Version: 3, Status: "active", CreatedAt: now, UpdatedAt: now, Importance: 5},
		{ID: "a-local", Type: "memory", Notebook: &project, Layer: "L5", Title: "local", Content: "follow-up", Source: from, Migration: migration, Status: "active", CreatedAt: now, UpdatedAt: now, Importance: 5},
		{ID: "a-event", Type: "note", Notebook: &event, Layer: "L4", Title: "inspection", Content: "inspection details", Source: from, Record: eventRecord, Version: 3, Status: "active", CreatedAt: now, UpdatedAt: now, Importance: 5},
		{ID: "a-pitfall", Type: "note", Notebook: &pitfall, Layer: "L4", Title: "expired cache", Content: "clear the cache", Source: from, Version: 2, Status: "active", CreatedAt: now, UpdatedAt: now, Importance: 5},
	}
	other, otherWS := rows[2], "/project/b"
	other.ID, other.Title, other.Content, other.Source.Workspace = "b-high", "needle needle needle", "needle", &otherWS
	rows = append(rows, other)
	_, revision, err := db.LoadSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	meta := json.RawMessage(`{"records":{"mutations":{"once":"a-asset"}}}`)
	_, _, err = db.ApplySnapshot(store.SnapshotChanges{Revision: revision, Upserts: rows, Config: map[string]json.RawMessage{"meta": meta}})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ApplySnapshot(store.SnapshotChanges{Revision: revision, Deletes: []string{"a-daily"}}); !errors.Is(err, store.ErrSnapshotConflict) {
		t.Fatalf("stale snapshot: %v", err)
	}
	if _, err := db.UpsertLink("a-asset", "b-high", 1); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpsertLink("b-high", "a-local", 1); err != nil {
		t.Fatal(err)
	}
	backup, err := db.Backup("snapshot")
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = store.Open(backup.Path, nil)
	if err != nil {
		t.Fatal(err)
	}
	state, err := db.Load()
	if err != nil || string(state.Meta) != string(meta) {
		t.Fatalf("snapshot meta: %v", err)
	}
	for _, item := range state.Items {
		if item.ID == "b-high" {
			continue
		}
		var expected store.Item
		for _, input := range rows {
			if input.ID == item.ID {
				expected = input
			}
		}
		if !reflect.DeepEqual(item.Notebook, expected.Notebook) || !reflect.DeepEqual(item.Source, from) || !reflect.DeepEqual(item.Refs, expected.Refs) ||
			item.Status != expected.Status || item.Version != expected.Version || string(item.Record) != string(expected.Record) && len(expected.Record) > 0 ||
			string(item.Migration) != string(expected.Migration) && len(expected.Migration) > 0 {
			t.Fatalf("catalog fields did not roundtrip for %s", item.ID)
		}
	}
	hits, err := search.New(db.DB()).Search(search.Options{
		Query: "needle", CandidateCap: 1, Limit: 5, Semantic: true, Graph: true,
		AllowedIDs: []string{"a-asset", "a-daily", "a-local"},
	})
	if err != nil || len(hits) != 1 || hits[0].ID != "a-asset" {
		t.Fatalf("scope before top K: %+v %v", hits, err)
	}
}

func TestGovernedRoundTripBackupAndSnapshotConflict(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "memory.sqlite3"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, revision, err := db.LoadSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	scope := store.GovernedScope{BatchID: "batch", NodeRunID: "attempt-1", RunID: "run"}
	ctx := store.GovernedWriteContext{GovernedScope: scope, SourceRunID: "source-run", DecisionID: "decision", DefaultImportance: 5, DefaultTTLDays: 30}
	request := []store.GovernedItem{{Action: "create", ClientKey: "first", ContentHash: strings.Repeat("a", 64), Layer: "L2", Title: "approved", Content: "approved body"}}
	entries, err := db.WriteGoverned(ctx, request)
	if err != nil || len(entries) != 1 {
		t.Fatalf("governed write: %v", err)
	}
	_, _, err = db.ApplySnapshot(store.SnapshotChanges{Revision: revision, Deletes: []string{entries[0].ItemID}})
	if !errors.Is(err, store.ErrSnapshotConflict) {
		t.Fatalf("stale ordinary snapshot modified governed row: %v", err)
	}
	if _, observed, err := db.FenceGovernedWrite(scope); err != nil || !reflect.DeepEqual(observed, entries) {
		t.Fatalf("fence: %v", err)
	}
	copy, err := db.Backup("governed")
	if err != nil {
		t.Fatal(err)
	}
	backup, err := store.Open(copy.Path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	if _, observed, err := backup.FenceGovernedWrite(scope); err != nil || !reflect.DeepEqual(observed, entries) {
		t.Fatalf("backup receipt: %v", err)
	}
	if _, err := backup.WriteGoverned(ctx, request); err == nil {
		t.Fatal("backup lost the attempt fence")
	}
	state, err := backup.Load()
	if err != nil || len(state.Items) != 1 || state.Items[0].Source.Orchestra == nil {
		t.Fatalf("backup provenance: %v", err)
	}
}
