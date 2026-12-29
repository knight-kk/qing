package proxy

import (
	"testing"
	"time"
)

func TestFlowLiveSubscriptions_NotifyAndUnsubscribe(t *testing.T) {
	t.Run("ws", func(t *testing.T) {
		f := &Flow{ID: "f-ws", IsWebSocket: true, WS: newWSSession()}
		ch, unsub := f.SubscribeWS()
		defer unsub()

		f.WS.add(wsMessage{Dir: "up", Kind: "text", Text: "hi"}, []byte("hi"))
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("WS add 未触发订阅通知")
		}

		if err := f.SetWSHold(WSHoldConfig{On: true, Up: true}); err != nil {
			t.Fatalf("SetWSHold 失败: %v", err)
		}
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("SetWSHold 未触发订阅通知")
		}

		f.WS.setOpen(false)
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("WS setOpen(false) 未触发订阅通知")
		}

		unsub()
		// 幂等二次调用不得 panic，且退订后订阅表为空。
		unsub()
		f.WS.mu.Lock()
		n := len(f.WS.subs)
		f.WS.mu.Unlock()
		if n != 0 {
			t.Fatalf("退订后 subs 应清空，实得 %d", n)
		}
	})

	t.Run("sse", func(t *testing.T) {
		f := &Flow{ID: "f-sse"}
		ss, ok := f.attachSSE("text/event-stream", "", nil)
		if !ok || ss == nil {
			t.Fatal("attachSSE 失败")
		}
		ch, unsub := f.SubscribeSSE()
		defer unsub()

		ss.Feed([]byte("event: ping\ndata: one\n\n"))
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("SSE Feed 分发事件未触发订阅通知")
		}

		ss.Close()
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("SSE Close 未触发订阅通知")
		}

		unsub()
		ss.mu.Lock()
		n := len(ss.subs)
		ss.mu.Unlock()
		if n != 0 {
			t.Fatalf("退订后 SSE subs 应清空，实得 %d", n)
		}
	})

	t.Run("tcp", func(t *testing.T) {
		f := &Flow{ID: "f-tcp", TCP: newTCPSession(6379)}
		ch, unsub := f.SubscribeTCP()
		defer unsub()

		f.TCP.Append("up", []byte("*1\r\n$4\r\nPING\r\n"))
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("TCP Append 未触发订阅通知")
		}

		f.TCP.Close()
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatal("TCP Close 未触发订阅通知")
		}

		unsub()
		f.TCP.mu.Lock()
		n := len(f.TCP.subs)
		f.TCP.mu.Unlock()
		if n != 0 {
			t.Fatalf("退订后 TCP subs 应清空，实得 %d", n)
		}
	})
}
