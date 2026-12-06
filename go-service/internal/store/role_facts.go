package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

type RoleFactsQuery struct {
	ScopeID string   `json:"scopeId"`
	IDs     []string `json:"ids"`
	After   string   `json:"after"`
}
type RoleFactsPage struct {
	OK       bool            `json:"ok"`
	Settings json.RawMessage `json:"settings"`
	Items    []Item          `json:"items"`
	Meta     map[string]any  `json:"meta"`
	Next     string          `json:"next,omitempty"`
}

func migrateRoleFacts(db execer) error {
	_, err := db.Exec(`CREATE INDEX IF NOT EXISTS orchestra_scope_memories ON memories(CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.record.scopeId') END, id);
CREATE INDEX IF NOT EXISTS orchestra_scope_events ON events(CASE WHEN json_valid(content) THEN json_extract(content, '$.itemDetails.record.scopeId') END, id);
CREATE INDEX IF NOT EXISTS orchestra_scope_assets ON assets(CASE WHEN json_valid(data) THEN json_extract(data, '$.itemDetails.record.scopeId') END, id)`)
	return err
}

// ReadRoleFacts uses a detached transaction and never changes the writer's revision.
func (s *Store) ReadRoleFacts(query RoleFactsQuery) (*RoleFactsPage, error) {
	if query.ScopeID == "" || len(query.ScopeID) > 16384 || len(query.IDs) > 64 || len(query.After) > 1024 {
		return nil, errors.New("invalid role fact page")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	settings, ok, err := readConfig(tx, "settings")
	if err != nil {
		return nil, err
	}
	if !ok {
		settings = json.RawMessage("{}")
	}
	evidence := map[string]json.RawMessage{}
	page := &RoleFactsPage{OK: true, Settings: settings, Items: []Item{}, Meta: map[string]any{"records": map[string]any{"evidence": evidence}}}
	ids := query.IDs
	if ids == nil {
		rows, err := tx.Query(`SELECT id FROM memories WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.record.scopeId') END = ? AND id > ? UNION SELECT id FROM events WHERE CASE WHEN json_valid(content) THEN json_extract(content, '$.itemDetails.record.scopeId') END = ? AND id > ? UNION SELECT id FROM assets WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.itemDetails.record.scopeId') END = ? AND id > ? ORDER BY id LIMIT 64`, query.ScopeID, query.After, query.ScopeID, query.After, query.ScopeID, query.After)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			ids = append(ids, id)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
		if len(ids) == 64 {
			page.Next = ids[len(ids)-1]
		}
	}
	if len(ids) == 0 {
		return page, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	where := " WHERE id IN (" + strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",") + ")"
	for _, load := range []func(execer, string, ...any) ([]Item, error){loadMemoryRows, loadEvents, loadAssets} {
		items, err := load(tx, where, args...)
		if err != nil {
			return nil, err
		}
		page.Items = append(page.Items, items...)
	}
	for _, item := range page.Items {
		var record struct {
			Evidence []string `json:"evidenceRefs"`
		}
		if json.Unmarshal(item.Record, &record) != nil {
			continue
		}
		for _, ref := range record.Evidence {
			if _, ok := evidence[ref]; ok {
				continue
			}
			key, _ := json.Marshal(ref)
			var value sql.NullString
			err := tx.QueryRow("SELECT json_extract(value, ?) FROM config WHERE key='meta'", "$.records.evidence."+string(key)).Scan(&value)
			if err != nil && err != sql.ErrNoRows {
				return nil, err
			}
			if value.Valid {
				evidence[ref] = json.RawMessage(value.String)
			}
		}
	}
	return page, nil
}
