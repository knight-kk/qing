package uisrv

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"qing/core/internal/proxy"
)

func TestFlowLive_Guards(t *testing.T) {
	srv := newTestServerWithProxy(t)

	// 1) 非法方法返回 405（携带 JSON Content-Type 穿透 csrfGuard 后命中 handleFlowLive 方法检查）
	req := httptest.NewRequest(http.MethodPost, "/api/flow/no-such-id/live?kind=ws", strings.NewReader("{}"))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /live 应返回 405，实得 %d", rec.Code)
	}

	// 2) 跨站 Origin 必须被 403 拦截（防 CSWSH）
	req = httptest.NewRequest(http.MethodGet, "/api/flow/no-such-id/live?kind=ws", nil)
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:9001"
	req.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("跨站 Origin 应返回 403，实得 %d", rec.Code)
	}

	// 3) 非法 kind 返回 400
	req = httptest.NewRequest(http.MethodGet, "/api/flow/no-such-id/live?kind=unknown", nil)
	req.RemoteAddr = "127.0.0.1:12345"
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非法 kind 应返回 400，实得 %d", rec.Code)
	}

	// 4) 不存在的 flow 返回 404
	req = httptest.NewRequest(http.MethodGet, "/api/flow/no-such-id/live?kind=ws", nil)
	req.RemoteAddr = "127.0.0.1:12345"
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("未知 flow 应返回 404，实得 %d", rec.Code)
	}
}

func TestFlowLive_WSIncrementalPushAndCleanClose(t *testing.T) {
	srv := newTestServerWithProxy(t)
	probeLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("分配代理端口失败: %v", err)
	}
	proxyAddr := probeLn.Addr().String()
	_ = probeLn.Close()
	if err := srv.srv.StartBackground(proxyAddr); err != nil {
		t.Fatalf("启动代理失败: %v", err)
	}
	defer srv.srv.Stop()

	sendSecond := make(chan struct{})
	closeUp := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hj, ok := w.(http.Hijacker)
		if !ok {
			return
		}
		c, brw, err := hj.Hijack()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = brw.WriteString(
			"HTTP/1.1 101 Switching Protocols\r\n" +
				"Upgrade: websocket\r\n" +
				"Connection: Upgrade\r\n" +
				"Sec-WebSocket-Accept: " + wsTestAccept(r.Header.Get("Sec-WebSocket-Key")) + "\r\n\r\n",
		)
		_ = brw.Flush()
		_, _ = c.Write(wsTestServerFrame(0x1, []byte("first-frame")))
		select {
		case <-sendSecond:
			_, _ = c.Write(wsTestServerFrame(0x1, []byte("second-frame")))
		case <-time.After(5 * time.Second):
			return
		}
		select {
		case <-closeUp:
		case <-time.After(5 * time.Second):
		}
	}))
	defer up.Close()
	upAddr := strings.TrimPrefix(up.URL, "http://")

	// 建立穿过代理的长连接 WS 会话
	c, err := net.DialTimeout("tcp", proxyAddr, 3*time.Second)
	if err != nil {
		t.Fatalf("连接代理失败: %v", err)
	}
	defer c.Close()
	_, err = c.Write([]byte(
		"GET http://" + upAddr + "/ws-live HTTP/1.1\r\n" +
			"Host: " + upAddr + "\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			"Sec-WebSocket-Version: 13\r\n" +
			"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
	))
	if err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("代理 WS 握手失败: resp=%v err=%v", resp, err)
	}
	// 后台消费下行字节，保持连接畅通
	go func() {
		_, _ = io.Copy(io.Discard, br)
	}()

	// 等第一条消息进入 Flow
	var wsFlow *proxy.Flow
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		for _, f := range srv.srv.Flows() {
			if f.IsWebSocket && strings.Contains(f.URL, "/ws-live") {
				msgs, open, _, _ := f.SnapshotWS(0)
				if open && len(msgs) >= 1 {
					wsFlow = f
					break
				}
			}
		}
		if wsFlow != nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if wsFlow == nil {
		t.Fatal("未捕获到活跃的 WS 会话")
	}

	// 启动 UI 服务并连接 /api/flow/{id}/live?kind=ws&after=0
	uiSrv := httptest.NewServer(srv.Handler())
	defer uiSrv.Close()
	wsURL := "ws" + strings.TrimPrefix(uiSrv.URL, "http") + "/api/flow/" + wsFlow.ID + "/live?kind=ws&after=0"

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{uiSrv.URL}},
	})
	if err != nil {
		t.Fatalf("连接 /live WS 失败: %v", err)
	}
	defer conn.CloseNow()

	type liveMsg struct {
		Kind     string `json:"kind"`
		Open     bool   `json:"open"`
		Total    int    `json:"total"`
		Messages []struct {
			Seq  int    `json:"seq"`
			Text string `json:"text"`
		} `json:"messages"`
	}
	readFrame := func() liveMsg {
		t.Helper()
		_, raw, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("读取 /live 帧失败: %v", err)
		}
		var m liveMsg
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("解析 /live JSON 失败: %v body=%s", err, string(raw))
		}
		return m
	}

	// 1) 首帧应包含 first-frame 且 open=true
	f1 := readFrame()
	if f1.Kind != "ws" || !f1.Open || len(f1.Messages) != 1 || f1.Messages[0].Text != "first-frame" {
		t.Fatalf("首帧内容异常: %+v", f1)
	}

	// 2) 上游发出第二帧，/live 应在毫秒级增量推送（仅包含新帧）
	close(sendSecond)
	f2 := readFrame()
	if !f2.Open || len(f2.Messages) != 1 || f2.Messages[0].Text != "second-frame" || f2.Messages[0].Seq <= f1.Messages[0].Seq {
		t.Fatalf("第二帧增量内容异常: %+v", f2)
	}

	// 3) 关闭上游与客户端连接，服务端应推送 open=false 并优雅关闭
	close(closeUp)
	_ = c.Close()
	var gotClosed bool
	for !gotClosed {
		_, raw, err := conn.Read(ctx)
		if err != nil {
			if websocket.CloseStatus(err) == websocket.StatusNormalClosure {
				break
			}
			t.Fatalf("等待流关闭帧时出错: %v", err)
		}
		var m liveMsg
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("解析关闭帧 JSON 失败: %v", err)
		}
		if !m.Open {
			gotClosed = true
		}
	}
	if !gotClosed {
		t.Fatal("未收到 open=false 的流关闭推送")
	}
}

func TestFlowLive_SSEIncrementalPush(t *testing.T) {
	srv := newTestServerWithProxy(t)
	probeLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("分配代理端口失败: %v", err)
	}
	proxyAddr := probeLn.Addr().String()
	_ = probeLn.Close()
	if err := srv.srv.StartBackground(proxyAddr); err != nil {
		t.Fatalf("启动代理失败: %v", err)
	}
	defer srv.srv.Stop()

	sendEv2 := make(chan struct{})
	finishSSE := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		fl, _ := w.(http.Flusher)
		_, _ = io.WriteString(w, "event: chunk\ndata: alpha\n\n")
		if fl != nil {
			fl.Flush()
		}
		select {
		case <-sendEv2:
			_, _ = io.WriteString(w, "event: chunk\ndata: beta\n\n")
			if fl != nil {
				fl.Flush()
			}
		case <-time.After(5 * time.Second):
			return
		}
		select {
		case <-finishSSE:
		case <-time.After(5 * time.Second):
		}
	}))
	defer up.Close()

	proxyURL, _ := url.Parse("http://" + proxyAddr)
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)}}
	reqDone := make(chan error, 1)
	go func() {
		resp, err := client.Get(up.URL + "/sse-live")
		if err != nil {
			reqDone <- err
			return
		}
		defer resp.Body.Close()
		_, err = io.Copy(io.Discard, resp.Body)
		reqDone <- err
	}()

	var sseFlow *proxy.Flow
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		for _, f := range srv.srv.Flows() {
			if f.IsSSE && strings.Contains(f.URL, "/sse-live") {
				evs, open, _, _ := f.SnapshotSSE(0)
				if open && len(evs) >= 1 {
					sseFlow = f
					break
				}
			}
		}
		if sseFlow != nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if sseFlow == nil {
		t.Fatal("未捕获到活跃的 SSE 会话")
	}

	uiSrv := httptest.NewServer(srv.Handler())
	defer uiSrv.Close()
	wsURL := "ws" + strings.TrimPrefix(uiSrv.URL, "http") + "/api/flow/" + sseFlow.ID + "/live?kind=sse&after=0"

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{uiSrv.URL}},
	})
	if err != nil {
		t.Fatalf("连接 /live SSE 失败: %v", err)
	}
	defer conn.CloseNow()

	type liveSSE struct {
		Kind   string `json:"kind"`
		Open   bool   `json:"open"`
		Events []struct {
			Seq  int    `json:"seq"`
			Data string `json:"data"`
		} `json:"events"`
	}
	readEv := func() liveSSE {
		t.Helper()
		_, raw, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("读取 /live SSE 帧失败: %v", err)
		}
		var m liveSSE
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("解析 SSE JSON 失败: %v", err)
		}
		return m
	}

	e1 := readEv()
	if e1.Kind != "sse" || !e1.Open || len(e1.Events) != 1 || e1.Events[0].Data != "alpha" {
		t.Fatalf("SSE 首帧异常: %+v", e1)
	}

	close(sendEv2)
	e2 := readEv()
	if !e2.Open || len(e2.Events) != 1 || e2.Events[0].Data != "beta" {
		t.Fatalf("SSE 第二帧增量异常: %+v", e2)
	}

	close(finishSSE)
	e3 := readEv()
	if e3.Open {
		t.Fatalf("SSE 关闭帧 open 应为 false: %+v", e3)
	}
	select {
	case err := <-reqDone:
		if err != nil {
			t.Fatalf("代理 SSE 请求返回错误: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("等待 SSE 客户端完成超时")
	}
}
