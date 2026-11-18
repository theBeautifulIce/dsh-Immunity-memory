package store

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"time"
)

func migrateGoverned(db execer) error {
	_, err := db.Exec(`
		CREATE TABLE orchestra_memory_batches (batch_id TEXT PRIMARY KEY, run_id TEXT NOT NULL);
		CREATE TABLE orchestra_memory_attempts (
			node_run_id TEXT PRIMARY KEY,
			batch_id TEXT NOT NULL REFERENCES orchestra_memory_batches(batch_id),
			stopped_at TEXT
		);
		CREATE TABLE orchestra_memory_receipts (
			batch_id TEXT NOT NULL REFERENCES orchestra_memory_batches(batch_id),
			client_key TEXT NOT NULL, content_hash TEXT NOT NULL, applied_item_id TEXT NOT NULL,
			PRIMARY KEY (batch_id, client_key)
		);`)
	return err
}

var governedID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var governedHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

type GovernedScope struct {
	BatchID   string `json:"batch_id"`
	RunID     string `json:"run_id"`
	NodeRunID string `json:"node_run_id"`
}

type GovernedWriteContext struct {
	GovernedScope
	SourceRunID       string `json:"source_run_id"`
	DecisionID        string `json:"decision_id"`
	DefaultTTLDays    int    `json:"default_ttl_days"`
	DefaultImportance int    `json:"default_importance"`
}

type OrchestraSource struct {
	SourceRunID string `json:"source_run_id"`
	MemoryRunID string `json:"memory_run_id"`
	BatchID     string `json:"batch_id"`
	DecisionID  string `json:"decision_id"`
	ClientKey   string `json:"client_key"`
}

type GovernedItem struct {
	ClientKey   string   `json:"client_key"`
	ContentHash string   `json:"content_hash"`
	Action      string   `json:"action"`
	TargetID    *string  `json:"target_id"`
	Layer       string   `json:"layer"`
	Title       string   `json:"title"`
	Content     string   `json:"content"`
	Tags        []string `json:"tags"`
	Questions   []string `json:"questions"`
	Key         *string  `json:"key"`
	Importance  *int     `json:"importance"`
	TTLDays     *int     `json:"ttl_days"`
	Quote       string   `json:"quote"`
}

type GovernedEntry struct {
	ClientKey   string `json:"client_key"`
	ContentHash string `json:"content_hash"`
	ItemID      string `json:"applied_item_id"`
}

func registerGovernedScope(tx *sql.Tx, scope GovernedScope) error {
	if !governedID.MatchString(scope.BatchID) || !governedID.MatchString(scope.RunID) || !governedID.MatchString(scope.NodeRunID) {
		return errors.New("invalid governed memory scope")
	}
	// The first statement takes the SQLite write lock before reading the fence.
	if _, err := tx.Exec("INSERT OR IGNORE INTO orchestra_memory_batches VALUES (?, ?)", scope.BatchID, scope.RunID); err != nil {
		return err
	}
	var owner string
	if err := tx.QueryRow("SELECT run_id FROM orchestra_memory_batches WHERE batch_id = ?", scope.BatchID).Scan(&owner); err != nil {
		return err
	}
	if owner != scope.RunID {
		return errors.New("memory batch belongs to another run")
	}
	if _, err := tx.Exec("INSERT OR IGNORE INTO orchestra_memory_attempts (node_run_id, batch_id) VALUES (?, ?)", scope.NodeRunID, scope.BatchID); err != nil {
		return err
	}
	if err := tx.QueryRow("SELECT batch_id FROM orchestra_memory_attempts WHERE node_run_id = ?", scope.NodeRunID).Scan(&owner); err != nil {
		return err
	}
	if owner != scope.BatchID {
		return errors.New("memory attempt belongs to another batch")
	}
	return nil
}

func (s *Store) FenceGovernedWrite(scope GovernedScope) (string, []GovernedEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback()
	if err := registerGovernedScope(tx, scope); err != nil {
		return "", nil, err
	}
	now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	if _, err := tx.Exec("UPDATE orchestra_memory_attempts SET stopped_at = COALESCE(stopped_at, ?) WHERE node_run_id = ?", now, scope.NodeRunID); err != nil {
		return "", nil, err
	}
	var stoppedAt string
	if err := tx.QueryRow("SELECT stopped_at FROM orchestra_memory_attempts WHERE node_run_id = ?", scope.NodeRunID).Scan(&stoppedAt); err != nil {
		return "", nil, err
	}
	entries, err := governedEntries(tx, scope.BatchID)
	if err != nil {
		return "", nil, err
	}
	return stoppedAt, entries, tx.Commit()
}

func governedEntries(tx *sql.Tx, batchID string) ([]GovernedEntry, error) {
	rows, err := tx.Query("SELECT client_key, content_hash, applied_item_id FROM orchestra_memory_receipts WHERE batch_id = ? ORDER BY client_key", batchID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []GovernedEntry{}
	for rows.Next() {
		var entry GovernedEntry
		if err := rows.Scan(&entry.ClientKey, &entry.ContentHash, &entry.ItemID); err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	return out, rows.Err()
}

func (s *Store) WriteGoverned(ctx GovernedWriteContext, items []GovernedItem) ([]GovernedEntry, error) {
	scope := ctx.GovernedScope
	if !governedID.MatchString(ctx.SourceRunID) || !governedID.MatchString(ctx.DecisionID) {
		return nil, errors.New("invalid governed memory provenance")
	}
	if len(items) == 0 || len(items) > 20 {
		return nil, errors.New("invalid governed item count")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := registerGovernedScope(tx, scope); err != nil {
		return nil, err
	}
	var stopped sql.NullString
	if err := tx.QueryRow("SELECT stopped_at FROM orchestra_memory_attempts WHERE node_run_id = ?", scope.NodeRunID).Scan(&stopped); err != nil {
		return nil, err
	}
	if stopped.Valid {
		return nil, errors.New("governed attempt is fenced")
	}
	receipts, err := governedEntries(tx, scope.BatchID)
	if err != nil {
		return nil, err
	}
	byKey := make(map[string]GovernedEntry)
	for _, receipt := range receipts {
		byKey[receipt.ClientKey] = receipt
	}
	seen := make(map[string]bool)
	targets := make(map[string]bool)
	out := make([]GovernedEntry, 0, len(items))
	now := time.Now().UTC()
	for _, input := range items {
		if seen[input.ClientKey] || !governedID.MatchString(input.ClientKey) || !governedHash.MatchString(input.ContentHash) {
			return nil, errors.New("duplicate or invalid governed item identity")
		}
		seen[input.ClientKey] = true
		if receipt, ok := byKey[input.ClientKey]; ok {
			if receipt.ContentHash != input.ContentHash {
				return nil, errors.New("governed content hash conflict")
			}
			out = append(out, receipt)
			continue
		}
		if len(receipts) > 0 {
			return nil, errors.New("governed batch already has receipts; reconcile before proceeding")
		}
		item, err := governedItem(tx, ctx, input, now)
		if err != nil {
			return nil, err
		}
		if targets[item.ID] {
			return nil, errors.New("duplicate governed write target")
		}
		targets[item.ID] = true
		if err := s.upsertItemWithQuestions(tx, item, true); err != nil {
			return nil, err
		}
		if _, err := tx.Exec("INSERT INTO orchestra_memory_receipts VALUES (?, ?, ?, ?)", scope.BatchID, input.ClientKey, input.ContentHash, item.ID); err != nil {
			return nil, err
		}
		out = append(out, GovernedEntry{ClientKey: input.ClientKey, ContentHash: input.ContentHash, ItemID: item.ID})
	}
	if len(receipts) > 0 && len(out) != len(receipts) {
		return nil, errors.New("incomplete governed replay")
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if err := s.syncRelatedEdgesLocked(); err != nil {
		s.logf("编排记忆已提交，派生建边失败：%v", err)
	}
	return out, nil
}

func governedItem(tx *sql.Tx, ctx GovernedWriteContext, input GovernedItem, now time.Time) (Item, error) {
	scope := ctx.GovernedScope
	stamp := now.Format(time.RFC3339Nano)
	item := Item{Type: "memory", Status: "active", CreatedAt: stamp, LastAccessAt: stamp, Importance: clampImportance(ctx.DefaultImportance)}
	if input.Layer != "L2" && input.Layer != "L4" && input.Layer != "L5" && input.Layer != "L6" {
		return item, errors.New("layer is not allowed for governed writes")
	}
	if strings.TrimSpace(input.Title) == "" || strings.TrimSpace(input.Content) == "" || len(input.Content) > 64*1024 {
		return item, errors.New("invalid governed memory content")
	}
	switch {
	case input.Action == "create" && input.TargetID == nil:
		hash := sha256.Sum256([]byte(scope.BatchID + ":" + input.ClientKey))
		item.ID = "orch_" + hex.EncodeToString(hash[:])
		var present int
		if err := tx.QueryRow("SELECT COUNT(*) FROM memories WHERE id = ?", item.ID).Scan(&present); err != nil {
			return item, err
		}
		if present != 0 {
			return item, errors.New("governed item already exists without a receipt")
		}
	case input.Action == "update" && input.TargetID != nil:
		rows, err := loadMemoryRows(tx, " WHERE id = ?", *input.TargetID)
		if err != nil {
			return item, err
		}
		if len(rows) != 1 || rows[0].Type != "memory" || rows[0].Status != "active" || rows[0].Layer != input.Layer ||
			rows[0].Source.Workspace != nil {
			return item, errors.New("governed update requires an active global memory in the approved layer")
		}
		item = rows[0]
	default:
		return item, errors.New("invalid governed action")
	}
	item.Layer, item.Title, item.Content = input.Layer, input.Title, input.Content
	item.Tags, item.Questions, item.Key = input.Tags, input.Questions, input.Key
	if input.Importance != nil {
		if *input.Importance < 1 || *input.Importance > 10 {
			return item, errors.New("invalid governed importance")
		}
		item.Importance = *input.Importance
	}
	days := ctx.DefaultTTLDays
	if input.TTLDays != nil {
		days = *input.TTLDays
	}
	if days < 1 || days > 36500 {
		return item, errors.New("invalid governed TTL")
	}
	expiresAt := now.AddDate(0, 0, days).Format(time.RFC3339Nano)
	item.TTLDays, item.ExpiresAt = &days, &expiresAt
	item.Source = Source{Kind: "system", Quote: &input.Quote, Orchestra: &OrchestraSource{
		SourceRunID: ctx.SourceRunID, MemoryRunID: scope.RunID, BatchID: scope.BatchID, DecisionID: ctx.DecisionID, ClientKey: input.ClientKey,
	}}
	item.UpdatedAt = stamp
	item.Version++
	return item, nil
}
