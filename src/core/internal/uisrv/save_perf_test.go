package uisrv

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"qing/core/internal/atomicfile"
	"qing/core/internal/proxy"
)

func postJSON(t *testing.T, handler http.Handler, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal %s: %v", path, err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
	req.RemoteAddr = "127.0.0.1:23456"
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestSaveHotPath_RuleUpsertAndMutex(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)
	h := s.Handler()

	// 配置互斥文件夹
	s.srv.SetRewriteConfig(&proxy.RewriteConfig{
		Enabled:      true,
		Folders:      []string{"env"},
		MutexFolders: []string{"env"},
	})

	// 1. 新增第一条启用规则
	rec1 := postJSON(t, h, "/api/rules/upsert", map[string]any{
		"rule": map[string]any{
			"id":         "r-1",
			"name":       "Prod",
			"enabled":    true,
			"kind":       "response",
			"type":       "replaceResponse",
			"urlPattern": "https://api.example.com/v1",
			"folder":     "env",
			"bodyOn":     true,
			"bodyValue":  `{"env":"prod"}`,
		},
	})
	if rec1.Code != 200 {
		t.Fatalf("upsert r-1 status=%d body=%s", rec1.Code, rec1.Body.String())
	}

	// 2. 同互斥夹新增第二条启用规则，第一条应被自动静音且返回 autoMuted=1
	rec2 := postJSON(t, h, "/api/rules/upsert", map[string]any{
		"rule": map[string]any{
			"id":         "r-2",
			"name":       "Stage",
			"enabled":    true,
			"kind":       "response",
			"type":       "replaceResponse",
			"urlPattern": "https://api.example.com/v1",
			"folder":     "env",
			"bodyOn":     true,
			"bodyValue":  `{"env":"stage"}`,
		},
	})
	if rec2.Code != 200 {
		t.Fatalf("upsert r-2 status=%d body=%s", rec2.Code, rec2.Body.String())
	}
	var out2 struct {
		OK        bool        `json:"ok"`
		AutoMuted int         `json:"autoMuted"`
		Rule      *proxy.Rule `json:"rule"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &out2); err != nil {
		t.Fatalf("decode rec2: %v", err)
	}
	if !out2.OK || out2.AutoMuted != 1 || out2.Rule == nil || out2.Rule.ID != "r-2" {
		t.Fatalf("unexpected upsert resp: %+v", out2)
	}

	// 3. 非法 filter 应直接 400 拒绝且不修改内存规则数量
	recBad := postJSON(t, h, "/api/rules/upsert", map[string]any{
		"rule": map[string]any{
			"id":      "r-bad",
			"enabled": true,
			"filter":  "unknown_field == 123 && (",
		},
	})
	if recBad.Code != 400 {
		t.Fatalf("invalid filter expected 400, got %d body=%s", recBad.Code, recBad.Body.String())
	}
	if got := len(s.srv.Rules()); got != 2 {
		t.Fatalf("rules count = %d, want 2", got)
	}
}

func TestSaveHotPath_BreakpointUpsert(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)
	h := s.Handler()

	rec := postJSON(t, h, "/api/breakpoints/upsert", map[string]any{
		"item": map[string]any{
			"id":         "bp-1",
			"name":       "Login",
			"enabled":    true,
			"urlPattern": "https://example.com/login",
			"onRequest":  true,
			"folder":     "auth",
		},
	})
	if rec.Code != 200 {
		t.Fatalf("upsert bp-1 status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 更新同一条
	recUpd := postJSON(t, h, "/api/breakpoints/upsert", map[string]any{
		"prevId": "bp-1",
		"item": map[string]any{
			"id":         "bp-1",
			"name":       "Login V2",
			"enabled":    true,
			"urlPattern": "https://example.com/login/v2",
			"onRequest":  true,
			"onResponse": true,
			"folder":     "auth",
		},
	})
	if recUpd.Code != 200 {
		t.Fatalf("update bp-1 status=%d body=%s", recUpd.Code, recUpd.Body.String())
	}
	st := s.srv.Breakpoints()
	if len(st.Items) != 1 || st.Items[0].Name != "Login V2" || !st.Items[0].OnResponse {
		t.Fatalf("unexpected breakpoints store: %+v", st.Items)
	}
}

func TestSaveHotPath_InterceptorUpsertWithScriptFile(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)
	h := s.Handler()

	scriptCode := "def request(flow):\n    flow.request.headers['X-Test'] = '1'\n"
	rec := postJSON(t, h, "/api/interceptors/upsert", map[string]any{
		"item": map[string]any{
			"id":      "sc-1",
			"kind":    "script",
			"enabled": true,
			"name":    "Inject Header",
			"url":     "https://api.example.com/*",
			"script":  "sc_1.py",
			"runtime": "python",
			"phase":   "both",
		},
		"scriptFile":    "sc_1.py",
		"scriptContent": scriptCode,
	})
	if rec.Code != 200 {
		t.Fatalf("upsert script status=%d body=%s", rec.Code, rec.Body.String())
	}
	var out struct {
		OK         bool           `json:"ok"`
		ScriptPath string         `json:"scriptPath"`
		Item       *proxy.ExtRule `json:"item"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !out.OK || out.Item == nil || out.Item.ID != "sc-1" || out.ScriptPath == "" {
		t.Fatalf("unexpected resp: %+v", out)
	}
	raw, err := os.ReadFile(out.ScriptPath)
	if err != nil || string(raw) != scriptCode {
		t.Fatalf("script file content mismatch: err=%v got=%q", err, string(raw))
	}
}

func TestSaveHotPath_AIConfigUpsertPreservesOtherKeys(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)
	h := s.Handler()

	// 先创建两个 profile
	r1 := postJSON(t, h, "/api/ai/config", map[string]any{
		"upsertProfile": map[string]any{
			"id":      "p1",
			"name":    "Provider A",
			"baseUrl": "https://a.example.com/v1",
			"model":   "m-a",
			"models":  []string{"m-a", "m-a2"},
			"apiKey":  "sk-secret-a",
		},
	})
	if r1.Code != 200 {
		t.Fatalf("upsert p1 status=%d body=%s", r1.Code, r1.Body.String())
	}
	r2 := postJSON(t, h, "/api/ai/config", map[string]any{
		"upsertProfile": map[string]any{
			"id":      "p2",
			"name":    "Provider B",
			"baseUrl": "https://b.example.com/v1",
			"model":   "m-b",
			"apiKey":  "sk-secret-b",
		},
	})
	if r2.Code != 200 {
		t.Fatalf("upsert p2 status=%d body=%s", r2.Code, r2.Body.String())
	}
	// 仅更新 p2 名称，不传 apiKey，且不碰 p1
	r3 := postJSON(t, h, "/api/ai/config", map[string]any{
		"upsertProfile": map[string]any{
			"id":      "p2",
			"name":    "Provider B Edited",
			"baseUrl": "https://b.example.com/v1",
			"model":   "m-b",
		},
	})
	if r3.Code != 200 {
		t.Fatalf("update p2 status=%d body=%s", r3.Code, r3.Body.String())
	}
	k1, err1 := s.aiStore.ResolveKey("p1")
	k2, err2 := s.aiStore.ResolveKey("p2")
	if err1 != nil || k1 != "sk-secret-a" {
		t.Fatalf("p1 key lost: %q err=%v", k1, err1)
	}
	if err2 != nil || k2 != "sk-secret-b" {
		t.Fatalf("p2 key lost: %q err=%v", k2, err2)
	}
}

func TestSaveHotPath_ProtoRulesOnlySkipsRecompileAndInlinesTree(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)
	h := s.Handler()

	inlineProto := `syntax = "proto3";
package demo;
message PingReq { string msg = 1; }
message PingResp { string reply = 1; }
service Echo { rpc Ping(PingReq) returns (PingResp); }
`
	cfg := proxy.ProtoSchemaConfig{
		Inline: []proxy.InlineProto{{Name: "echo.proto", Content: inlineProto}},
		Rules:  []proxy.ProtoMatchRule{{ID: "r1", Enabled: true, PathPattern: "/demo.Echo/Ping", ReqMessage: "demo.PingReq"}},
	}
	rec1 := postJSON(t, h, "/api/proto/config", cfg)
	if rec1.Code != 200 {
		t.Fatalf("proto save 1 status=%d body=%s", rec1.Code, rec1.Body.String())
	}
	var out1 map[string]any
	if err := json.Unmarshal(rec1.Body.Bytes(), &out1); err != nil {
		t.Fatalf("decode rec1: %v", err)
	}
	if out1["tree"] == nil {
		t.Fatalf("expected inline tree in POST /api/proto/config response")
	}
	c1 := s.srv.ProtoRegistry().CompileCount()
	if c1 == 0 {
		t.Fatalf("expected initial compile count > 0")
	}

	// 仅修改 rules，源码未变 -> CompileCount 必须不增加
	cfg.Rules = append(cfg.Rules, proxy.ProtoMatchRule{
		ID: "r2", Enabled: true, HostPattern: "*.demo.local", RespMessage: "demo.PingResp",
	})
	rec2 := postJSON(t, h, "/api/proto/config", cfg)
	if rec2.Code != 200 {
		t.Fatalf("proto save 2 status=%d body=%s", rec2.Code, rec2.Body.String())
	}
	c2 := s.srv.ProtoRegistry().CompileCount()
	if c2 != c1 {
		t.Fatalf("rules-only update triggered recompile: before=%d after=%d", c1, c2)
	}
	if got := len(s.srv.ProtoRegistry().Config().Rules); got != 2 {
		t.Fatalf("rules count = %d, want 2", got)
	}
}

func TestSaveHotPath_AsyncPersistLatencyAndShutdownFlush(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)
	h := s.Handler()

	atomicfile.EnableAsyncPersist(150 * time.Millisecond)
	defer atomicfile.DisableAsyncPersist()

	const n = 20
	latencies := make([]time.Duration, 0, n)
	for i := 0; i < n; i++ {
		t0 := time.Now()
		rec := postJSON(t, h, "/api/rules/upsert", map[string]any{
			"rule": map[string]any{
				"id":         fmt.Sprintf("perf-%d", i),
				"name":       fmt.Sprintf("Rule %d", i),
				"enabled":    true,
				"kind":       "response",
				"type":       "replaceResponse",
				"urlPattern": fmt.Sprintf("https://example.com/api/%d", i),
				"bodyOn":     true,
				"bodyValue":  strings.Repeat("x", 1024),
			},
		})
		latencies = append(latencies, time.Since(t0))
		if rec.Code != 200 {
			t.Fatalf("iter %d status=%d body=%s", i, rec.Code, rec.Body.String())
		}
	}
	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	p95 := latencies[(n*95)/100]
	t.Logf("async upsert hot-path latency: min=%v median=%v p95=%v max=%v", latencies[0], latencies[n/2], p95, latencies[n-1])
	if p95 > 25*time.Millisecond {
		t.Fatalf("save hot-path P95 too slow: %v (want <= 25ms)", p95)
	}

	// 调用 FlushAll 后验证最后一条规则完整落盘
	if err := atomicfile.FlushAll(); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	rulesPath := filepath.Join(dir, "rules.json")
	raw, err := os.ReadFile(rulesPath)
	if err != nil {
		t.Fatalf("ReadFile rules.json after FlushAll: %v", err)
	}
	var saved []*proxy.Rule
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatalf("unmarshal rules.json: %v", err)
	}
	if len(saved) != n {
		t.Fatalf("persisted rules count = %d, want %d", len(saved), n)
	}
}
