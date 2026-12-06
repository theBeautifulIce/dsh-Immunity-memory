package store_test

import (
	"dsh-memory-service/internal/store"
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"
)

func TestRoleFactsProjectPagesAndExactRecheck(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "facts.sqlite3"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, rev, err := db.LoadSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	var items []store.Item
	for i := 0; i < 68; i++ {
		scope := "project-a"
		if i == 67 {
			scope = "project-b"
		}
		rec, _ := json.Marshal(map[string]any{"scopeId": scope, "evidenceRefs": []string{"doc.1"}})
		items = append(items, store.Item{ID: fmt.Sprintf("id-%02d", i), Type: "memory", Layer: "L4", Status: "active", Title: "fact", Record: rec, CreatedAt: "2026-12-01", UpdatedAt: "2026-12-01"})
	}
	_, _, err = db.ApplySnapshot(store.SnapshotChanges{Revision: rev, Upserts: items, Config: map[string]json.RawMessage{"meta": json.RawMessage(`{"records":{"evidence":{"doc.1":{"verified":true},"private":{"secret":true}}}}`)}})
	if err != nil {
		t.Fatal(err)
	}
	first, err := db.ReadRoleFacts(store.RoleFactsQuery{ScopeID: "project-a"})
	if err != nil || !first.OK || len(first.Items) != 64 || first.Next == "" {
		t.Fatalf("first page: %v %v", first, err)
	}
	second, err := db.ReadRoleFacts(store.RoleFactsQuery{ScopeID: "project-a", After: first.Next})
	if err != nil || len(second.Items) != 3 || second.Next != "" {
		t.Fatalf("second page: %v %v", second, err)
	}
	exact, err := db.ReadRoleFacts(store.RoleFactsQuery{ScopeID: "project-a", IDs: []string{"id-02"}})
	if err != nil || len(exact.Items) != 1 || exact.Items[0].ID != "id-02" {
		t.Fatal(exact, err)
	}
	meta, _ := json.Marshal(exact.Meta)
	if string(meta) != `{"records":{"evidence":{"doc.1":{"verified":true}}}}` {
		t.Fatal(string(meta))
	}
}
