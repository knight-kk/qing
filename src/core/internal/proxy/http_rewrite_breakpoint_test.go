package proxy

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func waitSinglePending(t *testing.T, s *Server) *PendingBreakpoint {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		ps := s.Pendings()
		if len(ps) > 0 {
			return ps[0]
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("等待断点挂起超时")
	return nil
}

func TestHTTPRewrite_PlainTunnelResponseReplaceAndHeaderOnly(t *testing.T) {
	s, _ := newPlainUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "origin-body")
	})

	s.SetRules([]*Rule{
		{
			ID:           "rw-replace-http",
			Enabled:      true,
			Kind:         "response",
			Type:         typeReplaceResponse,
			URLPattern:   "http://example.com/api",
			StatusOn:     boolPtr(true),
			StatusValue:  "201",
			HeadersOn:    boolPtr(true),
			HeadersValue: "Content-Type: application/json\nX-Rewritten: yes",
			BodyOn:       boolPtr(true),
			BodyValue:    `{"ok":true}`,
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api", nil)
	req.Host = "example.com:80"
	res := runRaw(t, req, func(c net.Conn) {
		s.handlePlainTunnelRequest(c, req, "example.com:80", nil, "")
	})
	if res.protoErr != nil {
		t.Fatalf("解析响应失败: %v", res.protoErr)
	}
	if res.resp.StatusCode != http.StatusCreated {
		t.Fatalf("状态码 = %d，期望 201", res.resp.StatusCode)
	}
	if res.resp.Header.Get("X-Rewritten") != "yes" {
		t.Fatalf("X-Rewritten = %q，期望 yes", res.resp.Header.Get("X-Rewritten"))
	}
	if string(res.body) != `{"ok":true}` {
		t.Fatalf("响应体 = %q，期望 {\"ok\":true}", string(res.body))
	}
	f := findFlow(t, s)
	if f.Host != "example.com" || f.URL != "http://example.com/api" {
		t.Fatalf("Flow 归一化异常: Host=%q URL=%q", f.Host, f.URL)
	}
}

func TestHTTPRewrite_PlainTunnelHeaderOnlyStreaming(t *testing.T) {
	s, _ := newPlainUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "stream-ok")
	})

	s.SetRules([]*Rule{
		{
			ID:         "rw-hdr-only",
			Enabled:    true,
			Kind:       "response",
			Target:     "header",
			URLPattern: "http://example.com/hdr",
			HeaderName: "X-Stream-Rw",
			Op:         "set",
			Value:      "hit",
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/hdr", nil)
	req.Host = "example.com"
	res := runRaw(t, req, func(c net.Conn) {
		s.handlePlainTunnelRequest(c, req, "example.com:80", nil, "")
	})
	if res.protoErr != nil {
		t.Fatalf("解析响应失败: %v", res.protoErr)
	}
	if res.resp.Header.Get("X-Stream-Rw") != "hit" {
		t.Fatalf("X-Stream-Rw = %q，期望 hit", res.resp.Header.Get("X-Stream-Rw"))
	}
	if string(res.body) != "stream-ok" {
		t.Fatalf("响应体 = %q，期望 stream-ok", string(res.body))
	}
}

func TestHTTPRewrite_PlainTunnelResponseBreakpointEditAndAbort(t *testing.T) {
	s, _ := newPlainUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "before-bp")
	})
	s.SetBreakpoints(&BreakpointStore{
		Enabled: true,
		Items: []*Breakpoint{
			{
				ID:         "bp-resp",
				Name:       "resp-bp",
				Enabled:    true,
				URLPattern: "http://example.com/bp",
				OnResponse: true,
			},
		},
	})

	// 1) 编辑放行
	done := make(chan struct{})
	go func() {
		defer close(done)
		p := waitSinglePending(t, s)
		body := "after-bp"
		s.ResolvePending(p.ID, &BreakpointAction{
			Action:      "resume",
			StatusCode:  http.StatusAccepted,
			RespHeaders: [][2]string{{"Content-Type", "text/plain"}, {"X-BP", "edited"}},
			RespBody:    &body,
		})
	}()

	req := httptest.NewRequest(http.MethodGet, "/bp", nil)
	req.Host = "example.com"
	res := runRaw(t, req, func(c net.Conn) {
		s.handlePlainTunnelRequest(c, req, "example.com:80", nil, "")
	})
	<-done
	if res.protoErr != nil {
		t.Fatalf("解析响应失败: %v", res.protoErr)
	}
	if res.resp.StatusCode != http.StatusAccepted || res.resp.Header.Get("X-BP") != "edited" || string(res.body) != "after-bp" {
		t.Fatalf("断点改写未生效: status=%d X-BP=%q body=%q", res.resp.StatusCode, res.resp.Header.Get("X-BP"), string(res.body))
	}

	// 2) 中止断连
	doneAbort := make(chan struct{})
	go func() {
		defer close(doneAbort)
		p := waitSinglePending(t, s)
		s.ResolvePending(p.ID, &BreakpointAction{Action: "abort"})
	}()

	req2 := httptest.NewRequest(http.MethodGet, "/bp", nil)
	req2.Host = "example.com"
	res2 := runRaw(t, req2, func(c net.Conn) {
		s.handlePlainTunnelRequest(c, req2, "example.com:80", nil, "")
	})
	<-doneAbort
	if len(res2.raw) != 0 {
		t.Fatalf("断点中止不应写出任何字节，实际收到 %d 字节", len(res2.raw))
	}
}

func TestHTTPRewrite_PlainTunnelIPTargetUsesHostHeaderAndKeepsDialIP(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "host="+r.Host)
	}))
	defer up.Close()

	dialedAddr := make(chan string, 1)
	s := New(":0", nil)
	s.transport = &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if mt, _ := ctx.Value(mapTargetCtxKey{}).(string); mt != "" {
				addr = mt
			}
			dialedAddr <- addr
			return (&net.Dialer{}).DialContext(ctx, network, addr)
		},
	}
	upAddr := strings.TrimPrefix(up.URL, "http://")
	_, upPort, _ := net.SplitHostPort(upAddr)
	s.SetRules([]*Rule{
		{
			ID:         "rw-ip-host",
			Enabled:    true,
			Kind:       "response",
			Target:     "header",
			URLPattern: "http://api.virtual.test:" + upPort + "/info",
			HeaderName: "X-Matched-Domain",
			Op:         "set",
			Value:      "yes",
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/info", nil)
	req.Host = "api.virtual.test"
	res := runRaw(t, req, func(c net.Conn) {
		s.handlePlainTunnelRequest(c, req, upAddr, nil, "")
	})
	if res.protoErr != nil {
		t.Fatalf("解析响应失败: %v", res.protoErr)
	}
	if res.resp.Header.Get("X-Matched-Domain") != "yes" {
		f := findFlow(t, s)
		t.Fatalf("按域名规则未命中: status=%d X-Matched-Domain=%q host=%q url=%q err=%q",
			res.resp.StatusCode, res.resp.Header.Get("X-Matched-Domain"), f.Host, f.URL, f.Error)
	}
	select {
	case got := <-dialedAddr:
		if got != upAddr {
			t.Fatalf("拨号地址 = %q，期望原 IP 地址 %q", got, upAddr)
		}
	default:
		t.Fatal("未发生拨号")
	}
	f := findFlow(t, s)
	if f.Host != "api.virtual.test" || f.URL != "http://api.virtual.test:"+upPort+"/info" {
		t.Fatalf("Flow 归一化异常: Host=%q URL=%q", f.Host, f.URL)
	}

	// 同时验证默认 80 端口 IP 隧道会被剥离成不带端口的 http://域名 URL
	req80 := httptest.NewRequest(http.MethodGet, "/info", nil)
	req80.Host = "api.virtual.test"
	h80, auth80, u80, dial80 := resolvePlainTunnelTarget(req80, "198.51.100.10:80", 80)
	if h80 != "api.virtual.test" || auth80 != "api.virtual.test" || u80 != "http://api.virtual.test/info" || dial80 != "198.51.100.10:80" {
		t.Fatalf("IP:80 归一异常: host=%q auth=%q url=%q dial=%q", h80, auth80, u80, dial80)
	}
}

func TestHTTPRewrite_ServeTunnelPlainHTTPNotBlockedBySSLSettings(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "raw-up")
	}))
	defer up.Close()

	s := New(":0", nil)
	s.SetAutoDecrypt(false)
	s.SetIgnoreHosts("*")
	s.SetRules([]*Rule{
		{
			ID:         "rw-ssl-off",
			Enabled:    true,
			Kind:       "response",
			Target:     "header",
			URLPattern: "/ping",
			HeaderName: "X-Plain-Parsed",
			Op:         "set",
			Value:      "true",
		},
	})

	proxySide, clientSide := pairConns(t)
	upAddr := strings.TrimPrefix(up.URL, "http://")
	host, portStr, _ := net.SplitHostPort(upAddr)
	port := 80
	if p, err := net.LookupPort("tcp", portStr); err == nil {
		port = p
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.ServeTunnel(proxySide, host, port, "", "tun", false)
		_ = proxySide.Close()
	}()

	_, _ = io.WriteString(clientSide, "GET /ping HTTP/1.1\r\nHost: plain.example.test\r\nConnection: close\r\n\r\n")
	raw, _ := io.ReadAll(clientSide)
	<-done
	resp, err := http.ReadResponse(bufio.NewReader(bytes.NewReader(raw)), nil)
	if err != nil {
		t.Fatalf("解析响应失败: %v (raw=%q)", err, string(raw))
	}
	defer resp.Body.Close()
	if resp.Header.Get("X-Plain-Parsed") != "true" {
		t.Fatalf("关闭 SSL 自动解密时明文 HTTP 未进入解析重写链: X-Plain-Parsed=%q", resp.Header.Get("X-Plain-Parsed"))
	}
}

func TestHTTPRewrite_PlainHTTPStripsDefaultPort80(t *testing.T) {
	s, _ := newPlainUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "ok")
	})
	s.SetRules([]*Rule{
		{
			ID:         "rw-no-port-80",
			Enabled:    true,
			Kind:       "response",
			Target:     "header",
			URLPattern: "http://example.com/check",
			HeaderName: "X-Port-Norm",
			Op:         "set",
			Value:      "ok",
		},
	})

	req := httptest.NewRequest(http.MethodGet, "http://example.com:80/check", nil)
	req.Host = "example.com:80"
	rec := httptest.NewRecorder()
	s.handlePlainHTTP(rec, req)
	if rec.Header().Get("X-Port-Norm") != "ok" {
		t.Fatalf("X-Port-Norm = %q，期望 ok", rec.Header().Get("X-Port-Norm"))
	}
	f := findFlow(t, s)
	if f.Host != "example.com" || f.URL != "http://example.com/check" {
		t.Fatalf("Flow 归一化异常: Host=%q URL=%q", f.Host, f.URL)
	}
}

func TestHTTPRewrite_NoBodyAndHeadResponseBreakpoint(t *testing.T) {
	s, _ := newPlainUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/no-content" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Length", "1234")
		w.WriteHeader(http.StatusOK)
	})
	s.SetBreakpoints(&BreakpointStore{
		Enabled: true,
		Items: []*Breakpoint{
			{
				ID:         "bp-nob",
				Enabled:    true,
				URLPattern: "example.com/",
				OnResponse: true,
			},
		},
	})

	// 1) HEAD 保留 Content-Length 且触发响应断点
	doneHead := make(chan struct{})
	go func() {
		defer close(doneHead)
		p := waitSinglePending(t, s)
		s.ResolvePending(p.ID, &BreakpointAction{
			Action:      "resume",
			RespHeaders: [][2]string{{"X-Head-BP", "1"}},
		})
	}()
	reqHead := httptest.NewRequest(http.MethodHead, "http://example.com/file", nil)
	recHead := httptest.NewRecorder()
	s.handlePlainHTTP(recHead, reqHead)
	<-doneHead
	if recHead.Header().Get("X-Head-BP") != "1" {
		t.Fatalf("HEAD 响应断点未生效")
	}
	if recHead.Header().Get("Content-Length") != "1234" {
		t.Fatalf("HEAD Content-Length = %q，期望保留 1234", recHead.Header().Get("Content-Length"))
	}

	// 2) 204 触发响应断点并改响应头
	done204 := make(chan struct{})
	go func() {
		defer close(done204)
		p := waitSinglePending(t, s)
		s.ResolvePending(p.ID, &BreakpointAction{
			Action:      "resume",
			RespHeaders: [][2]string{{"X-204-BP", "1"}},
		})
	}()
	req204 := httptest.NewRequest(http.MethodGet, "/no-content", nil)
	req204.Host = "example.com"
	res204 := runRaw(t, req204, func(c net.Conn) {
		s.handlePlainTunnelRequest(c, req204, "example.com:80", nil, "")
	})
	<-done204
	if res204.protoErr != nil {
		t.Fatalf("204 响应解析失败: %v", res204.protoErr)
	}
	if res204.resp.Header.Get("X-204-BP") != "1" {
		t.Fatalf("204 响应断点未生效")
	}
}

func TestHTTPRewrite_ChunkedRequestBodyAndOversizeHeaderRewrite(t *testing.T) {
	gotHeader := make(chan string, 1)
	gotBody := make(chan string, 1)
	s, _ := newPlainUpstream(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		gotHeader <- r.Header.Get("X-Req-Rw")
		gotBody <- string(b)
		w.WriteHeader(http.StatusOK)
	})
	s.SetRules([]*Rule{
		{
			ID:         "rw-req-hdr",
			Enabled:    true,
			Kind:       "request",
			Target:     "header",
			URLPattern: "example.com/upload",
			HeaderName: "X-Req-Rw",
			Op:         "set",
			Value:      "yes",
		},
		{
			ID:          "rw-req-body",
			Enabled:     true,
			Kind:        "request",
			Target:      "body",
			URLPattern:  "example.com/upload-chunked",
			Op:          "replace",
			BodyMatch:   "old",
			BodyReplace: "new",
		},
	})

	// 1) 分块请求命中正文重写规则：按上限预读后成功改写正文
	req1 := httptest.NewRequest(http.MethodPost, "http://example.com/upload-chunked", io.NopCloser(strings.NewReader("say old")))
	req1.ContentLength = -1
	rec1 := httptest.NewRecorder()
	s.handlePlainHTTP(rec1, req1)
	if g := <-gotHeader; g != "yes" {
		t.Fatalf("chunked 请求头重写 = %q，期望 yes", g)
	}
	if b := <-gotBody; b != "say new" {
		t.Fatalf("chunked 请求体重写 = %q，期望 say new", b)
	}

	// 2) 超限请求：即使正文走流式旁听（body == nil），请求头重写仍须生效
	s.maxBodyCapture = 8
	req2 := httptest.NewRequest(http.MethodPost, "http://example.com/upload", io.NopCloser(strings.NewReader("0123456789abcdef")))
	req2.ContentLength = 16
	rec2 := httptest.NewRecorder()
	s.handlePlainHTTP(rec2, req2)
	if g := <-gotHeader; g != "yes" {
		t.Fatalf("超限请求头重写 = %q，期望 yes", g)
	}
	if b := <-gotBody; b != "0123456789abcdef" {
		t.Fatalf("超限请求体不应被截断或改坏，实际 %q", b)
	}
}
