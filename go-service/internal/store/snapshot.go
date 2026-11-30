package store

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"time"
)

var ErrSnapshotConflict = errors.New("memory snapshot changed; reload before writing")
var ErrAmbiguousItemID = errors.New("memory item ID matches multiple physical rows")

const ambiguousIDsQuery = `SELECT id FROM (
	SELECT id FROM memories UNION ALL SELECT id FROM events UNION ALL SELECT id FROM assets
) GROUP BY id HAVING COUNT(*) > 1`
const uniqueRelationshipEndpoints = "source_id NOT IN (" + ambiguousIDsQuery + ") AND target_id NOT IN (" + ambiguousIDsQuery + ")"

func quarantinedIDs(db execer) (map[string]bool, error) {
	rows, err := db.Query(ambiguousIDsQuery)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make(map[string]bool)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids[id] = true
	}
	return ids, rows.Err()
}

// Triggers also see writes from older Go versions and Node SQLite.
func migrateSnapshotRevision(db execer) error {
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS snapshot_revision (
		id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
		INSERT OR IGNORE INTO snapshot_revision VALUES (1, 0)`); err != nil {
		return err
	}
	for _, table := range []string{"memories", "events", "assets", "config", "changelog"} {
		for _, operation := range []string{"INSERT", "UPDATE", "DELETE"} {
			statement := fmt.Sprintf(`CREATE TRIGGER IF NOT EXISTS snapshot_%s_%s
				AFTER %s ON %s BEGIN
				UPDATE snapshot_revision SET revision = revision + 1 WHERE id = 1;
				END`, table, operation, operation, table)
			if _, err := db.Exec(statement); err != nil {
				return err
			}
		}
	}
	return nil
}

type SnapshotChanges struct {
	Revision     int64                      `json:"revision"`
	Upserts      []Item                     `json:"upserts"`
	Deletes      []string                   `json:"deletes"`
	Config       map[string]json.RawMessage `json:"config"`
	Audit        []AuditEntry               `json:"audit"`
	ReplaceAudit bool                       `json:"replaceAudit"`
}

// ApplySnapshot commits ordinary records and the metadata behind their receipts atomically.
func (s *Store) ApplySnapshot(changes SnapshotChanges) (int64, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`UPDATE snapshot_revision SET revision = revision + 1 WHERE id = 1 AND revision = ?`, changes.Revision)
	if err != nil {
		return 0, false, err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return 0, false, err
	}
	if count != 1 {
		return 0, false, ErrSnapshotConflict
	}
	quarantine, err := quarantinedIDs(tx)
	if err != nil {
		return 0, false, err
	}
	seen := make(map[string]bool)
	for _, item := range changes.Upserts {
		if quarantine[item.ID] || seen[item.ID] {
			return 0, false, ErrAmbiguousItemID
		}
		seen[item.ID] = true
		if err := checkGovernedSnapshotItem(tx, item.ID, &item); err != nil {
			return 0, false, err
		}
		if err := writeItemRows(tx, item, false); err != nil {
			return 0, false, err
		}
	}
	for _, id := range changes.Deletes {
		if quarantine[id] {
			return 0, false, ErrAmbiguousItemID
		}
		if err := checkGovernedSnapshotItem(tx, id, nil); err != nil {
			return 0, false, err
		}
	}
	if err := deleteItemRows(tx, changes.Deletes); err != nil {
		return 0, false, err
	}
	for key, value := range changes.Config {
		if err := setConfig(tx, key, value); err != nil {
			return 0, false, err
		}
	}
	if changes.ReplaceAudit {
		if _, err := tx.Exec(`DELETE FROM changelog WHERE target_id NOT IN (` + ambiguousIDsQuery + `)`); err != nil {
			return 0, false, err
		}
	}
	if err := writeAudit(tx, changes.Audit, quarantine); err != nil {
		return 0, false, err
	}
	pending, _, err := readConfig(tx, "itemIndexPending")
	if err != nil {
		return 0, false, err
	}
	indexPending := string(pending) == "true"
	if len(changes.Upserts) > 0 || len(changes.Deletes) > 0 {
		if _, err := tx.Exec("SAVEPOINT derived_indexes"); err != nil {
			return 0, false, err
		}
		if err := s.applySnapshotIndexes(tx, changes); err != nil {
			if _, rollbackErr := tx.Exec("ROLLBACK TO derived_indexes"); rollbackErr != nil {
				return 0, false, rollbackErr
			}
			if err := setConfig(tx, "itemIndexPending", json.RawMessage("true")); err != nil {
				return 0, false, err
			}
			s.logf("派生索引待重建：%v", err)
			indexPending = true
		}
		if _, err := tx.Exec("RELEASE derived_indexes"); err != nil {
			return 0, false, err
		}
	}
	var revision int64
	if err := tx.QueryRow(`SELECT revision FROM snapshot_revision WHERE id = 1`).Scan(&revision); err != nil {
		return 0, false, err
	}
	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	if len(changes.Upserts) > 0 || len(changes.Deletes) > 0 {
		if err := s.syncRelatedEdgesLocked(); err != nil {
			s.logf("记忆已提交，派生建边失败：%v", err)
			indexPending = true
		}
	}
	return revision, indexPending, nil
}

func (s *Store) applySnapshotIndexes(tx *sql.Tx, changes SnapshotChanges) error {
	for _, item := range changes.Upserts {
		if err := s.updateItemIndexes(tx, item); err != nil {
			return err
		}
	}
	return deleteItemIndexes(tx, changes.Deletes)
}

func checkGovernedSnapshotItem(tx *sql.Tx, id string, replacement *Item) error {
	var governed bool
	if err := tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM orchestra_memory_receipts WHERE applied_item_id = ?)`, id).Scan(&governed); err != nil {
		return err
	}
	if !governed {
		return nil
	}
	if replacement != nil && replacement.Type == "memory" {
		prior, err := loadMemoryRows(tx, " WHERE id = ?", id)
		if err != nil {
			return err
		}
		if len(prior) == 1 && reflect.DeepEqual(prior[0].Source.Orchestra, replacement.Source.Orchestra) {
			return nil
		}
	}
	return fmt.Errorf("governed memory provenance must be preserved: %s", id)
}

func setConfig(db execer, key string, value json.RawMessage) error {
	_, err := db.Exec(`INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		key, string(value), time.Now().UTC().Format(time.RFC3339Nano))
	return err
}

func writeAudit(tx *sql.Tx, entries []AuditEntry, quarantine map[string]bool) error {
	for _, entry := range entries {
		layer, targetID, details := auditChangeColumns(entry)
		if quarantine[targetID] {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO changelog
			(id, timestamp, operation, layer, target_id, change_details, reason, triggered_by, session_id)
			VALUES (lower(hex(randomblob(16))), ?, ?, ?, ?, ?, ?, ?, NULL)`,
			entry.At, entry.Action, layer, targetID, details, entry.Detail, entry.Actor); err != nil {
			return err
		}
	}
	return nil
}

type noteData struct {
	Content    string  `json:"content"`
	Importance float64 `json:"importance"`
	Status     string  `json:"status"`
	UpdatedAt  string  `json:"updatedAt"`
	Version    int     `json:"version"`
	Pinned     bool    `json:"pinned"`
	Details    *Item   `json:"itemDetails"`
}

func notePayload(item Item, score float64) string {
	details := item
	details.Title, details.Content = "", ""
	details.Tags = nil
	payload, _ := json.Marshal(noteData{
		Content: item.Content, Importance: score, Status: item.Status,
		UpdatedAt: item.UpdatedAt, Version: item.Version, Pinned: item.Pinned, Details: &details,
	})
	return string(payload)
}

func legacyDailyContent(content, summary string) string {
	if content == "" {
		return summary
	}
	var payload noteData
	if json.Unmarshal([]byte(content), &payload) == nil &&
		(payload.Details != nil || payload.Content == summary) {
		return payload.Content
	}
	return content
}

func applyNoteDetails(raw string, item *Item) {
	var payload noteData
	if json.Unmarshal([]byte(raw), &payload) != nil || payload.Details == nil {
		return
	}
	details := *payload.Details
	details.ID, details.Type, details.Notebook = item.ID, item.Type, item.Notebook
	details.Title, details.Content, details.Tags = item.Title, item.Content, item.Tags
	details.CreatedAt, details.Importance = item.CreatedAt, item.Importance
	if details.Layer == "" {
		details.Layer = item.Layer
	}
	*item = details
}

func loadLegacyReview(tx *sql.Tx, items []Item, meta json.RawMessage) json.RawMessage {
	var hasProjection bool
	if err := tx.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'legacy_memory_review'
	)`).Scan(&hasProjection); err != nil || !hasProjection {
		return meta
	}
	var raw string
	if err := tx.QueryRow("SELECT payload FROM legacy_memory_review WHERE id = 1").Scan(&raw); err != nil {
		return meta
	}
	var projection struct {
		Version int               `json:"version"`
		Entries []json.RawMessage `json:"entries"`
	}
	if json.Unmarshal([]byte(raw), &projection) != nil || projection.Entries == nil {
		return meta
	}
	live := make(map[string]string)
	for _, item := range items {
		if len(item.Record) > 0 && string(item.Record) != "null" || item.Pinned ||
			item.Layer == "L0" || item.Layer == "L1" || item.Layer == "L3" || item.Source.Orchestra != nil {
			continue
		}
		live[item.ID] = fmt.Sprintf("%x", sha256.Sum256([]byte(item.Title+"\x00"+item.Content)))
	}
	kept := make([]json.RawMessage, 0, len(projection.Entries))
	for _, entry := range projection.Entries {
		var key struct {
			ID     string `json:"itemId"`
			Digest string `json:"itemDigest"`
		}
		if json.Unmarshal(entry, &key) == nil && key.Digest != "" && live[key.ID] == key.Digest {
			kept = append(kept, entry)
		}
	}
	projection.Entries = kept
	var values map[string]json.RawMessage
	if json.Unmarshal(meta, &values) != nil || values == nil {
		return meta
	}
	values["legacyOptimization"], _ = json.Marshal(projection)
	encoded, err := json.Marshal(values)
	if err != nil {
		return meta
	}
	return encoded
}
