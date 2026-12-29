package uisrv

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"
)

func TestCleanGeneratedTitle(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"<think>先分析一下用户的提问意图</think>\n「登录接口 401 鉴权排查。」", "登录接口 401 鉴权排查"},
		{"### Title: \"Debug OAuth Token Refresh 401!\"", "Debug OAuth Token Refresh 401"},
		{"《支付回调验签失败原因分析》？", "支付回调验签失败原因分析"},
		{"   ", ""},
		{"「。」", ""},
	}
	for _, tc := range cases {
		if got := cleanGeneratedTitle(tc.in); got != tc.want {
			t.Errorf("cleanGeneratedTitle(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	longIn := "这是一个非常长的用于测试对话标题最大字数截断边界的标题文本内容应当被安全裁剪并且不会超出上限限制"
	gotLong := cleanGeneratedTitle(longIn)
	if utf8.RuneCountInString(gotLong) > aiTitleMaxRunes {
		t.Fatalf("超长标题未截断至 %d 字以内: len=%d (%q)", aiTitleMaxRunes, utf8.RuneCountInString(gotLong), gotLong)
	}
}

func TestAutoConvTitlePersistAndRenameLock(t *testing.T) {
	dir := t.TempDir()
	s := newAIServerIn(t, dir)

	var (
		mu          sync.Mutex
		titlePrompt string
	)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(raw, &body)
		isTitleReq := false
		var joined strings.Builder
		for _, m := range body.Messages {
			joined.WriteString(m.Content)
			joined.WriteByte('\n')
			if m.Role == "system" && strings.Contains(m.Content, "对话标题生成器") {
				isTitleReq = true
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		reply := "已检查请求头，Authorization 缺少 Bearer 前缀。"
		if isTitleReq {
			mu.Lock()
			titlePrompt = joined.String()
			mu.Unlock()
			reply = "<think>总结核心问题</think>\n「登录接口 401 鉴权排查。」"
		}
		frame, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": reply}}}})
		_, _ = io.WriteString(w, "data: "+string(frame)+"\n\ndata: [DONE]\n\n")
	}))
	defer model.Close()

	cfgBody := `{"historyEnabled":true,"profiles":[{"id":"p1","name":"t","baseUrl":` + jsonStr(model.URL) + `,"model":"m1","apiKey":"k"}],"activeProfile":"p1"}`
	recCfg := httptest.NewRecorder()
	s.handleAIConfig(recCfg, httptest.NewRequest(http.MethodPost, "/api/ai/config", strings.NewReader(cfgBody)))
	if recCfg.Code != http.StatusOK {
		t.Fatalf("配置失败: %d %s", recCfg.Code, recCfg.Body.String())
	}

	chatReq := map[string]any{
		"conversationId": "conv-auto-title-1",
		"message":        "帮我看看为什么这个登录请求一直返回 401 未授权错误，是 token 格式不对吗？",
		"flowSnaps": []aiFlowSnap{
			{ID: "f-login-1", Method: "POST", StatusCode: 401, URL: "https://api.example.com/v1/auth/login"},
		},
	}
	rawChat, _ := json.Marshal(chatReq)
	recChat := httptest.NewRecorder()
	s.handleAIChat(recChat, httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewReader(rawChat)))
	if recChat.Code != http.StatusOK {
		t.Fatalf("chat 失败: %d %s", recChat.Code, recChat.Body.String())
	}

	s.waitAITitleTasks()

	mu.Lock()
	gotPrompt := titlePrompt
	mu.Unlock()
	if !strings.Contains(gotPrompt, "https://api.example.com/v1/auth/login") || !strings.Contains(gotPrompt, "401") {
		t.Fatalf("标题摘要 Prompt 未包含关联抓包摘要:\n%s", gotPrompt)
	}
	if !strings.Contains(gotPrompt, "Authorization 缺少 Bearer 前缀") {
		t.Fatalf("标题摘要 Prompt 未包含助手首轮结论:\n%s", gotPrompt)
	}

	meta, ok := s.getAIConvStore().getMeta("conv-auto-title-1")
	if !ok || meta.Title != "登录接口 401 鉴权排查" || !meta.TitleAuto || meta.TitleLocked {
		t.Fatalf("异步生成标题未生效: ok=%v meta=%+v", ok, meta)
	}

	// 用户手动改名后应锁定标题，后续异步写入不得覆盖。
	recPatch := httptest.NewRecorder()
	reqPatch := httptest.NewRequest(http.MethodPatch, "/api/ai/conversations/conv-auto-title-1", strings.NewReader(`{"title":"手动锁定标题"}`))
	reqPatch.Header.Set("Content-Type", "application/json")
	s.handleAIConversations(recPatch, reqPatch)
	if recPatch.Code != http.StatusOK {
		t.Fatalf("PATCH 改名失败: %d %s", recPatch.Code, recPatch.Body.String())
	}
	if _, applied := s.getAIConvStore().applyAutoTitle("conv-auto-title-1", "延迟到达的旧标题", false); applied {
		t.Fatal("已锁定标题不应被非 force 异步更新覆盖")
	}
	meta2, _ := s.getAIConvStore().getMeta("conv-auto-title-1")
	if meta2.Title != "手动锁定标题" || !meta2.TitleLocked {
		t.Fatalf("手动锁定标题被篡改: %+v", meta2)
	}
}

func TestAutoConvTitleMemoryOnlyAndManualRegenerate(t *testing.T) {
	dir := t.TempDir()
	s := newAIServerIn(t, dir)

	var (
		mu        sync.Mutex
		titleCall int
	)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		isTitleReq := strings.Contains(string(raw), "对话标题生成器")
		w.Header().Set("Content-Type", "text/event-stream")
		reply := "收到，已完成分析。"
		if isTitleReq {
			mu.Lock()
			titleCall++
			n := titleCall
			mu.Unlock()
			if n == 1 {
				reply = "首次归纳订单接口超时"
			} else {
				reply = "重新归纳订单重放对比"
			}
		}
		frame, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": reply}}}})
		_, _ = io.WriteString(w, "data: "+string(frame)+"\n\ndata: [DONE]\n\n")
	}))
	defer model.Close()

	// 关闭落盘（仅内存对话）同样应支持首轮自动生成标题与手动重新生成。
	cfgBody := `{"historyEnabled":false,"profiles":[{"id":"p1","name":"t","baseUrl":` + jsonStr(model.URL) + `,"model":"m1","apiKey":"k"}],"activeProfile":"p1"}`
	recCfg := httptest.NewRecorder()
	s.handleAIConfig(recCfg, httptest.NewRequest(http.MethodPost, "/api/ai/config", strings.NewReader(cfgBody)))
	if recCfg.Code != http.StatusOK {
		t.Fatalf("配置失败: %d", recCfg.Code)
	}

	recChat := httptest.NewRecorder()
	s.handleAIChat(recChat, httptest.NewRequest(http.MethodPost, "/api/ai/chat", strings.NewReader(`{"conversationId":"mem-title-1","message":"排查订单接口超时"}`)))
	if recChat.Code != http.StatusOK {
		t.Fatalf("chat 失败: %d %s", recChat.Code, recChat.Body.String())
	}
	s.waitAITitleTasks()

	meta, ok := s.getAIConvStore().getMeta("mem-title-1")
	if !ok || meta.Title != "首次归纳订单接口超时" || !meta.TitleAuto {
		t.Fatalf("仅内存对话异步标题异常: ok=%v meta=%+v", ok, meta)
	}

	// 手动触发 POST /api/ai/conversations/{id}/title 重新生成标题。
	recRegen := httptest.NewRecorder()
	reqRegen := httptest.NewRequest(http.MethodPost, "/api/ai/conversations/mem-title-1/title", nil)
	reqRegen.Header.Set("Content-Type", "application/json")
	s.handleAIConversations(recRegen, reqRegen)
	if recRegen.Code != http.StatusOK {
		t.Fatalf("手动重新生成标题失败: %d %s", recRegen.Code, recRegen.Body.String())
	}
	metaAfter, _ := s.getAIConvStore().getMeta("mem-title-1")
	if metaAfter.Title != "重新归纳订单重放对比" || !metaAfter.TitleAuto || metaAfter.TitleLocked {
		t.Fatalf("手动重新生成标题结果异常: %+v", metaAfter)
	}

	// 定时任务对话不支持重新生成标题 -> 400
	s.getAIConvStore().recordTurn(aiRecordTurnInput{
		ConversationID: "task:t-fixed",
		Kind:           aiConvKindTask,
		TaskID:         "t-fixed",
		TitleFallback:  "每日巡检",
		Turn:           aiConvTurn{Question: "巡检", Blocks: []aiTurnBlock{{Type: "text", Content: "正常"}}},
		Persist:        false,
	})
	recTask := httptest.NewRecorder()
	reqTask := httptest.NewRequest(http.MethodPost, "/api/ai/conversations/task:t-fixed/title", nil)
	reqTask.Header.Set("Content-Type", "application/json")
	s.handleAIConversations(recTask, reqTask)
	if recTask.Code != http.StatusBadRequest {
		t.Fatalf("定时任务重生成标题应返回 400，实际 %d", recTask.Code)
	}

	// 不存在的对话 -> 404
	recMiss := httptest.NewRecorder()
	reqMiss := httptest.NewRequest(http.MethodPost, "/api/ai/conversations/not-exist/title", nil)
	reqMiss.Header.Set("Content-Type", "application/json")
	s.handleAIConversations(recMiss, reqMiss)
	if recMiss.Code != http.StatusNotFound {
		t.Fatalf("不存在对话重生成标题应返回 404，实际 %d", recMiss.Code)
	}
}
