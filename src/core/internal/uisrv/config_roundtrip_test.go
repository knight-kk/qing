package uisrv

// Config 字段回读的回归测试。
//
// 背景：`saveConfig` 会把 51 个字段全部落盘，但 `loadConfig` 原先只回读 43 个。
// 漏读的 8 个字段里，7 个是用户可设置的（另 1 个 EffectiveTheme 是派生值）。
//
// 漏读的后果（复核实测）：
//
// 写盘带这些键 → 重启后内存全丢（变成零值）→ 再改任何无关设置
// → saveConfig 把磁盘上的值写成零值 → 用户设置永久丢失
//
// 其中 SysProxyWritten 最严重：它是崩溃残留认领的**硬证据**
// （见 Config 里那段「为什么落盘而不是只放内存」），
// 漏读 ⇒ 每次启动后都是空 ⇒ 认领判据①永久失效 ⇒ 只能退化到会误判的启发式（P2-2 失效）。
//
// 本测试钉住「写 → 落盘 → 重启 → 读回」的完整往返。

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestConfigRoundTrip_AllUserSettableFields(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)

	// 给 7 个此前漏读的字段全部赋非零值
	s.cfgMu.Lock()
	s.cfg.BreakpointTimeoutSec = 45
	s.cfg.UILogs = true
	s.cfg.JankLevel = "high"
	s.cfg.StickyCookie = true
	s.cfg.StickyAuth = true
	s.cfg.StickyHosts = "example.com,foo.test"
	s.cfg.SysProxyWritten = "127.0.0.1:9000"
	s.cfg.DesktopID = "dt-0123456789abcdef01234567"
	s.cfg.DesktopMachineHash = "machine-hash-abc123"
	s.cfgMu.Unlock()
	s.saveConfig()

	// 落盘必须真的有这些键
	path := filepath.Join(dir, "config.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读取落盘配置失败：%v", err)
	}
	var probe map[string]json.RawMessage
	if err := json.Unmarshal(data, &probe); err != nil {
		t.Fatalf("落盘 JSON 解析失败：%v\n%s", err, data)
	}
	for _, k := range []string{
		"breakpointTimeoutSec", "uiLogs", "jankLevel",
		"stickyCookie", "stickyAuth", "stickyHosts", "sysProxyWritten",
		"desktopId", "desktopMachineHash",
	} {
		if _, ok := probe[k]; !ok {
			t.Fatalf("落盘配置缺少 %s 键：%s", k, data)
		}
	}

	// 重启（新建 Server 走 loadConfig）后必须全部读回来
	s2 := newConfigServerIn(t, dir)
	s2.cfgMu.Lock()
	got := struct {
		bpTimeout int
		uiLogs    bool
		jank      string
		ck        bool
		auth      bool
		hosts     string
		written   string
		desktopID string
		mHash     string
	}{
		s2.cfg.BreakpointTimeoutSec, s2.cfg.UILogs, s2.cfg.JankLevel,
		s2.cfg.StickyCookie, s2.cfg.StickyAuth, s2.cfg.StickyHosts,
		s2.cfg.SysProxyWritten, s2.cfg.DesktopID, s2.cfg.DesktopMachineHash,
	}
	s2.cfgMu.Unlock()

	if got.bpTimeout != 45 {
		t.Errorf("BreakpointTimeoutSec = %d，want 45（漏读会让超时设置丢失）", got.bpTimeout)
	}
	if !got.uiLogs {
		t.Errorf("UILogs = false，want true（漏读会让界面日志开关丢失）")
	}
	if got.jank != "high" {
		t.Errorf("JankLevel = %q，want \"high\"（漏读会让流畅度档位丢失）", got.jank)
	}
	if !got.ck {
		t.Errorf("StickyCookie = false，want true")
	}
	if !got.auth {
		t.Errorf("StickyAuth = false，want true")
	}
	if got.hosts != "example.com,foo.test" {
		t.Errorf("StickyHosts = %q，want \"example.com,foo.test\"", got.hosts)
	}
	if got.written != "127.0.0.1:9000" {
		t.Errorf("SysProxyWritten = %q，want \"127.0.0.1:9000\"（漏读会让 P2-2 崩溃残留认领永久失效）", got.written)
	}
	if got.desktopID != "dt-0123456789abcdef01234567" {
		t.Errorf("DesktopID = %q，want dt-0123456789abcdef01234567", got.desktopID)
	}
	if got.mHash != "machine-hash-abc123" {
		t.Errorf("DesktopMachineHash = %q，want machine-hash-abc123", got.mHash)
	}
}

// TestConfigRoundTrip_ExplicitFalseNotClobbered 验证「显式 false 不被默认值冲成 true」。
func TestConfigRoundTrip_ExplicitFalseNotClobbered(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)

	// 先全开
	s.cfgMu.Lock()
	s.cfg.UILogs = true
	s.cfg.StickyCookie = true
	s.cfg.StickyAuth = true
	s.cfgMu.Unlock()
	s.saveConfig()

	// 再显式关掉
	s.cfgMu.Lock()
	s.cfg.UILogs = false
	s.cfg.StickyCookie = false
	s.cfg.StickyAuth = false
	s.cfgMu.Unlock()
	s.saveConfig()

	s2 := newConfigServerIn(t, dir)
	s2.cfgMu.Lock()
	uiLogs, ck, auth := s2.cfg.UILogs, s2.cfg.StickyCookie, s2.cfg.StickyAuth
	s2.cfgMu.Unlock()
	if uiLogs || ck || auth {
		t.Fatalf("显式关闭后重启 UILogs=%v StickyCookie=%v StickyAuth=%v，want 全 false（不能把显式 false 当缺省）",
			uiLogs, ck, auth)
	}
}

// TestConfigRoundTrip_ZeroValuesKept 验证「显式 0 / 空串也是合法值」。
func TestConfigRoundTrip_ZeroValuesKept(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)

	s.cfgMu.Lock()
	s.cfg.BreakpointTimeoutSec = 0
	s.cfg.JankLevel = ""
	s.cfg.StickyHosts = ""
	s.cfg.SysProxyWritten = "" // 空 = 不认为持有代理，是合法状态
	s.cfgMu.Unlock()
	s.saveConfig()

	// 手写一个「明确带这些键且为零值」的配置，模拟「用户显式设成 0/空」
	path := filepath.Join(dir, "config.json")
	raw := `{"proxyType":"http","listenIP":"127.0.0.1","port":9000,"theme":"dark",` +
		`"breakpointTimeoutSec":0,"jankLevel":"","stickyHosts":"","sysProxyWritten":""}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatalf("写配置失败：%v", err)
	}

	s2 := newConfigServerIn(t, dir)
	s2.cfgMu.Lock()
	bp, jank, hosts, written := s2.cfg.BreakpointTimeoutSec, s2.cfg.JankLevel,
		s2.cfg.StickyHosts, s2.cfg.SysProxyWritten
	s2.cfgMu.Unlock()
	if bp != 0 || jank != "" || hosts != "" || written != "" {
		t.Fatalf("显式零值未被正确读回：bp=%d jank=%q hosts=%q written=%q", bp, jank, hosts, written)
	}
}

// TestConfigRoundTrip_NewUIBetaPersistenceAndAPI 验证 NewUIBeta 的持久化、显式 false 保留、
// 局部 POST 不被冲掉，以及 GET/POST /api/proxy/config 广播 config_changed(domain="config")。
func TestConfigRoundTrip_NewUIBetaPersistenceAndAPI(t *testing.T) {
	dir := t.TempDir()
	s := newConfigServerIn(t, dir)

	// 1. 默认应为 false，且 JSON 恒带 newUiBeta 键（无 omitempty）
	req := httptest.NewRequest(http.MethodGet, "/api/proxy/config", nil)
	req.RemoteAddr = "127.0.0.1:1234"
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/proxy/config = %d, want 200", rec.Code)
	}
	var initialProbe map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &initialProbe); err != nil {
		t.Fatalf("解析 GET /api/proxy/config 失败: %v", err)
	}
	if raw, ok := initialProbe["newUiBeta"]; !ok || string(raw) != "false" {
		t.Fatalf("默认 GET /api/proxy/config newUiBeta = %q (present=%v), want false", string(raw), ok)
	}

	// 2. POST 开启 newUiBeta 应广播 domain="config" 并落盘
	sub := s.subscribeConfigChanged()
	defer s.unsubscribeConfigChanged(sub)

	postConfig := func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/proxy/config", bytes.NewBufferString(body))
		r.RemoteAddr = "127.0.0.1:1234"
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}

	w := postConfig(`{"newUiBeta":true}`)
	if w.Code != http.StatusOK {
		t.Fatalf("POST newUiBeta=true = %d: %s", w.Code, w.Body.String())
	}
	select {
	case ev := <-sub:
		if ev.Type != "config_changed" || ev.Domain != "config" || ev.Rev <= 0 {
			t.Fatalf("unexpected event: %+v", ev)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("POST newUiBeta=true 未触发 domain=config 的 config_changed 广播")
	}

	// 3. 局部 POST 其他字段不得将 newUiBeta 冲回 false
	w2 := postConfig(`{"theme":"light"}`)
	if w2.Code != http.StatusOK {
		t.Fatalf("partial POST = %d: %s", w2.Code, w2.Body.String())
	}
	s.cfgMu.Lock()
	betaAfterPartial := s.cfg.NewUIBeta
	s.cfgMu.Unlock()
	if !betaAfterPartial {
		t.Fatal("局部 POST 其他字段将 NewUIBeta 冲成了 false")
	}

	// 4. 同步落盘并模拟重启回读
	s.saveConfigSync()
	s2 := newConfigServerIn(t, dir)
	s2.cfgMu.Lock()
	betaReloaded := s2.cfg.NewUIBeta
	s2.cfgMu.Unlock()
	if !betaReloaded {
		t.Fatal("重启回读后 NewUIBeta 应为 true")
	}

	// 5. 显式关闭后落盘并重启回读
	w3 := postConfig(`{"newUiBeta":false}`)
	if w3.Code != http.StatusOK {
		t.Fatalf("POST newUiBeta=false = %d: %s", w3.Code, w3.Body.String())
	}
	s.saveConfigSync()
	data, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatalf("读取 config.json 失败: %v", err)
	}
	var diskProbe map[string]json.RawMessage
	if err := json.Unmarshal(data, &diskProbe); err != nil {
		t.Fatalf("解析 config.json 失败: %v", err)
	}
	if raw, ok := diskProbe["newUiBeta"]; !ok || string(raw) != "false" {
		t.Fatalf("落盘 config.json newUiBeta = %q (present=%v), want explicit false", string(raw), ok)
	}
	s3 := newConfigServerIn(t, dir)
	s3.cfgMu.Lock()
	betaOff := s3.cfg.NewUIBeta
	s3.cfgMu.Unlock()
	if betaOff {
		t.Fatal("显式关闭后重启回读 NewUIBeta 应为 false")
	}
}
