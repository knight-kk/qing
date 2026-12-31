package uisrv

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"qing/core/internal/history"
	"qing/core/internal/proxy"

	"golang.org/x/text/encoding/simplifiedchinese"
)

func TestLiteFlowDetail_HybridInlineAndStrip(t *testing.T) {
	pngMagic := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}
	bigJSON := `{"data":"` + strings.Repeat("a", liteInlineMaxBytes+128) + `"}`
	cases := []struct {
		name           string
		flow           *proxy.Flow
		wantReqS       string
		wantRespS      string
		wantReqL       bool
		wantRespL      bool
		wantReqInline  bool
		wantRespInline bool
	}{
		{
			name: "small_utf8_json_inlined",
			flow: &proxy.Flow{
				ID:          "f-1",
				ReqHeaders:  [][2]string{{"Content-Type", "application/json"}},
				ReqBody:     `{"a":1}`,
				RespHeaders: [][2]string{{"Content-Type", "text/plain"}},
				RespBody:    `{"ok":true}`,
			},
			wantReqS:       "json",
			wantRespS:      "json",
			wantReqL:       false,
			wantRespL:      false,
			wantReqInline:  true,
			wantRespInline: true,
		},
		{
			name: "html_and_svg_inlined_within_64k",
			flow: &proxy.Flow{
				ID:          "f-2",
				ReqHeaders:  [][2]string{{"Content-Type", "text/plain"}},
				ReqBody:     "<!DOCTYPE html><html></html>",
				RespHeaders: [][2]string{{"Content-Type", "image/svg+xml"}},
				RespBody:    "<svg></svg>",
			},
			wantReqS:       "html",
			wantRespS:      "svg",
			wantReqL:       false,
			wantRespL:      false,
			wantReqInline:  true,
			wantRespInline: true,
		},
		{
			name: "form_inlined_image_b64_stripped",
			flow: &proxy.Flow{
				ID:             "f-3",
				ReqHeaders:     [][2]string{{"Content-Type", "text/plain"}},
				ReqBody:        "foo=1&bar=2",
				RespHeaders:    [][2]string{{"Content-Type", "application/octet-stream"}},
				RespBodyBase64: base64.StdEncoding.EncodeToString(pngMagic),
			},
			wantReqS:       "form",
			wantRespS:      "image",
			wantReqL:       false,
			wantRespL:      true,
			wantReqInline:  true,
			wantRespInline: false,
		},
		{
			name: "over_64k_json_stripped",
			flow: &proxy.Flow{
				ID:          "f-big",
				ReqHeaders:  [][2]string{{"Content-Type", "application/json"}},
				ReqBody:     bigJSON,
				RespHeaders: [][2]string{{"Content-Type", "application/json"}},
				RespBody:    bigJSON,
			},
			wantReqS:       "json",
			wantRespS:      "json",
			wantReqL:       true,
			wantRespL:      true,
			wantReqInline:  false,
			wantRespInline: false,
		},
		{
			name: "multipart_and_binary_stripped_even_small",
			flow: &proxy.Flow{
				ID:            "f-mp",
				ReqHeaders:    [][2]string{{"Content-Type", "multipart/form-data; boundary=abc"}},
				ReqBody:       "--abc\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\n1\r\n--abc--",
				ReqBodyBase64: base64.StdEncoding.EncodeToString([]byte("raw-mp")),
				RespHeaders:   [][2]string{{"Content-Type", "application/protobuf"}},
				RespBody:      "\x08\x96\x01",
			},
			wantReqL:       true,
			wantRespL:      true,
			wantReqInline:  false,
			wantRespInline: false,
		},
		{
			name: "empty_bodies_stay_non_lite",
			flow: &proxy.Flow{
				ID:          "f-4",
				ReqHeaders:  [][2]string{{"Host", "example.com"}},
				RespHeaders: [][2]string{{"Server", "test"}},
			},
			wantReqL:  false,
			wantRespL: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			origReq := tc.flow.ReqBody
			origResp := tc.flow.RespBody
			lite := liteFlowDetail(tc.flow)

			if tc.flow.ReqBody != origReq || tc.flow.RespBody != origResp {
				t.Fatalf("liteFlowDetail mutated original flow")
			}
			if lite.ReqBodyBase64 != "" || lite.ReqBodyRawB64 != "" || lite.RespBodyBase64 != "" {
				t.Fatalf("base64 fields should always be stripped: %+v", lite)
			}
			if tc.wantReqInline && lite.ReqBody != origReq {
				t.Fatalf("expected request body inlined, got %q", lite.ReqBody)
			}
			if !tc.wantReqInline && lite.ReqBody != "" {
				t.Fatalf("request body should be stripped, got len=%d", len(lite.ReqBody))
			}
			if tc.wantRespInline && lite.RespBody != origResp {
				t.Fatalf("expected response body inlined, got %q", lite.RespBody)
			}
			if !tc.wantRespInline && lite.RespBody != "" {
				t.Fatalf("response body should be stripped, got len=%d", len(lite.RespBody))
			}
			if lite.ReqBodyLite != tc.wantReqL || lite.RespBodyLite != tc.wantRespL {
				t.Fatalf("lite flags = (%v,%v), want (%v,%v)", lite.ReqBodyLite, lite.RespBodyLite, tc.wantReqL, tc.wantRespL)
			}
			if tc.wantReqS != "" && lite.ReqBodySniff != tc.wantReqS {
				t.Fatalf("req sniff = %q, want %q", lite.ReqBodySniff, tc.wantReqS)
			}
			if tc.wantRespS != "" && lite.RespBodySniff != tc.wantRespS {
				t.Fatalf("resp sniff = %q, want %q", lite.RespBodySniff, tc.wantRespS)
			}
		})
	}
}

func TestLiteFlowDetail_BreakpointSnapshotsAndDecoded(t *testing.T) {
	origBody := `{"from":"upstream"}`
	draftBody := `{"from":"draft"}`
	f := &proxy.Flow{
		ID:          "bp-1",
		URL:         "https://example.com/api",
		Path:        "/api",
		RespHeaders: [][2]string{{"Content-Type", "application/json"}},
		RespBody:    `{"from":"final"}`,
		RespOrig: &proxy.RespSnapshot{
			StatusCode:  200,
			Headers:     [][2]string{{"Content-Type", "application/json"}},
			Body:        origBody,
			ContentType: "application/json",
		},
		RespDraft: &proxy.RespSnapshot{
			StatusCode:  201,
			Headers:     [][2]string{{"Content-Type", "application/json"}},
			Body:        draftBody,
			ContentType: "application/json",
		},
	}

	lite := liteFlowDetail(f)
	if lite.RespOrig == nil || !lite.RespOrig.BodyLite || lite.RespOrig.Body != "" || lite.RespOrig.BodySniff != "json" {
		t.Fatalf("unexpected lite RespOrig: %+v", lite.RespOrig)
	}
	if lite.RespDraft == nil || !lite.RespDraft.BodyLite || lite.RespDraft.Body != "" || lite.RespDraft.BodySniff != "json" {
		t.Fatalf("unexpected lite RespDraft: %+v", lite.RespDraft)
	}
	if f.RespOrig.Body != origBody || f.RespDraft.Body != draftBody {
		t.Fatalf("liteFlowDetail mutated original snapshots")
	}

	for _, tc := range []struct {
		name string
		snap *proxy.RespSnapshot
		want string
	}{
		{"orig", f.RespOrig, origBody},
		{"draft", f.RespDraft, draftBody},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/api/flow/bp-1/body/decoded?side="+tc.name, nil)
			serveRespSnapshotDecoded(rec, req, tc.snap, "", f.URL, f.Path)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
			}
			if rec.Body.String() != tc.want {
				t.Fatalf("body = %q, want %q", rec.Body.String(), tc.want)
			}
		})
	}
}

func TestHistoryFlowLite_SkipsFlowJSONWhenSummarySufficient(t *testing.T) {
	dir := t.TempDir()
	hs := history.New(dir)
	f := &proxy.Flow{
		ID:           "hf-1",
		Method:       http.MethodPost,
		URL:          "https://example.com/item",
		Path:         "/item",
		ReqHeaders:   [][2]string{{"Content-Type", "application/json"}, {"Cookie", "sid=abc"}},
		ReqBody:      `{"req":true}`,
		RespHeaders:  [][2]string{{"Content-Type", "application/json"}, {"Server", "qing-test"}},
		RespBody:     `{"resp":true}`,
		ReqBodySize:  len(`{"req":true}`),
		RespBodySize: len(`{"resp":true}`),
		StatusCode:   200,
	}
	b, _, err := hs.Save(history.SaveInput{
		Reason: "test",
		Flows:  []history.FlowInput{{Flow: f}},
	})
	if err != nil {
		t.Fatalf("history.Save: %v", err)
	}

	// 删除 flow.json，验证 FlowLite 直接从批次索引 ArchiveSummary 零读盘返回完整头与轻元信息。
	flowJSON := filepath.Join(dir, "batches", b.ID, "flows", f.ID, "flow.json")
	if err := os.Remove(flowJSON); err != nil {
		t.Fatalf("remove flow.json: %v", err)
	}

	got, err := hs.FlowLite(b.ID, f.ID)
	if err != nil {
		t.Fatalf("FlowLite failed after removing flow.json: %v", err)
	}
	if len(got.ReqHeaders) != 2 || len(got.RespHeaders) != 2 {
		t.Fatalf("FlowLite missing headers: req=%+v resp=%+v", got.ReqHeaders, got.RespHeaders)
	}
	lite := liteFlowDetailStripOnly(got)
	if !lite.ReqBodyLite || !lite.RespBodyLite || lite.ReqBody != "" || lite.RespBody != "" {
		t.Fatalf("unexpected lite flow: %+v", lite)
	}
	if lite.ReqBodySniff != "json" || lite.RespBodySniff != "json" {
		t.Fatalf("unexpected sniff: req=%q resp=%q", lite.ReqBodySniff, lite.RespBodySniff)
	}
}

func TestImportTabFlowLite_HybridInlineAndOversizeStrip(t *testing.T) {
	srv := newTestServerWithProxy(t)
	if srv.importTabs == nil {
		t.Skip("importTabs store not initialized in test server")
	}
	bigVal := strings.Repeat("x", liteInlineMaxBytes+512)
	har := `{"log":{"version":"1.2","entries":[{"request":{"method":"GET","url":"https://example.com/hello","headers":[]},"response":{"status":200,"statusText":"OK","headers":[{"name":"Content-Type","value":"application/json"}],"content":{"mimeType":"application/json","text":"{\"msg\":\"hi\"}"}}},{"request":{"method":"GET","url":"https://example.com/big","headers":[]},"response":{"status":200,"statusText":"OK","headers":[{"name":"Content-Type","value":"application/json"}],"content":{"mimeType":"application/json","text":"{\"big\":\"` + bigVal + `\"}"}}}]}}`
	tab, err := srv.importTabs.OpenMemory(har, "test.har", "har")
	if err != nil {
		t.Fatalf("OpenMemory import tab: %v", err)
	}
	if len(tab.Flows) < 2 {
		t.Fatalf("import tab has insufficient flows: %d", len(tab.Flows))
	}

	// 小文本（≤64KB）随 ?lite=1 内联直出
	fidSmall := tab.Flows[0].ID
	recSmall := httptest.NewRecorder()
	reqSmall := httptest.NewRequest(http.MethodGet, "/api/import-tabs/"+tab.ID+"/flow/"+fidSmall+"?lite=1", nil)
	srv.handleImportTabFlow(recSmall, reqSmall, tab.ID, fidSmall)
	if recSmall.Code != http.StatusOK {
		t.Fatalf("small status = %d, want 200", recSmall.Code)
	}
	var gotSmall proxy.Flow
	if err := json.Unmarshal(recSmall.Body.Bytes(), &gotSmall); err != nil {
		t.Fatalf("unmarshal small: %v", err)
	}
	if gotSmall.RespBodyLite || gotSmall.RespBody != `{"msg":"hi"}` || gotSmall.RespBodySniff != "json" {
		t.Fatalf("expected small import tab body inlined: %+v", gotSmall)
	}

	// 超 64KB 正文仍剥离，且 /body/decoded 与 ?maxBytes= 均可用
	fidBig := tab.Flows[1].ID
	recBig := httptest.NewRecorder()
	reqBig := httptest.NewRequest(http.MethodGet, "/api/import-tabs/"+tab.ID+"/flow/"+fidBig+"?lite=1", nil)
	srv.handleImportTabFlow(recBig, reqBig, tab.ID, fidBig)
	if recBig.Code != http.StatusOK {
		t.Fatalf("big status = %d, want 200", recBig.Code)
	}
	var gotBig proxy.Flow
	if err := json.Unmarshal(recBig.Body.Bytes(), &gotBig); err != nil {
		t.Fatalf("unmarshal big: %v", err)
	}
	if !gotBig.RespBodyLite || gotBig.RespBody != "" || gotBig.RespBodySniff != "json" {
		t.Fatalf("expected big import tab body stripped: %+v", gotBig)
	}

	recPrev := httptest.NewRecorder()
	reqPrev := httptest.NewRequest(http.MethodGet, "/api/import-tabs/"+tab.ID+"/flow/"+fidBig+"/body/decoded?maxBytes=1024", nil)
	srv.handleImportTabBodyDecoded(recPrev, reqPrev, tab.ID, fidBig)
	if recPrev.Code != http.StatusOK {
		t.Fatalf("preview status = %d, want 200", recPrev.Code)
	}
	if recPrev.Header().Get("X-Qing-Body-Preview") != "1" || len(recPrev.Body.Bytes()) != 1024 {
		t.Fatalf("unexpected preview response: hdr=%q len=%d", recPrev.Header().Get("X-Qing-Body-Preview"), len(recPrev.Body.Bytes()))
	}
}

func TestSniffLiteBodySample_UTF8BoundaryAndCharsetsAndOctet(t *testing.T) {
	// 1. 超过 512 字节且第 512 字节落在中文字符中间的 JSON 不应误判为 binary
	cnJSON := `{"msg":"` + strings.Repeat("极兔速递", 200) + `"}`
	if got := sniffLiteBodySample("application/json; charset=utf-8", []byte(cnJSON)); got != "json" {
		t.Fatalf("512B UTF-8 截断 JSON 误判为 %q，期望 json", got)
	}

	// 2. image/svg+xml 返回 svg 而非 binary
	if got := sniffLiteBodySample("image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`)); got != "svg" {
		t.Fatalf("image/svg+xml 误判为 %q，期望 svg", got)
	}

	// 3. application/octet-stream 承载可读文本/JSON 时应嗅探出 json / text，承载真二进制时返回 binary
	if got := sniffLiteBodySample("application/octet-stream", []byte(`{"ok":true,"name":"中文"}`)); got != "json" {
		t.Fatalf("octet-stream JSON 误判为 %q，期望 json", got)
	}
	if got := sniffLiteBodySample("application/octet-stream", []byte("plain readable log line 中文")); got != "text" {
		t.Fatalf("octet-stream 纯文本误判为 %q，期望 text", got)
	}
	if got := sniffLiteBodySample("application/octet-stream", []byte{0x00, 0x01, 0x02, 0x03, 0xff}); got != "binary" {
		t.Fatalf("octet-stream 二进制误判为 %q，期望 binary", got)
	}

	// 4. 显式 charset=gbk 声明的 JSON / HTML 不应被 UTF-8 校验误判为 binary
	gbkJSON, err := simplifiedchinese.GBK.NewEncoder().Bytes([]byte(`{"msg":"中文测试"}`))
	if err != nil {
		t.Fatalf("encode gbk json: %v", err)
	}
	if got := sniffLiteBodySample("application/json; charset=gbk", gbkJSON); got != "json" {
		t.Fatalf("gbk JSON 误判为 %q，期望 json", got)
	}
	gbkHTML, err := simplifiedchinese.GBK.NewEncoder().Bytes([]byte(`<html><body>中文页面</body></html>`))
	if err != nil {
		t.Fatalf("encode gbk html: %v", err)
	}
	if got := sniffLiteBodySample("text/html; charset=gbk", gbkHTML); got != "html" {
		t.Fatalf("gbk HTML 误判为 %q，期望 html", got)
	}
}

func TestSniffSpooledOctetStreams(t *testing.T) {
	s, srv, _ := newTestUISrvWithHistory(t)
	srv.SetBodySpool(filepath.Join(t.TempDir(), "spool"), true, 64<<20, 256<<20)
	go func() { _ = srv.Start() }()
	defer srv.Shutdown()

	for i := 0; i < 40; i++ {
		if tc, err := net.DialTimeout("tcp", srv.Addr, 100*time.Millisecond); err == nil {
			_ = tc.Close()
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		switch r.URL.Path {
		case "/oct-json":
			_, _ = w.Write([]byte(`{"id":1,"msg":"极兔"}`))
		case "/oct-text":
			_, _ = w.Write([]byte("hello world 中文正文"))
		case "/oct-png":
			_, _ = w.Write([]byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00})
		}
	}))
	defer ts.Close()

	proxyURL, _ := url.Parse("http://" + srv.Addr)
	pcli := &http.Client{
		Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)},
		Timeout:   10 * time.Second,
	}

	cases := []struct {
		path string
		want string
	}{
		{"/oct-json", "json"},
		{"/oct-text", "text"},
		{"/oct-png", "image"},
	}
	for _, tc := range cases {
		t.Run(strings.TrimPrefix(tc.path, "/"), func(t *testing.T) {
			resp, err := pcli.Get(ts.URL + tc.path)
			if err != nil {
				t.Fatalf("proxy get %s: %v", tc.path, err)
			}
			_, _ = io.ReadAll(resp.Body)
			_ = resp.Body.Close()

			var fl *proxy.Flow
			for i := 0; i < 40; i++ {
				for _, cand := range srv.Flows() {
					if cand != nil && strings.HasSuffix(cand.Path, tc.path) {
						fl = cand
						break
					}
				}
				if fl != nil {
					break
				}
				time.Sleep(25 * time.Millisecond)
			}
			if fl == nil {
				t.Fatalf("未捕获到 %s", tc.path)
			}
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/api/flow/"+fl.ID+"?lite=1", nil)
			s.handleFlowDetail(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("detail status = %d, want 200", rec.Code)
			}
			var got proxy.Flow
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatalf("unmarshal detail: %v", err)
			}
			if got.RespBodySniff != tc.want {
				t.Fatalf("spooled octet-stream %s sniff = %q, want %q", tc.path, got.RespBodySniff, tc.want)
			}
		})
	}
}

func TestLiteFlowDetail_NoFalseLiteWithoutReadableBody(t *testing.T) {
	cases := []struct {
		name string
		flow *proxy.Flow
	}{
		{
			name: "websocket_101_frame_bytes",
			flow: &proxy.Flow{
				ID:           "ws-1",
				Method:       http.MethodGet,
				StatusCode:   101,
				IsWebSocket:  true,
				ReqBodySize:  12,
				RespBodySize: 2,
				RespSize:     2,
			},
		},
		{
			name: "tunnel_without_spool_or_memory",
			flow: &proxy.Flow{
				ID:           "tun-1",
				Method:       http.MethodConnect,
				StatusCode:   200,
				Tunnel:       true,
				ReqBodySize:  128,
				RespBodySize: 512,
			},
		},
		{
			name: "omitted_binary_type",
			flow: &proxy.Flow{
				ID:              "omit-bin",
				Method:          http.MethodGet,
				StatusCode:      200,
				RespContentType: "application/octet-stream",
				RespBodySize:    4096,
				RespBodyOmitted: "binary_type",
			},
		},
		{
			name: "omitted_too_large",
			flow: &proxy.Flow{
				ID:              "omit-big",
				Method:          http.MethodGet,
				StatusCode:      200,
				RespBodySize:    16 * 1024 * 1024,
				RespBodyOmitted: "too_large",
			},
		},
		{
			name: "omitted_spool_evicted_and_failed",
			flow: &proxy.Flow{
				ID:              "omit-evict",
				Method:          http.MethodPost,
				StatusCode:      200,
				ReqBodySize:     2048,
				ReqBodyOmitted:  "spool_evicted",
				RespBodySize:    8192,
				RespBodyOmitted: "spool_failed",
				RespOrig:        &proxy.RespSnapshot{StatusCode: 200, BodySize: 1024, BodyOmitted: "spool_evicted"},
				RespDraft:       &proxy.RespSnapshot{StatusCode: 200, BodySize: 2048, BodyOmitted: "spool_failed"},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for _, allowInline := range []bool{true, false} {
				lite := liteFlowDetailWithOptions(tc.flow, allowInline)
				if lite.ReqBodyLite || lite.RespBodyLite || lite.BodyLite {
					t.Fatalf("allowInline=%v unexpected lite flags: req=%v resp=%v body=%v", allowInline, lite.ReqBodyLite, lite.RespBodyLite, lite.BodyLite)
				}
				if lite.RespOrig != nil && lite.RespOrig.BodyLite {
					t.Fatalf("allowInline=%v unexpected RespOrig.BodyLite=true", allowInline)
				}
				if lite.RespDraft != nil && lite.RespDraft.BodyLite {
					t.Fatalf("allowInline=%v unexpected RespDraft.BodyLite=true", allowInline)
				}
			}
		})
	}
	// 反向守卫：真实持有落盘文件或内存正文的隧道/普通响应仍应正常标记 Lite。
	withFile := liteFlowDetailWithOptions(&proxy.Flow{
		ID:           "tun-file",
		Method:       http.MethodConnect,
		StatusCode:   200,
		Tunnel:       true,
		RespBodyFile: "tun-file.bin",
		RespBodySize: 512,
	}, true)
	if !withFile.RespBodyLite || !withFile.BodyLite {
		t.Fatalf("expected spooled tunnel to remain RespBodyLite=true")
	}
}

func TestFlowDetailLite_LargeBinaryServesHeadBytes(t *testing.T) {
	head := make([]byte, 64*1024)
	copy(head, []byte{0x50, 0x4b, 0x03, 0x04})
	for i := 4; i < len(head); i++ {
		head[i] = byte((i * 13) & 0xff)
	}
	flow := &proxy.Flow{
		ID:              "dl-ipa-1",
		Method:          http.MethodGet,
		URL:             "https://cdn.example.com/app/demo.ipa?sign=abc",
		StatusCode:      200,
		RespContentType: "application/octet-stream",
		RespHeaders:     [][2]string{{"Content-Type", "application/octet-stream"}, {"Content-Encoding", "gzip"}},
		RespBodyBase64:  base64.StdEncoding.EncodeToString(head),
		RespBodyKept:    int64(len(head)),
		RespBodySize:    90 * 1024 * 1024,
		RespBodyOmitted: "large_binary",
	}

	lite := liteFlowDetailWithOptions(flow, true)
	if lite.RespBodyOmitted != "large_binary" {
		t.Fatalf("RespBodyOmitted = %q, want large_binary", lite.RespBodyOmitted)
	}
	if !lite.RespBodyLite || lite.RespBodyBase64 != "" {
		t.Fatalf("expected large_binary head to be stripped in lite detail: lite=%v b64len=%d", lite.RespBodyLite, len(lite.RespBodyBase64))
	}
	if lite.RespBodySniff != "binary" {
		t.Fatalf("RespBodySniff = %q, want binary", lite.RespBodySniff)
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/flow/dl-ipa-1/body/decoded", nil)
	serveRespBodyFromMemoryReq(rec, req, flow)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for large_binary head bytes, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Qing-Body-Truncated") != "1" {
		t.Fatalf("expected X-Qing-Body-Truncated=1 header")
	}
	if rec.Body.Len() != len(head) || !strings.HasPrefix(rec.Body.String(), "PK\x03\x04") {
		t.Fatalf("unexpected decoded head bytes: len=%d", rec.Body.Len())
	}
}
