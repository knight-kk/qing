package uisrv

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"qing/core/internal/atomicfile"
	"qing/core/internal/i18n"
)

const (
	dtImportModeIncremental = "incremental"
	dtImportModeReplace     = "replace"

	dtConflictIncoming = "incoming"
	dtConflictLocal    = "local"
)

var errImportCanceled = errors.New("import canceled")

type dataTransferImportReq struct {
	Path                  string              `json:"path"`
	Mode                  string              `json:"mode,omitempty"` // "incremental" (default) | "replace"
	Modules               dataTransferModules `json:"modules"`
	Items                 *[]string           `json:"items,omitempty"`
	HistoryBatchIds       []string            `json:"historyBatchIds"`
	ConflictDecisions     map[string]string   `json:"conflictDecisions,omitempty"`     // key -> "incoming" | "local"
	DefaultConflictPolicy string              `json:"defaultConflictPolicy,omitempty"` // "incoming" | "local"
}

type dataTransferConflictItem struct {
	Key             string `json:"key"`
	Module          string `json:"module"`
	ItemID          string `json:"itemId"`
	Name            string `json:"name"`
	LocalSummary    string `json:"localSummary"`
	IncomingSummary string `json:"incomingSummary"`
}

type dtImportProgress struct {
	TaskID      string  `json:"taskId"`
	Status      string  `json:"status"` // preparing | backing_up | applying | reloading | done | canceled | error
	Module      string  `json:"module,omitempty"`
	DoneFiles   int     `json:"doneFiles"`
	TotalFiles  int     `json:"totalFiles"`
	DoneBytes   int64   `json:"doneBytes"`
	TotalBytes  int64   `json:"totalBytes"`
	Percent     float64 `json:"percent"` // -1 表示不确定进度
	BytesPerSec int64   `json:"bytesPerSec"`
	ElapsedMs   int64   `json:"elapsedMs"`
	Result      *dataTransferImportResult `json:"result,omitempty"`
	Error       string  `json:"error,omitempty"`
}

type dtImportProgressHook interface {
	OnStage(status, module string, pct float64)
	OnPlanReady(totalFiles int, totalBytes int64)
	OnAdvance(deltaFiles int, deltaBytes int64, module string)
}

type dtImportCtxReader struct {
	ctx    context.Context
	r      io.Reader
	module string
	hook   dtImportProgressHook
}

func (c *dtImportCtxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, errImportCanceled
	}
	n, err := c.r.Read(p)
	if n > 0 && c.hook != nil {
		c.hook.OnAdvance(0, int64(n), c.module)
	}
	return n, err
}

func normalizeImportMode(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), dtImportModeReplace) {
		return dtImportModeReplace
	}
	return dtImportModeIncremental
}

func validateImportZipPath(raw string) (string, int64, string, error) {
	p := strings.TrimSpace(raw)
	if p == "" {
		return "", 0, "path_required", errors.New(i18n.TActive(i18n.KeyCoreDtErrPathRequired))
	}
	p = filepath.Clean(p)
	if !filepath.IsAbs(p) {
		return "", 0, "path_invalid", errors.New(i18n.TActive(i18n.KeyCoreDtErrPathInvalid))
	}
	if !strings.EqualFold(filepath.Ext(p), ".zip") {
		return "", 0, "not_zip", errors.New(i18n.TActive(i18n.KeyCoreDtErrNotZip))
	}
	fi, err := os.Stat(p)
	if err != nil || fi.IsDir() {
		errText := "not a regular file"
		if err != nil {
			errText = err.Error()
		}
		return "", 0, "file_not_found", errors.New(i18n.TActive(i18n.KeyCoreDtErrFileNotFound, "err", errText))
	}
	return p, fi.Size(), "", nil
}

func openValidatedImportZip(rawPath string) (*zip.ReadCloser, string, int64, string, error) {
	cleanPath, zipSize, code, err := validateImportZipPath(rawPath)
	if err != nil {
		return nil, "", 0, code, err
	}
	rc, err := zip.OpenReader(cleanPath)
	if err != nil {
		return nil, "", 0, "invalid_zip", errors.New(i18n.TActive(i18n.KeyCoreDtErrInvalidZip, "err", err.Error()))
	}
	return rc, cleanPath, zipSize, "", nil
}

func parseImportJSONReq(r *http.Request) (dataTransferImportReq, error) {
	var req dataTransferImportReq
	if r.Body == nil {
		return req, errors.New(i18n.TActive(i18n.KeyCoreDtErrPathRequired))
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 16*1024*1024))
	if err := dec.Decode(&req); err != nil {
		return req, errors.New(i18n.TActive(i18n.KeyCoreDtErrInvalidJson, "err", err.Error()))
	}
	req.Mode = normalizeImportMode(req.Mode)
	return req, nil
}

func (a *Server) handleDataTransferImportInspect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if r.Body == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": i18n.TActive(i18n.KeyCoreDtErrPathRequired), "code": "path_required"})
		return
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1*1024*1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": i18n.TActive(i18n.KeyCoreDtErrInvalidJson, "err", err.Error())})
		return
	}
	zrc, cleanPath, zipSize, code, err := openValidatedImportZip(req.Path)
	if err != nil {
		resp := map[string]string{"error": err.Error()}
		if code != "" {
			resp["code"] = code
		}
		writeJSON(w, http.StatusBadRequest, resp)
		return
	}
	defer zrc.Close()

	m, err := parseAndValidateManifest(&zrc.Reader)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if len(m.Items) == 0 {
		m.Items = inferManifestItems(&zrc.Reader)
	}
	histDir := a.dtHistoryDir()
	for i := range m.HistoryBatches {
		id := m.HistoryBatches[i].ID
		if histDir != "" && isSafeBatchID(id) {
			if st, serr := os.Stat(filepath.Join(histDir, "batches", id)); serr == nil && st.IsDir() {
				m.HistoryBatches[i].AlreadyExists = true
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"manifest": m,
		"zipSize":  zipSize,
		"path":     cleanPath,
		"filename": filepath.Base(cleanPath),
	})
}

func canonicalJSONEqual(a, b []byte) bool {
	if bytes.Equal(bytes.TrimSpace(a), bytes.TrimSpace(b)) {
		return true
	}
	var va, vb any
	if err := json.Unmarshal(a, &va); err != nil {
		return false
	}
	if err := json.Unmarshal(b, &vb); err != nil {
		return false
	}
	return reflect.DeepEqual(va, vb)
}

func jsonObjFieldString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			if s, ok := v.(string); ok {
				s = strings.TrimSpace(s)
				if s != "" {
					return s
				}
			}
		}
	}
	return ""
}

func summarizeJSONObject(raw json.RawMessage) string {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err == nil && m != nil {
		parts := make([]string, 0, 4)
		for _, k := range []string{"name", "title", "method", "urlPattern", "hostPattern", "pathPattern", "url", "target", "fullPath", "domain", "remote", "action", "kind", "mode", "model"} {
			if s := jsonObjFieldString(m, k); s != "" {
				if len(s) > 48 {
					s = s[:48] + "…"
				}
				parts = append(parts, fmt.Sprintf("%s=%s", k, s))
				if len(parts) >= 3 {
					break
				}
			}
		}
		if en, ok := m["enabled"].(bool); ok {
			parts = append(parts, fmt.Sprintf("enabled=%v", en))
		}
		if len(parts) > 0 {
			return strings.Join(parts, " · ")
		}
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 120 {
		return s[:120] + "…"
	}
	return s
}

func summarizeBytesForConflict(raw []byte) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return "0 B"
	}
	if json.Valid(trimmed) {
		return summarizeJSONObject(trimmed)
	}
	if len(trimmed) > 120 {
		return fmt.Sprintf("%d B · %s…", len(raw), string(trimmed[:120]))
	}
	return fmt.Sprintf("%d B", len(raw))
}

func resolveConflictChoice(key string, decisions map[string]string, defaultPolicy string) string {
	if decisions != nil {
		if v := strings.ToLower(strings.TrimSpace(decisions[key])); v == dtConflictIncoming || v == dtConflictLocal {
			return v
		}
	}
	if strings.EqualFold(strings.TrimSpace(defaultPolicy), dtConflictLocal) {
		return dtConflictLocal
	}
	return dtConflictIncoming
}

func mergeStringSliceUnique(localRaw, inRaw json.RawMessage) json.RawMessage {
	var localArr, inArr []string
	_ = json.Unmarshal(localRaw, &localArr)
	_ = json.Unmarshal(inRaw, &inArr)
	seen := make(map[string]bool, len(localArr)+len(inArr))
	out := make([]string, 0, len(localArr)+len(inArr))
	for _, s := range localArr {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	for _, s := range inArr {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	b, err := json.Marshal(out)
	if err != nil {
		return localRaw
	}
	return b
}

func itemIDFromRawObj(raw json.RawMessage, idKey string) (string, map[string]any) {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return "", nil
	}
	return jsonObjFieldString(m, idKey), m
}

func displayNameFromRawObj(m map[string]any, fallbackID string, nameKeys ...string) string {
	if m != nil {
		if s := jsonObjFieldString(m, nameKeys...); s != "" {
			return s
		}
	}
	return fallbackID
}

type dtConflictCollector struct {
	dryRun      bool
	decisions   map[string]string
	defaultPol  string
	conflicts   []dataTransferConflictItem
	overwritten int
	skipped     int
}

func (c *dtConflictCollector) resolve(key, module, itemID, name, localSum, inSum string) bool {
	if c.dryRun {
		c.conflicts = append(c.conflicts, dataTransferConflictItem{
			Key:             key,
			Module:          module,
			ItemID:          itemID,
			Name:            name,
			LocalSummary:    localSum,
			IncomingSummary: inSum,
		})
		return false
	}
	if resolveConflictChoice(key, c.decisions, c.defaultPol) == dtConflictIncoming {
		c.overwritten++
		return true
	}
	c.skipped++
	return false
}

// mergeJSONSlicesByKey 按 ID 合并两个 JSON 对象数组（dryRun 时收集有差异的冲突项，apply 时按决策覆盖或跳过）。
func mergeJSONSlicesByKey(
	localRaw, inRaw []byte,
	itemID, module, keyPrefix, idKey string,
	nameKeys []string,
	col *dtConflictCollector,
) ([]byte, bool, error) {
	var inItems []json.RawMessage
	if err := json.Unmarshal(inRaw, &inItems); err != nil {
		return inRaw, false, err
	}
	if len(bytes.TrimSpace(localRaw)) == 0 {
		return inRaw, true, nil
	}
	var localItems []json.RawMessage
	if err := json.Unmarshal(localRaw, &localItems); err != nil {
		// 本地文件损坏时直接采用导入包，避免阻断恢复
		return inRaw, true, nil
	}

	out := make([]json.RawMessage, len(localItems))
	copy(out, localItems)
	idxByID := make(map[string]int, len(out))
	for i, item := range out {
		if id, _ := itemIDFromRawObj(item, idKey); id != "" {
			idxByID[id] = i
		}
	}

	changed := false
	for _, inItem := range inItems {
		id, m := itemIDFromRawObj(inItem, idKey)
		if id == "" {
			// 无 ID 条目仅在内容不完全相同时追加
			dup := false
			for _, cur := range out {
				if canonicalJSONEqual(cur, inItem) {
					dup = true
					break
				}
			}
			if !dup {
				out = append(out, inItem)
				changed = true
			}
			continue
		}
		if idx, exists := idxByID[id]; exists {
			if canonicalJSONEqual(out[idx], inItem) {
				continue
			}
			cKey := itemID + "::" + keyPrefix + id
			name := displayNameFromRawObj(m, id, nameKeys...)
			if col.resolve(cKey, module, itemID, name, summarizeJSONObject(out[idx]), summarizeJSONObject(inItem)) {
				out[idx] = inItem
				changed = true
			}
		} else {
			idxByID[id] = len(out)
			out = append(out, inItem)
			changed = true
		}
	}

	if !changed && len(out) == len(localItems) {
		return localRaw, false, nil
	}
	b, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return localRaw, false, err
	}
	return b, true, nil
}

type dtEnvelopeSliceSpec struct {
	Field    string
	IDKey    string
	NameKeys []string
	Kind     string // "object_array" (default) | "string_array" | "nested_object"
}

// mergeJSONEnvelope 按字段合并带外层开关/标量的 JSON 对象。
func mergeJSONEnvelope(
	localRaw, inRaw []byte,
	itemID, module string,
	specs []dtEnvelopeSliceSpec,
	col *dtConflictCollector,
) ([]byte, bool, error) {
	if len(bytes.TrimSpace(localRaw)) == 0 {
		return inRaw, true, nil
	}
	var localMap, inMap map[string]json.RawMessage
	if err := json.Unmarshal(inRaw, &inMap); err != nil {
		return inRaw, false, err
	}
	if err := json.Unmarshal(localRaw, &localMap); err != nil {
		return inRaw, true, nil
	}
	if localMap == nil {
		localMap = map[string]json.RawMessage{}
	}
	specMap := make(map[string]dtEnvelopeSliceSpec, len(specs))
	for _, sp := range specs {
		specMap[sp.Field] = sp
	}

	out := make(map[string]json.RawMessage, len(localMap)+len(inMap))
	for k, v := range localMap {
		out[k] = v
	}
	changed := false

	for k, inVal := range inMap {
		sp, isSpec := specMap[k]
		if !isSpec {
			// 非列表外层字段采用导入包值（单值型设置跟随导入包）
			if curVal, exists := out[k]; !exists || !canonicalJSONEqual(curVal, inVal) {
				out[k] = inVal
				changed = true
			}
			continue
		}
		curVal, exists := localMap[k]
		if !exists || len(bytes.TrimSpace(curVal)) == 0 || bytes.Equal(bytes.TrimSpace(curVal), []byte("null")) {
			out[k] = inVal
			changed = true
			continue
		}
		switch sp.Kind {
		case "string_array":
			merged := mergeStringSliceUnique(curVal, inVal)
			if !canonicalJSONEqual(curVal, merged) {
				out[k] = merged
				changed = true
			}
		case "nested_object":
			// 递归合并单层包壳对象（例如 interceptors.json 的 config 对象）
			merged, ch, err := mergeJSONEnvelope(curVal, inVal, itemID, module, []dtEnvelopeSliceSpec{
				{Field: "mirrorFolders", Kind: "string_array"},
				{Field: "scriptFolders", Kind: "string_array"},
			}, col)
			if err != nil {
				return localRaw, false, err
			}
			if ch {
				out[k] = merged
				changed = true
			}
		default:
			merged, ch, err := mergeJSONSlicesByKey(curVal, inVal, itemID, module, k+":", sp.IDKey, sp.NameKeys, col)
			if err != nil {
				return localRaw, false, err
			}
			if ch {
				out[k] = merged
				changed = true
			}
		}
	}

	if !changed {
		return localRaw, false, nil
	}
	b, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return localRaw, false, err
	}
	return b, true, nil
}

func mergeAutoHLJSON(localRaw, inRaw []byte, itemID string, col *dtConflictCollector) ([]byte, bool, error) {
	if len(bytes.TrimSpace(localRaw)) == 0 {
		return inRaw, true, nil
	}
	var localDoc, inDoc map[string]json.RawMessage
	if err := json.Unmarshal(inRaw, &inDoc); err != nil {
		return inRaw, false, err
	}
	if err := json.Unmarshal(localRaw, &localDoc); err != nil {
		return inRaw, true, nil
	}
	out := make(map[string]json.RawMessage, len(localDoc)+len(inDoc))
	for k, v := range localDoc {
		out[k] = v
	}
	changed := false
	if en, ok := inDoc["enabled"]; ok {
		if cur, exists := out["enabled"]; !exists || !canonicalJSONEqual(cur, en) {
			out["enabled"] = en
			changed = true
		}
	}
	if inColorsRaw, ok := inDoc["colors"]; ok {
		var localColors, inColors map[string]json.RawMessage
		_ = json.Unmarshal(localDoc["colors"], &localColors)
		if err := json.Unmarshal(inColorsRaw, &inColors); err == nil {
			if localColors == nil {
				localColors = map[string]json.RawMessage{}
			}
			colorsChanged := false
			for colorKey, inVal := range inColors {
				curVal, exists := localColors[colorKey]
				if !exists {
					localColors[colorKey] = inVal
					colorsChanged = true
					continue
				}
				if canonicalJSONEqual(curVal, inVal) {
					continue
				}
				cKey := itemID + "::colors:" + colorKey
				if col.resolve(cKey, "rules", itemID, colorKey, summarizeJSONObject(curVal), summarizeJSONObject(inVal)) {
					localColors[colorKey] = inVal
					colorsChanged = true
				}
			}
			if colorsChanged {
				b, _ := json.Marshal(localColors)
				out["colors"] = b
				changed = true
			}
		}
	}
	if !changed {
		return localRaw, false, nil
	}
	b, err := json.MarshalIndent(out, "", "  ")
	return b, true, err
}

func mergeHistoryArrayByID(localRaw, inRaw []byte, itemID, module string, col *dtConflictCollector) ([]byte, bool, error) {
	merged, changed, err := mergeJSONSlicesByKey(localRaw, inRaw, itemID, module, "", "id", []string{"name", "fullPath", "url", "method"}, col)
	if err != nil || !changed {
		return merged, changed, err
	}
	var items []json.RawMessage
	if err := json.Unmarshal(merged, &items); err != nil {
		return merged, true, nil
	}
	type tsRow struct {
		raw json.RawMessage
		ts  int64
	}
	rows := make([]tsRow, len(items))
	for i, it := range items {
		var meta struct {
			Timestamp int64 `json:"timestamp"`
		}
		_ = json.Unmarshal(it, &meta)
		rows[i] = tsRow{raw: it, ts: meta.Timestamp}
	}
	sort.SliceStable(rows, func(i, j int) bool {
		return rows[i].ts > rows[j].ts
	})
	sorted := make([]json.RawMessage, len(rows))
	for i, r := range rows {
		sorted[i] = r.raw
	}
	b, err := json.MarshalIndent(sorted, "", "  ")
	if err != nil {
		return merged, true, nil
	}
	return b, true, nil
}

func (a *Server) mergeStructuredJSONByItem(itemID string, localRaw, inRaw []byte, col *dtConflictCollector) ([]byte, bool, error) {
	switch itemID {
	case "core.listui":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "coreConfig", []dtEnvelopeSliceSpec{
			{Field: "filters", IDKey: "name", NameKeys: []string{"name"}},
		}, col)
	case "core.sslproxying":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "coreConfig", []dtEnvelopeSliceSpec{
			{Field: "profiles", IDKey: "id", NameKeys: []string{"name", "id"}},
		}, col)
	case "core.proto":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "coreConfig", []dtEnvelopeSliceSpec{
			{Field: "importPaths", Kind: "string_array"},
			{Field: "sources", Kind: "string_array"},
			{Field: "inline", IDKey: "name", NameKeys: []string{"name"}},
			{Field: "descriptors", IDKey: "name", NameKeys: []string{"name"}},
			{Field: "rules", IDKey: "id", NameKeys: []string{"pathPattern", "hostPattern", "id"}},
		}, col)
	case "core.grpc_presets":
		return mergeJSONSlicesByKey(localRaw, inRaw, itemID, "coreConfig", "", "id", []string{"name", "fullPath", "id"}, col)
	case "rules.rules":
		return mergeJSONSlicesByKey(localRaw, inRaw, itemID, "rules", "", "id", []string{"name", "urlPattern", "id"}, col)
	case "rules.rewrite":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "folders", Kind: "string_array"},
		}, col)
	case "rules.breakpoints":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "folders", Kind: "string_array"},
			{Field: "items", IDKey: "id", NameKeys: []string{"name", "urlPattern", "id"}},
		}, col)
	case "rules.gateway":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "folders", Kind: "string_array"},
			{Field: "gateways", IDKey: "id", NameKeys: []string{"name", "id"}},
		}, col)
	case "rules.hosts":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "profiles", IDKey: "id", NameKeys: []string{"name", "id"}},
		}, col)
	case "rules.throttle":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "profiles", IDKey: "id", NameKeys: []string{"name", "host", "id"}},
		}, col)
	case "rules.interceptors":
		trimmed := bytes.TrimSpace(inRaw)
		if len(trimmed) > 0 && trimmed[0] == '[' {
			return mergeJSONSlicesByKey(localRaw, inRaw, itemID, "rules", "", "id", []string{"name", "kind", "id"}, col)
		}
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "config", Kind: "nested_object"},
			{Field: "rules", IDKey: "id", NameKeys: []string{"name", "kind", "id"}},
		}, col)
	case "rules.reverse_proxy":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "rules", IDKey: "id", NameKeys: []string{"name", "remote", "id"}},
		}, col)
	case "rules.autohighlight":
		return mergeAutoHLJSON(localRaw, inRaw, itemID, col)
	case "rules.ai_rules":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rules", []dtEnvelopeSliceSpec{
			{Field: "rewrite", IDKey: "id", NameKeys: []string{"id"}},
			{Field: "gateway", IDKey: "id", NameKeys: []string{"id"}},
			{Field: "breakpoint", IDKey: "id", NameKeys: []string{"id"}},
			{Field: "throttle", IDKey: "id", NameKeys: []string{"id"}},
			{Field: "mirror", IDKey: "id", NameKeys: []string{"id"}},
			{Field: "script", IDKey: "id", NameKeys: []string{"id"}},
		}, col)
	case "scripts.templates":
		return mergeJSONSlicesByKey(localRaw, inRaw, itemID, "scripts", "", "id", []string{"name", "id"}, col)
	case "rest.collections":
		return mergeJSONSlicesByKey(localRaw, inRaw, itemID, "rest", "", "id", []string{"name", "id"}, col)
	case "rest.environments":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "rest", []dtEnvelopeSliceSpec{
			{Field: "environments", IDKey: "id", NameKeys: []string{"name", "id"}},
		}, col)
	case "rest.cookies":
		return mergeJSONSlicesByKey(localRaw, inRaw, itemID, "rest", "", "id", []string{"name", "domain", "id"}, col)
	case "ai.config":
		return mergeJSONEnvelope(localRaw, inRaw, itemID, "ai", []dtEnvelopeSliceSpec{
			{Field: "profiles", IDKey: "id", NameKeys: []string{"name", "model", "id"}},
			{Field: "tasks", IDKey: "id", NameKeys: []string{"name", "id"}},
			{Field: "mcpTokens", IDKey: "id", NameKeys: []string{"name", "id"}},
		}, col)
	default:
		// 单值型配置（core.tun、rest.workspace 等）直接跟随导入包
		return inRaw, true, nil
	}
}

func extractZipEntryStream(
	ctx context.Context,
	f *zip.File,
	dstPath string,
	perm os.FileMode,
	copyBuf []byte,
	module string,
	hook dtImportProgressHook,
) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, errImportCanceled
	}
	dir := filepath.Dir(dstPath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return 0, err
	}
	rc, err := f.Open()
	if err != nil {
		return 0, err
	}
	defer rc.Close()

	tmpFile, err := os.CreateTemp(dir, ".qing-imp-*.tmp")
	if err != nil {
		return 0, err
	}
	tmpPath := tmpFile.Name()
	cleanup := func() {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
	}

	src := &dtImportCtxReader{
		ctx:    ctx,
		r:      io.LimitReader(rc, dataTransferMaxLocalFileBytes+1),
		module: module,
		hook:   hook,
	}
	written, cerr := io.CopyBuffer(tmpFile, src, copyBuf)
	if cerr != nil {
		cleanup()
		return written, cerr
	}
	if written > dataTransferMaxLocalFileBytes {
		cleanup()
		return written, errors.New(i18n.TActive(i18n.KeyCoreDtErrFileReadLimit, "path", f.Name))
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return written, err
	}
	_ = os.Chmod(tmpPath, perm)
	if err := os.Rename(tmpPath, dstPath); err != nil {
		_ = os.Remove(tmpPath)
		return written, err
	}
	return written, nil
}

func clearDirContents(dir string) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	removed := 0
	for _, e := range entries {
		if os.RemoveAll(filepath.Join(dir, e.Name())) == nil {
			removed++
		}
	}
	return removed
}

func (a *Server) executeDataImport(
	ctx context.Context,
	req dataTransferImportReq,
	dryRun bool,
	hook dtImportProgressHook,
) (*dataTransferImportResult, []dataTransferConflictItem, error) {
	if hook != nil {
		hook.OnStage("preparing", "", -1)
	}
	zrc, _, _, _, err := openValidatedImportZip(req.Path)
	if err != nil {
		return nil, nil, err
	}
	defer zrc.Close()

	manifest, err := parseAndValidateManifest(&zrc.Reader)
	if err != nil {
		return nil, nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, errImportCanceled
	}

	mode := normalizeImportMode(req.Mode)
	isReplace := mode == dtImportModeReplace

	var selectedItems map[string]bool
	if req.Items != nil {
		selectedItems = make(map[string]bool, len(*req.Items))
		for _, raw := range *req.Items {
			id := strings.TrimSpace(raw)
			if _, ok := dataTransferSpecByID[id]; ok {
				selectedItems[id] = true
			}
		}
	}
	itemAllowed := func(id string) bool {
		if selectedItems != nil {
			return selectedItems[id]
		}
		spec, ok := dataTransferSpecByID[id]
		if !ok {
			return false
		}
		return groupEnabled(req.Modules, spec.Group)
	}

	selectedBatches := map[string]bool{}
	for _, id := range req.HistoryBatchIds {
		id = strings.TrimSpace(id)
		if isSafeBatchID(id) {
			selectedBatches[id] = true
		}
	}

	cfgDir := a.dtConfigDir()
	certDir := a.dtCertDir()
	histDir := a.dtHistoryDir()

	// 先统计待处理条目总字节与总文件数以支持真实进度条
	totalFiles := 0
	var totalBytes int64
	entrySelected := make([]bool, len(zrc.File))
	batchExistsOnDisk := map[string]bool{}
	if req.Modules.CaptureHistory && histDir != "" && !isReplace {
		for id := range selectedBatches {
			if st, serr := os.Stat(filepath.Join(histDir, "batches", id)); serr == nil && st.IsDir() {
				batchExistsOnDisk[id] = true
			}
		}
	}

	for i, f := range zrc.File {
		if f.FileInfo().IsDir() {
			continue
		}
		clean, ok := isSafeZipEntryPath(f.Name)
		if !ok || clean == "manifest.json" {
			continue
		}
		sel := false
		switch {
		case strings.HasPrefix(clean, "config/"),
			strings.HasPrefix(clean, "rules/"),
			strings.HasPrefix(clean, "scripts/"),
			strings.HasPrefix(clean, "rest/"),
			strings.HasPrefix(clean, "ai/"):
			id := zipEntryToItemID(clean)
			sel = id != "" && itemAllowed(id)
		case strings.HasPrefix(clean, "history/batches/"):
			if req.Modules.CaptureHistory && histDir != "" {
				parts := strings.SplitN(strings.TrimPrefix(clean, "history/batches/"), "/", 2)
				if len(parts) == 2 && isSafeBatchID(parts[0]) && selectedBatches[parts[0]] {
					if isReplace || !batchExistsOnDisk[parts[0]] {
						sel = true
					}
				}
			}
		case clean == "history/rest_history.json":
			sel = req.Modules.RestHistory && cfgDir != ""
		case clean == "history/grpc_history.json":
			sel = req.Modules.GRPCHistory && cfgDir != ""
		case strings.HasPrefix(clean, "history/ai_conversations/"),
			strings.HasPrefix(clean, "history/ai_history/"):
			sel = req.Modules.AIHistory && cfgDir != ""
		}
		if sel {
			entrySelected[i] = true
			totalFiles++
			totalBytes += int64(f.UncompressedSize64)
		}
	}

	col := &dtConflictCollector{
		dryRun:     dryRun,
		decisions:  req.ConflictDecisions,
		defaultPol: req.DefaultConflictPolicy,
	}

	result := &dataTransferImportResult{
		OK:             true,
		Mode:           mode,
		AppliedModules: []string{},
	}

	appliedSet := map[string]bool{}
	markApplied := func(name string) {
		if !appliedSet[name] {
			appliedSet[name] = true
			result.AppliedModules = append(result.AppliedModules, name)
		}
	}

	if !dryRun {
		if hook != nil {
			hook.OnStage("backing_up", "", 2)
		}
		result.BackupDir = a.createPreImportBackup(cfgDir, itemAllowed)
		if isReplace {
			if itemAllowed("scripts.files") && cfgDir != "" {
				_ = clearDirContents(filepath.Join(cfgDir, "scripts"))
			}
			if itemAllowed("ai.skills") && cfgDir != "" {
				_ = clearDirContents(filepath.Join(cfgDir, "skills"))
			}
			if req.Modules.AIHistory && cfgDir != "" {
				_ = clearDirContents(filepath.Join(cfgDir, aiConvDirName))
				_ = clearDirContents(filepath.Join(cfgDir, aiHistoryDirName))
			}
			if req.Modules.CaptureHistory && histDir != "" && len(selectedBatches) > 0 {
				result.ClearedBatches = clearDirContents(filepath.Join(histDir, "batches"))
				_ = os.Remove(filepath.Join(histDir, "batches_index.json"))
			}
		}
		if hook != nil {
			hook.OnPlanReady(totalFiles, totalBytes)
		}
	}

	// 读取本地 ai.json 解密明文一次（仅在需要比对冲突时使用）
	var localAIPlain []byte
	if !isReplace && itemAllowed("ai.config") && a.aiStore != nil {
		if b, aerr := a.aiStore.ExportJSON(true); aerr == nil {
			localAIPlain = b
		}
	}

	copyBuf := make([]byte, dtStreamCopyBufSize)
	batchImported := map[string]bool{}
	batchImportedBytes := map[string]int64{}
	var activeBatchCleanup string
	defer func() {
		if activeBatchCleanup != "" {
			_ = os.RemoveAll(activeBatchCleanup)
		}
	}()

	advanceFile := func(mod string, bytesN int64) {
		if hook != nil && !dryRun {
			hook.OnAdvance(1, bytesN, mod)
		}
	}

	for i, f := range zrc.File {
		if !entrySelected[i] {
			continue
		}
		if err := ctx.Err(); err != nil {
			return nil, nil, errImportCanceled
		}
		clean, _ := isSafeZipEntryPath(f.Name)
		entrySize := int64(f.UncompressedSize64)

		switch {
		case strings.HasPrefix(clean, "config/"):
			itemID := zipEntryToItemID(clean)
			rel := strings.TrimPrefix(clean, "config/")
			if dryRun {
				if rel == "config.json" || rel == "tun_config.json" {
					continue
				}
				data, rerr := readZipEntryLimited(f)
				if rerr != nil {
					continue
				}
				dst := filepath.Join(cfgDir, rel)
				localRaw, _ := os.ReadFile(dst)
				_, _, _ = a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
				continue
			}
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				advanceFile("coreConfig", entrySize)
				continue
			}
			if rel == "config.json" {
				var incoming Config
				if uerr := json.Unmarshal(data, &incoming); uerr != nil {
					result.Warnings = append(result.Warnings, i18n.TActive(i18n.KeyCoreDtWarnParseConfig, "err", uerr.Error()))
					advanceFile("coreConfig", entrySize)
					continue
				}
				a.cfgMu.Lock()
				merged := mergeConfigOnImport(a.cfg, incoming)
				a.cfg = merged
				a.cfgMu.Unlock()
				a.saveConfig()
				_ = a.applyPolicy(merged)
				markApplied("coreConfig")
			} else if rel == "tun_config.json" {
				dst := filepath.Join(a.dtTunDir(), "tun_config.json")
				if werr := atomicfile.WriteFile(dst, data, 0o600); werr != nil {
					result.Warnings = append(result.Warnings, clean+": "+werr.Error())
				} else {
					appliedSet["tun"] = true
					markApplied("coreConfig")
				}
			} else if cfgDir != "" && !strings.Contains(rel, "/") {
				dst := filepath.Join(cfgDir, rel)
				outData := data
				if !isReplace {
					localRaw, _ := os.ReadFile(dst)
					merged, ch, merr := a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
					if merr == nil && !ch {
						advanceFile("coreConfig", entrySize)
						continue
					}
					if merr == nil {
						outData = merged
					}
				}
				if werr := atomicfile.WriteFile(dst, outData, 0o600); werr != nil {
					result.Warnings = append(result.Warnings, clean+": "+werr.Error())
				} else {
					markApplied("coreConfig")
				}
			}
			advanceFile("coreConfig", entrySize)

		case strings.HasPrefix(clean, "rules/") && certDir != "":
			itemID := zipEntryToItemID(clean)
			rel := strings.TrimPrefix(clean, "rules/")
			if strings.Contains(rel, "/") || isForbiddenTransferName(rel) {
				advanceFile("rules", entrySize)
				continue
			}
			dst := filepath.Join(certDir, rel)
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("rules", entrySize)
				continue
			}
			if dryRun {
				localRaw, _ := os.ReadFile(dst)
				_, _, _ = a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
				continue
			}
			outData := data
			if !isReplace {
				localRaw, _ := os.ReadFile(dst)
				merged, ch, merr := a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
				if merr == nil && !ch {
					advanceFile("rules", entrySize)
					continue
				}
				if merr == nil {
					outData = merged
				}
			}
			if werr := atomicfile.WriteFile(dst, outData, 0o644); werr != nil {
				result.Warnings = append(result.Warnings, clean+": "+werr.Error())
			} else {
				markApplied("rules")
			}
			advanceFile("rules", entrySize)

		case strings.HasPrefix(clean, "scripts/") && cfgDir != "":
			itemID := zipEntryToItemID(clean)
			rel := strings.TrimPrefix(clean, "scripts/")
			dst := filepath.Join(cfgDir, "scripts", filepath.FromSlash(rel))
			if clean == "scripts/script-templates.json" {
				dst = a.dtScriptTplPath()
			}
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("scripts", entrySize)
				continue
			}
			if clean == "scripts/script-templates.json" {
				if dryRun {
					localRaw, _ := os.ReadFile(dst)
					_, _, _ = a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
					continue
				}
				outData := data
				if !isReplace {
					localRaw, _ := os.ReadFile(dst)
					merged, ch, merr := a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
					if merr == nil && !ch {
						advanceFile("scripts", entrySize)
						continue
					}
					if merr == nil {
						outData = merged
					}
				}
				if werr := atomicfile.WriteFile(dst, outData, 0o644); werr != nil {
					result.Warnings = append(result.Warnings, clean+": "+werr.Error())
				} else {
					markApplied("scripts")
				}
			} else {
				if !isReplace {
					localRaw, lerr := os.ReadFile(dst)
					if lerr == nil {
						if bytes.Equal(localRaw, data) {
							advanceFile("scripts", entrySize)
							continue
						}
						cKey := itemID + "::" + rel
						if !col.resolve(cKey, "scripts", itemID, rel, summarizeBytesForConflict(localRaw), summarizeBytesForConflict(data)) {
							advanceFile("scripts", entrySize)
							continue
						}
					}
				}
				if dryRun {
					continue
				}
				if werr := atomicfile.WriteFile(dst, data, 0o644); werr != nil {
					result.Warnings = append(result.Warnings, clean+": "+werr.Error())
				} else {
					markApplied("scripts")
				}
			}
			advanceFile("scripts", entrySize)

		case strings.HasPrefix(clean, "rest/") && cfgDir != "":
			itemID := zipEntryToItemID(clean)
			rel := strings.TrimPrefix(clean, "rest/")
			if strings.Contains(rel, "/") {
				advanceFile("rest", entrySize)
				continue
			}
			dst := filepath.Join(cfgDir, "rest", rel)
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("rest", entrySize)
				continue
			}
			if dryRun {
				if rel == "workspace.json" {
					continue
				}
				localRaw, _ := os.ReadFile(dst)
				_, _, _ = a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
				continue
			}
			outData := data
			if !isReplace && rel != "workspace.json" {
				localRaw, _ := os.ReadFile(dst)
				merged, ch, merr := a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
				if merr == nil && !ch {
					advanceFile("rest", entrySize)
					continue
				}
				if merr == nil {
					outData = merged
				}
			}
			if werr := atomicfile.WriteFile(dst, outData, 0o600); werr != nil {
				result.Warnings = append(result.Warnings, clean+": "+werr.Error())
			} else {
				markApplied("rest")
			}
			advanceFile("rest", entrySize)

		case strings.HasPrefix(clean, "ai/") && cfgDir != "":
			itemID := zipEntryToItemID(clean)
			rel := strings.TrimPrefix(clean, "ai/")
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("ai", entrySize)
				continue
			}
			if rel == "ai.json" {
				localRaw := localAIPlain
				if len(localRaw) == 0 && a.aiStore == nil {
					localRaw, _ = os.ReadFile(filepath.Join(cfgDir, "ai.json"))
				}
				if dryRun {
					_, _, _ = a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
					continue
				}
				outData := data
				if !isReplace {
					merged, ch, merr := a.mergeStructuredJSONByItem(itemID, localRaw, data, col)
					if merr == nil && !ch {
						advanceFile("ai", entrySize)
						continue
					}
					if merr == nil {
						outData = merged
					}
				}
				if a.aiStore != nil {
					if ierr := a.aiStore.ImportJSON(outData); ierr != nil {
						result.Warnings = append(result.Warnings, "ai.json: "+ierr.Error())
					} else {
						markApplied("ai")
					}
				} else {
					dst := filepath.Join(cfgDir, "ai.json")
					if werr := atomicfile.WriteFile(dst, outData, 0o600); werr != nil {
						result.Warnings = append(result.Warnings, clean+": "+werr.Error())
					} else {
						markApplied("ai")
					}
				}
			} else if strings.HasPrefix(rel, "skills/") {
				dst := filepath.Join(cfgDir, filepath.FromSlash(rel))
				subRel := strings.TrimPrefix(rel, "skills/")
				if !isReplace {
					localRaw, lerr := os.ReadFile(dst)
					if lerr == nil {
						if bytes.Equal(localRaw, data) {
							advanceFile("ai", entrySize)
							continue
						}
						cKey := itemID + "::" + subRel
						if !col.resolve(cKey, "ai", itemID, subRel, summarizeBytesForConflict(localRaw), summarizeBytesForConflict(data)) {
							advanceFile("ai", entrySize)
							continue
						}
					}
				}
				if dryRun {
					continue
				}
				if werr := atomicfile.WriteFile(dst, data, 0o644); werr != nil {
					result.Warnings = append(result.Warnings, clean+": "+werr.Error())
				} else {
					markApplied("ai")
				}
			}
			advanceFile("ai", entrySize)

		case strings.HasPrefix(clean, "history/batches/") && req.Modules.CaptureHistory && histDir != "":
			if dryRun {
				continue
			}
			rel := strings.TrimPrefix(clean, "history/batches/")
			parts := strings.SplitN(rel, "/", 2)
			if len(parts) < 2 {
				continue
			}
			bid := parts[0]
			batchDir := filepath.Join(histDir, "batches", bid)
			dst := filepath.Join(batchDir, filepath.FromSlash(parts[1]))
			if !batchImported[bid] {
				activeBatchCleanup = batchDir
			}
			written, werr := extractZipEntryStream(ctx, f, dst, 0o644, copyBuf, "captureHistory", hook)
			if werr != nil {
				if errors.Is(werr, errImportCanceled) || ctx.Err() != nil {
					return nil, nil, errImportCanceled
				}
				result.Warnings = append(result.Warnings, clean+": "+werr.Error())
			} else {
				batchImported[bid] = true
				batchImportedBytes[bid] += written
				markApplied("captureHistory")
				activeBatchCleanup = ""
			}
			if hook != nil {
				hook.OnAdvance(1, 0, "captureHistory")
			}

		case clean == "history/rest_history.json" && req.Modules.RestHistory && cfgDir != "":
			dst := filepath.Join(cfgDir, "rest", "history.json")
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("restHistory", entrySize)
				continue
			}
			if dryRun {
				localRaw, _ := os.ReadFile(dst)
				_, _, _ = mergeHistoryArrayByID(localRaw, data, "history.rest", "restHistory", col)
				continue
			}
			outData := data
			if !isReplace {
				localRaw, _ := os.ReadFile(dst)
				merged, ch, merr := mergeHistoryArrayByID(localRaw, data, "history.rest", "restHistory", col)
				if merr == nil && !ch {
					advanceFile("restHistory", entrySize)
					continue
				}
				if merr == nil {
					outData = merged
				}
			}
			if werr := atomicfile.WriteFile(dst, outData, 0o600); werr != nil {
				result.Warnings = append(result.Warnings, clean+": "+werr.Error())
			} else {
				markApplied("restHistory")
			}
			advanceFile("restHistory", entrySize)

		case clean == "history/grpc_history.json" && req.Modules.GRPCHistory && cfgDir != "":
			dst := filepath.Join(cfgDir, "grpc_history.json")
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("grpcHistory", entrySize)
				continue
			}
			if dryRun {
				localRaw, _ := os.ReadFile(dst)
				_, _, _ = mergeHistoryArrayByID(localRaw, data, "history.grpc", "grpcHistory", col)
				continue
			}
			outData := data
			if !isReplace {
				localRaw, _ := os.ReadFile(dst)
				merged, ch, merr := mergeHistoryArrayByID(localRaw, data, "history.grpc", "grpcHistory", col)
				if merr == nil && !ch {
					advanceFile("grpcHistory", entrySize)
					continue
				}
				if merr == nil {
					outData = merged
				}
			}
			if werr := atomicfile.WriteFile(dst, outData, 0o600); werr != nil {
				result.Warnings = append(result.Warnings, clean+": "+werr.Error())
			} else {
				markApplied("grpcHistory")
			}
			advanceFile("grpcHistory", entrySize)

		case strings.HasPrefix(clean, "history/ai_conversations/") && req.Modules.AIHistory && cfgDir != "":
			rel := strings.TrimPrefix(clean, "history/ai_conversations/")
			dst := filepath.Join(cfgDir, aiConvDirName, filepath.FromSlash(rel))
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("aiHistory", entrySize)
				continue
			}
			if rel == aiConvProjectsFile || rel == aiConvIndexFile {
				if dryRun {
					localRaw, _ := os.ReadFile(dst)
					_, _, _ = mergeJSONSlicesByKey(localRaw, data, "history.ai", "aiHistory", rel+":", "id", []string{"title", "name", "id"}, col)
					continue
				}
				outData := data
				if !isReplace {
					localRaw, _ := os.ReadFile(dst)
					merged, ch, merr := mergeJSONSlicesByKey(localRaw, data, "history.ai", "aiHistory", rel+":", "id", []string{"title", "name", "id"}, col)
					if merr == nil && !ch {
						advanceFile("aiHistory", entrySize)
						continue
					}
					if merr == nil {
						outData = merged
					}
				}
				if werr := atomicfile.WriteFile(dst, outData, 0o600); werr != nil {
					result.Warnings = append(result.Warnings, clean+": "+werr.Error())
				} else {
					markApplied("aiHistory")
				}
			} else {
				if !isReplace {
					localRaw, lerr := os.ReadFile(dst)
					if lerr == nil {
						if bytes.Equal(localRaw, data) || (strings.HasSuffix(rel, ".json") && canonicalJSONEqual(localRaw, data)) {
							advanceFile("aiHistory", entrySize)
							continue
						}
						cKey := "history.ai::" + rel
						if !col.resolve(cKey, "aiHistory", "history.ai", rel, summarizeBytesForConflict(localRaw), summarizeBytesForConflict(data)) {
							advanceFile("aiHistory", entrySize)
							continue
						}
					}
				}
				if dryRun {
					continue
				}
				if werr := atomicfile.WriteFile(dst, data, 0o600); werr != nil {
					result.Warnings = append(result.Warnings, clean+": "+werr.Error())
				} else {
					markApplied("aiHistory")
				}
			}
			advanceFile("aiHistory", entrySize)

		case strings.HasPrefix(clean, "history/ai_history/") && req.Modules.AIHistory && cfgDir != "":
			rel := strings.TrimPrefix(clean, "history/ai_history/")
			dst := filepath.Join(cfgDir, aiHistoryDirName, filepath.FromSlash(rel))
			data, rerr := readZipEntryLimited(f)
			if rerr != nil {
				if !dryRun {
					result.Warnings = append(result.Warnings, clean+": "+rerr.Error())
				}
				advanceFile("aiHistory", entrySize)
				continue
			}
			if !isReplace {
				localRaw, lerr := os.ReadFile(dst)
				if lerr == nil {
					if bytes.Equal(localRaw, data) {
						advanceFile("aiHistory", entrySize)
						continue
					}
					cKey := "history.ai::ai_history/" + rel
					if !col.resolve(cKey, "aiHistory", "history.ai", rel, summarizeBytesForConflict(localRaw), summarizeBytesForConflict(data)) {
						advanceFile("aiHistory", entrySize)
						continue
					}
				}
			}
			if dryRun {
				continue
			}
			if werr := atomicfile.WriteFile(dst, data, 0o600); werr != nil {
				result.Warnings = append(result.Warnings, clean+": "+werr.Error())
			} else {
				markApplied("aiHistory")
			}
			advanceFile("aiHistory", entrySize)
		}
	}

	if dryRun {
		return nil, col.conflicts, nil
	}

	if hook != nil {
		hook.OnStage("reloading", "", 99)
	}
	if a.hist != nil {
		for bid := range batchImported {
			a.hist.RecordBatchSize(bid, batchImportedBytes[bid])
		}
		if isReplace && req.Modules.CaptureHistory && len(selectedBatches) > 0 && len(batchImported) == 0 {
			appliedSet["captureHistory"] = true
		}
	}
	result.ImportedBatches = len(batchImported)
	result.SkippedBatches = len(batchExistsOnDisk)
	result.OverwrittenConflicts = col.overwritten
	result.SkippedConflicts = col.skipped
	_ = manifest

	a.reloadAfterDataImport(appliedSet)
	return result, nil, nil
}

func (a *Server) handleDataTransferImportConflicts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	req, err := parseImportJSONReq(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if req.Mode == dtImportModeReplace {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "conflicts": []dataTransferConflictItem{}})
		return
	}
	_, conflicts, err := a.executeDataImport(r.Context(), req, true, nil)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if conflicts == nil {
		conflicts = []dataTransferConflictItem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "conflicts": conflicts})
}

func (a *Server) handleDataTransferImportApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	req, err := parseImportJSONReq(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	res, _, err := a.executeDataImport(r.Context(), req, false, nil)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// ---- 异步导入任务管理（start / SSE progress / cancel） ----

type dtImportManager struct {
	mu     sync.Mutex
	seq    uint64
	active *dtImportTask
	tasks  map[string]*dtImportTask
}

type dtImportTask struct {
	id         string
	startedAt  time.Time
	applyStart time.Time
	ctx        context.Context
	cancelFn   context.CancelFunc
	doneCh     chan struct{}
	finishedAt time.Time

	mu             sync.Mutex
	snap           dtImportProgress
	lastEmit       time.Time
	subs           map[chan dtImportProgress]struct{}
	everSubscribed bool
	abandonTimer   *time.Timer

	doneFiles  atomic.Int64
	doneBytes  atomic.Int64
	totalFiles atomic.Int64
	totalBytes atomic.Int64
}

func (t *dtImportTask) isTerminal(status string) bool {
	return status == "done" || status == "canceled" || status == "error"
}

func (t *dtImportTask) snapshot() dtImportProgress {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.snap
}

func (t *dtImportTask) broadcastLocked(force bool) {
	now := time.Now()
	if !force && !t.lastEmit.IsZero() && now.Sub(t.lastEmit) < dtProgressThrottle {
		return
	}
	t.lastEmit = now
	s := t.snap
	for ch := range t.subs {
		select {
		case ch <- s:
		default:
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- s:
			default:
			}
		}
	}
}

func (t *dtImportTask) OnStage(status, module string, pct float64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.isTerminal(t.snap.Status) {
		return
	}
	t.snap.Status = status
	if module != "" {
		t.snap.Module = module
	}
	t.snap.Percent = pct
	t.snap.ElapsedMs = time.Since(t.startedAt).Milliseconds()
	t.broadcastLocked(true)
}

func (t *dtImportTask) OnPlanReady(totalFiles int, totalBytes int64) {
	t.totalFiles.Store(int64(totalFiles))
	t.totalBytes.Store(totalBytes)
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.isTerminal(t.snap.Status) {
		return
	}
	t.applyStart = time.Now()
	t.snap.Status = "applying"
	t.snap.TotalFiles = totalFiles
	t.snap.TotalBytes = totalBytes
	t.snap.DoneFiles = 0
	t.snap.DoneBytes = 0
	t.snap.Percent = 0
	t.snap.BytesPerSec = 0
	t.snap.ElapsedMs = time.Since(t.startedAt).Milliseconds()
	t.broadcastLocked(true)
}

func (t *dtImportTask) OnAdvance(deltaFiles int, deltaBytes int64, module string) {
	df := t.doneFiles.Add(int64(deltaFiles))
	db := t.doneBytes.Add(deltaBytes)
	tf := t.totalFiles.Load()
	tb := t.totalBytes.Load()

	t.mu.Lock()
	defer t.mu.Unlock()
	if t.isTerminal(t.snap.Status) {
		return
	}
	t.snap.Status = "applying"
	if module != "" {
		t.snap.Module = module
	}
	t.snap.DoneFiles = int(df)
	t.snap.DoneBytes = db
	var pct float64
	if tb > 0 {
		pct = float64(db) * 100.0 / float64(tb)
	} else if tf > 0 {
		pct = float64(df) * 100.0 / float64(tf)
	}
	if pct > 98 {
		pct = 98
	}
	if pct < 0 {
		pct = 0
	}
	t.snap.Percent = pct
	if !t.applyStart.IsZero() {
		sec := time.Since(t.applyStart).Seconds()
		if sec >= 0.05 {
			t.snap.BytesPerSec = int64(float64(db) / sec)
		}
	}
	t.snap.ElapsedMs = time.Since(t.startedAt).Milliseconds()
	t.broadcastLocked(false)
}

func (t *dtImportTask) finish(status string, res *dataTransferImportResult, errMsg string) {
	t.mu.Lock()
	t.snap.Status = status
	t.snap.ElapsedMs = time.Since(t.startedAt).Milliseconds()
	if status == "done" {
		t.snap.Percent = 100
		t.snap.DoneFiles = t.snap.TotalFiles
		t.snap.DoneBytes = t.snap.TotalBytes
		t.snap.Result = res
	} else if errMsg != "" {
		t.snap.Error = errMsg
	}
	if t.abandonTimer != nil {
		t.abandonTimer.Stop()
		t.abandonTimer = nil
	}
	t.finishedAt = time.Now()
	t.broadcastLocked(true)
	t.mu.Unlock()
}

func (t *dtImportTask) subscribe() (chan dtImportProgress, dtImportProgress) {
	ch := make(chan dtImportProgress, 8)
	t.mu.Lock()
	defer t.mu.Unlock()
	t.everSubscribed = true
	if t.abandonTimer != nil {
		t.abandonTimer.Stop()
		t.abandonTimer = nil
	}
	t.subs[ch] = struct{}{}
	return ch, t.snap
}

func (t *dtImportTask) unsubscribe(ch chan dtImportProgress) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.subs, ch)
	if len(t.subs) == 0 && t.everSubscribed && !t.isTerminal(t.snap.Status) {
		if t.abandonTimer != nil {
			t.abandonTimer.Stop()
		}
		t.abandonTimer = time.AfterFunc(dtDisconnectGrace, func() {
			t.mu.Lock()
			stillEmpty := len(t.subs) == 0 && !t.isTerminal(t.snap.Status)
			t.mu.Unlock()
			if stillEmpty {
				t.cancelFn()
			}
		})
	}
}

func (m *dtImportManager) pruneLocked() {
	if len(m.tasks) == 0 {
		return
	}
	now := time.Now()
	for id, tk := range m.tasks {
		if tk == m.active {
			continue
		}
		tk.mu.Lock()
		fin := tk.finishedAt
		tk.mu.Unlock()
		if !fin.IsZero() && now.Sub(fin) > dtTaskRetainTTL {
			delete(m.tasks, id)
		}
	}
	for len(m.tasks) > dtTaskMaxRetained {
		var oldestID string
		var oldestAt time.Time
		for id, tk := range m.tasks {
			if tk == m.active {
				continue
			}
			if oldestID == "" || tk.startedAt.Before(oldestAt) {
				oldestID = id
				oldestAt = tk.startedAt
			}
		}
		if oldestID == "" {
			break
		}
		delete(m.tasks, oldestID)
	}
}

func (m *dtImportManager) get(id string) *dtImportTask {
	m.mu.Lock()
	defer m.mu.Unlock()
	if id == "" {
		return m.active
	}
	if m.tasks == nil {
		return nil
	}
	return m.tasks[id]
}

func (a *Server) handleDataTransferImportStart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	req, err := parseImportJSONReq(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if _, _, code, verr := validateImportZipPath(req.Path); verr != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": verr.Error(), "code": code})
		return
	}

	a.dtImport.mu.Lock()
	if a.dtImport.active != nil {
		a.dtImport.mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]string{"error": i18n.TActive(i18n.KeyCoreDtErrImportBusy), "code": "import_busy"})
		return
	}
	a.dtImport.seq++
	taskID := fmt.Sprintf("imp-%d-%d", time.Now().UnixMilli(), a.dtImport.seq)
	ctx, cancel := context.WithCancel(context.Background())
	task := &dtImportTask{
		id:        taskID,
		startedAt: time.Now(),
		ctx:       ctx,
		cancelFn:  cancel,
		doneCh:    make(chan struct{}),
		subs:      make(map[chan dtImportProgress]struct{}),
		snap: dtImportProgress{
			TaskID:  taskID,
			Status:  "preparing",
			Percent: -1,
		},
	}
	if a.dtImport.tasks == nil {
		a.dtImport.tasks = make(map[string]*dtImportTask)
	}
	a.dtImport.active = task
	a.dtImport.tasks[taskID] = task
	a.dtImport.pruneLocked()
	a.dtImport.mu.Unlock()

	go func() {
		defer func() {
			task.cancelFn()
			a.dtImport.mu.Lock()
			if a.dtImport.active == task {
				a.dtImport.active = nil
			}
			a.dtImport.pruneLocked()
			a.dtImport.mu.Unlock()
			close(task.doneCh)
		}()
		res, _, ierr := a.executeDataImport(task.ctx, req, false, task)
		if ierr != nil {
			if errors.Is(ierr, errImportCanceled) || task.ctx.Err() != nil {
				task.finish("canceled", nil, "")
				return
			}
			task.finish("error", nil, ierr.Error())
			return
		}
		task.finish("done", res, "")
	}()

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"taskId": taskID,
	})
}

func (a *Server) handleDataTransferImportProgress(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	taskID := strings.TrimSpace(r.URL.Query().Get("id"))
	task := a.dtImport.get(taskID)
	if task == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": i18n.TActive(i18n.KeyCoreDtErrImportNotFound)})
		return
	}

	flusher, ok := w.(http.Flusher)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	sendEvent := func(ev dtImportProgress) bool {
		b, err := json.Marshal(ev)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "data: %s\n\n", b); err != nil {
			return false
		}
		if ok {
			flusher.Flush()
		}
		return true
	}

	ch, initial := task.subscribe()
	defer task.unsubscribe(ch)

	if !sendEvent(initial) || task.isTerminal(initial.Status) {
		return
	}

	for {
		select {
		case <-r.Context().Done():
			return
		case ev := <-ch:
			if !sendEvent(ev) || task.isTerminal(ev.Status) {
				return
			}
		case <-task.doneCh:
			sendEvent(task.snapshot())
			return
		}
	}
}

func (a *Server) handleDataTransferImportCancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		TaskID string `json:"taskId"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req)
	}
	task := a.dtImport.get(strings.TrimSpace(req.TaskID))
	if task == nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "canceled": false})
		return
	}
	task.cancelFn()
	select {
	case <-task.doneCh:
	case <-time.After(5 * time.Second):
	}
	snap := task.snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"canceled": snap.Status == "canceled",
		"status":   snap.Status,
	})
}
