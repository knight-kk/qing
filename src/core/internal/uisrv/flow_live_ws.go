package uisrv

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"qing/core/internal/proxy"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
)

const (
	// flowLiveCoalesce 高频流式消息合并窗口：既保证实时视觉响应（<40ms），
	// 又避免每秒数千帧的 WS/SSE/TCP 流逐帧发包压垮 WebView 事件循环。
	flowLiveCoalesce     = 35 * time.Millisecond
	flowLiveWriteTimeout = 10 * time.Second
)

// handleFlowLive 提供单条 WS/SSE/TCP 会话的实时增量 WebSocket 推送通道：
// GET /api/flow/{id}/live?kind=ws|sse|tcp&after=N
//
// 为什么用 WebSocket 替代前端 600ms/1000ms 短轮询：
// 1. 零空闲轮询开销，新帧到达后亚 40ms 主动推送；
// 2. 避免多 SSE/长连接抢占 Chromium 同源 6 连接 HTTP/1.1 池；
// 3. 推送载荷字段与现有 GET /ws /sse /tcp 端点 100% 同构，前端断线可无缝回落轮询。
func (a *Server) handleFlowLive(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	// WebSocket 握手属于 GET 请求，不经过 csrfGuard 的写方法检查，必须显式核验 Origin 防 CSWSH。
	if origin := r.Header.Get("Origin"); origin != "" && !a.originAllowedForUI(origin, r.Host) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden origin"})
		return
	}
	kind := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("kind")))
	if kind != "ws" && kind != "sse" && kind != "tcp" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid kind"})
		return
	}
	after := 0
	if q := strings.TrimSpace(r.URL.Query().Get("after")); q != "" {
		if n, err := strconv.Atoi(q); err == nil && n > 0 {
			after = n
		}
	}
	f := a.srv.FlowByID(id)
	if f == nil || (kind == "ws" && f.WS == nil) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}

	// 先订阅再升级和取首包，杜绝升级与首包间隙丢帧。
	var (
		subCh <-chan struct{}
		unsub func()
	)
	switch kind {
	case "ws":
		subCh, unsub = f.SubscribeWS()
	case "sse":
		subCh, unsub = f.SubscribeSSE()
	case "tcp":
		subCh, unsub = f.SubscribeTCP()
	}
	defer unsub()

	// 上方已完成基于 originAllowedForUI 的严格环回同源校验，此处关闭库内默认严苛 host 字符串比对，
	// 以兼容 localhost / 127.0.0.1 与外置 UI 端口。
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
	})
	if err != nil {
		return
	}
	defer conn.CloseNow()

	ctx := conn.CloseRead(r.Context())
	var lastSig []byte

	sendFrame := func(first bool) (done bool, writeErr error) {
		var (
			payload []byte
			sig     []byte
			closed  bool
			changed bool
		)
		switch kind {
		case "ws":
			msgs, open, total, dropped := f.SnapshotWS(after)
			holds := f.WSHolds()
			st := f.WSState()
			if len(msgs) > 0 {
				next := msgs[len(msgs)-1].Seq + 1
				if next > after {
					after = next
				}
			}
			// 用状态摘要去重，避免连接空闲或重复信号下发空负载帧。
			sig, _ = json.Marshal(struct {
				Open    bool               `json:"o"`
				Total   int                `json:"t"`
				Dropped int                `json:"d"`
				Holds   []proxy.WSHoldView `json:"h"`
				State   proxy.WSState      `json:"s"`
			}{open, total, dropped, holds, st})
			changed = first || len(msgs) > 0 || !bytes.Equal(sig, lastSig)
			closed = !open && len(holds) == 0
			if changed {
				payload, _ = json.Marshal(map[string]any{
					"kind":     "ws",
					"messages": msgs,
					"open":     open,
					"total":    total,
					"dropped":  dropped,
					"holds":    holds,
					"state":    st,
				})
			}
		case "sse":
			events, open, total, dropped := f.SnapshotSSE(after)
			if events == nil {
				events = []proxy.SSEEvent{}
			}
			if len(events) > 0 {
				next := events[len(events)-1].Seq + 1
				if next > after {
					after = next
				}
			}
			sig, _ = json.Marshal(struct {
				Open    bool `json:"o"`
				Total   int  `json:"t"`
				Dropped int  `json:"d"`
			}{open, total, dropped})
			changed = first || len(events) > 0 || !bytes.Equal(sig, lastSig)
			closed = !open
			if changed {
				payload, _ = json.Marshal(map[string]any{
					"kind":    "sse",
					"events":  events,
					"open":    open,
					"total":   total,
					"dropped": dropped,
				})
			}
		case "tcp":
			chunks, open, total, dropped, appProto, appSummary := f.SnapshotTCP(after)
			if chunks == nil {
				chunks = []proxy.TCPChunk{}
			}
			if len(chunks) > 0 {
				next := chunks[len(chunks)-1].Seq + 1
				if next > after {
					after = next
				}
			}
			sig, _ = json.Marshal(struct {
				Open       bool   `json:"o"`
				Total      int    `json:"t"`
				Dropped    int    `json:"d"`
				AppProto   string `json:"p"`
				AppSummary string `json:"m"`
			}{open, total, dropped, appProto, appSummary})
			changed = first || len(chunks) > 0 || !bytes.Equal(sig, lastSig)
			closed = !open
			if changed {
				payload, _ = json.Marshal(map[string]any{
					"kind":       "tcp",
					"chunks":     chunks,
					"open":       open,
					"total":      total,
					"dropped":    dropped,
					"appProto":   appProto,
					"appSummary": appSummary,
				})
			}
		}
		if changed && len(payload) > 0 {
			lastSig = sig
			wctx, cancel := context.WithTimeout(ctx, flowLiveWriteTimeout)
			err := conn.Write(wctx, websocket.MessageText, payload)
			cancel()
			if err != nil {
				return true, err
			}
		}
		return closed, nil
	}

	if done, err := sendFrame(true); err != nil {
		return
	} else if done {
		_ = conn.Close(websocket.StatusNormalClosure, "stream closed")
		return
	}
	if subCh == nil {
		_ = conn.Close(websocket.StatusNormalClosure, "stream closed")
		return
	}

	timer := time.NewTimer(flowLiveCoalesce)
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
	defer timer.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-subCh:
		}
		// 合并极短时间内的突发帧，降低高频推送时的前端重绘压力。
		timer.Reset(flowLiveCoalesce)
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		// 排空合并窗口内积压的重复通知，避免立刻二次空唤醒。
		select {
		case <-subCh:
		default:
		}
		if done, err := sendFrame(false); err != nil {
			return
		} else if done {
			_ = conn.Close(websocket.StatusNormalClosure, "stream closed")
			return
		}
	}
}
