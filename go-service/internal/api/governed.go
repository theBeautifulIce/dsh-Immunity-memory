package api

import (
	"encoding/json"
	"net/http"

	"dsh-memory-service/internal/store"
)

func decodeGoverned(w http.ResponseWriter, r *http.Request, out any) bool {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method", "POST only")
		return false
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512*1024)).Decode(out); err != nil {
		writeError(w, http.StatusBadRequest, "bad_json", "invalid governed memory request")
		return false
	}
	return true
}

func (s *Server) handleGovernedCapabilities(w http.ResponseWriter, r *http.Request) {
	if s.token == "" {
		writeError(w, http.StatusForbidden, "forbidden", "governed memory requires an authenticated host")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "protocol": 1})
}

func (s *Server) handleGovernedWrite(w http.ResponseWriter, r *http.Request) {
	if s.token == "" {
		writeError(w, http.StatusForbidden, "forbidden", "governed memory requires an authenticated host")
		return
	}
	var input struct {
		store.GovernedWriteContext
		Items []store.GovernedItem `json:"items"`
	}
	if !decodeGoverned(w, r, &input) {
		return
	}
	entries, err := s.store.WriteGoverned(input.GovernedWriteContext, input.Items)
	if err != nil {
		writeError(w, http.StatusConflict, "governed_write_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entries": entries})
}

func (s *Server) handleGovernedInspect(w http.ResponseWriter, r *http.Request) {
	if s.token == "" {
		writeError(w, http.StatusForbidden, "forbidden", "governed memory requires an authenticated host")
		return
	}
	var scope store.GovernedScope
	if !decodeGoverned(w, r, &scope) {
		return
	}
	stoppedAt, entries, err := s.store.FenceGovernedWrite(scope)
	if err != nil {
		writeError(w, http.StatusConflict, "governed_inspect_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "batch_id": scope.BatchID, "node_run_id": scope.NodeRunID,
		"stopped_at": stoppedAt, "entries": entries,
	})
}
