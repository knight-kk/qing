package uisrv

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"unicode/utf8"

	"qing/core/internal/ai"
	"qing/core/internal/history"
	"qing/core/internal/proxy"
)

func TestAISkillsAndMentionsAPI(t *testing.T) {
	cfgDir := t.TempDir()
	workDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(workDir, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workDir, ".git", "config"), []byte("ignore"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workDir, "main.go"), []byte("package main"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workDir, "img.png"), []byte{0x89, 0x50, 0x4e, 0x47, 0x00}, 0o644); err != nil {
		t.Fatal(err)
	}

	s := newAIServerIn(t, cfgDir)
	_, _ = s.aiStore.Update(ai.UpdateInput{WorkDir: &workDir})

	rec := httptest.NewRecorder()
	s.handleAISkills(rec, httptest.NewRequest(http.MethodGet, "/api/ai/skills", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "api-diagnose") || !strings.Contains(rec.Body.String(), "/plan") {
		t.Fatalf("GET /api/ai/skills 异常: %d %s", rec.Code, rec.Body.String())
	}

	recFile := httptest.NewRecorder()
	s.handleAIMentions(recFile, httptest.NewRequest(http.MethodGet, "/api/ai/mentions?kind=file", nil))
	if recFile.Code != http.StatusOK {
		t.Fatalf("GET /api/ai/mentions?kind=file 失败: %d", recFile.Code)
	}
	body := recFile.Body.String()
	if !strings.Contains(body, "main.go") || strings.Contains(body, ".git") || strings.Contains(body, "img.png") {
		t.Fatalf("文件检索过滤不符合预期: %s", body)
	}

	recTool := httptest.NewRecorder()
	s.handleAIMentions(recTool, httptest.NewRequest(http.MethodGet, "/api/ai/mentions?kind=tool&q=ask_user", nil))
	if recTool.Code != http.StatusOK || !strings.Contains(recTool.Body.String(), "ask_user") {
		t.Fatalf("工具检索未命中 ask_user: %d %s", recTool.Code, recTool.Body.String())
	}
}

func TestAIMentionFilesTruncatesAt64KB(t *testing.T) {
	workDir := t.TempDir()
	// 超过 4KB 的合法中文 UTF-8 文件不能被 4096 字节探针误判为二进制，且 64KB 截断后必须保持合法 UTF-8。
	bigCN := strings.Repeat("中文内容测试", (aiMentionFileMaxBytes/len("中文内容测试"))+50)
	if err := os.WriteFile(filepath.Join(workDir, "big_cn.txt"), []byte(bigCN), 0o644); err != nil {
		t.Fatal(err)
	}
	out := aiBuildMentionFilesBlock(workDir, []string{"big_cn.txt"})
	if strings.Contains(out, "已跳过二进制文件") {
		t.Fatalf("合法中文 UTF-8 文件被误判为二进制: %q", out[:min(len(out), 200)])
	}
	if !strings.Contains(out, "已截断：单文件注入上限 64KB") {
		t.Fatalf("超大文件未触发 64KB 截断提示: len=%d", len(out))
	}
	if !utf8.ValidString(out) {
		t.Fatal("截断后的注入文本不是合法 UTF-8")
	}
}

func TestAIPlanFiveStatesAndAskUserPersist(t *testing.T) {
	cfgDir := t.TempDir()
	s := newAIServerIn(t, cfgDir)
	store := s.getAIConvStore()

	var events []ai.Event
	askTool := s.aiToolAskUser(func(e ai.Event) { events = append(events, e) })
	_, err := askTool.Run(context.Background(), json.RawMessage(`{"title":"确认方案","questions":[{"title":"选哪个","type":"single","options":[{"label":"A","recommended":true}]}]}`))
	if !errors.Is(err, ai.ErrSuspendTurn) {
		t.Fatalf("ask_user 应返回 ErrSuspendTurn，实际: %v", err)
	}
	if len(events) != 1 || events[0].Type != ai.EvQuestion || events[0].Question == nil {
		t.Fatalf("ask_user 未发射 EvQuestion: %+v", events)
	}

	store.recordTurn(aiRecordTurnInput{
		ConversationID:  "conv-plan-ask",
		Plan:            &aiPlanState{Steps: []string{"S1", "S2"}, PlanStatus: []string{"doing", "pending"}},
		PendingQuestion: events[0].Question,
		Turn:            aiConvTurn{Question: "开始", Blocks: []aiTurnBlock{{Type: "question", Question: events[0].Question}}},
		Persist:         true,
	})

	// 模拟用户手动切状态 -> 置 dirty
	recP := httptest.NewRecorder()
	s.handleAIConversations(recP, httptest.NewRequest(http.MethodPatch, "/api/ai/conversations/conv-plan-ask/plan", strings.NewReader(`{"index":0,"status":"done"}`)))
	if recP.Code != http.StatusOK || !strings.Contains(recP.Body.String(), `"dirty":true`) {
		t.Fatalf("PATCH plan 失败: %d %s", recP.Code, recP.Body.String())
	}

	// 重建 Server 验证持久化与 PendingQuestion 状态
	s2 := newAIServerIn(t, cfgDir)
	rec, ok := s2.getAIConvStore().getConv("conv-plan-ask")
	if !ok || rec == nil || rec.Plan == nil || !rec.Plan.Dirty || rec.Plan.PlanStatus[0] != "done" {
		t.Fatalf("重启后清单状态不对: ok=%v rec=%+v", ok, rec)
	}
	if !rec.Meta.PendingQuestion || rec.PendingQuestion == nil {
		t.Fatalf("重启后挂起提问丢失: %+v", rec.Meta)
	}
	if _, ok := s2.getAIConvStore().resolvePendingQuestion("conv-plan-ask", rec.PendingQuestion.ID, "answered", map[string]any{"q1": "A"}); !ok {
		t.Fatal("resolvePendingQuestion 应成功解除挂起")
	}
	recAfter, _ := s2.getAIConvStore().getConv("conv-plan-ask")
	if recAfter.Meta.PendingQuestion || recAfter.PendingQuestion != nil {
		t.Fatalf("解除挂起后应清空 PendingQuestion: %+v", recAfter.Meta)
	}
}

func TestAIAskUserSuspendsRunnerAndResumes(t *testing.T) {
	cfgDir := t.TempDir()
	var reqCount atomic.Int32
	var lastReqBody string
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if isAITitleGenRequest(b) {
			w.Header().Set("Content-Type", "text/event-stream")
			frame, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": "环境确认"}}}})
			_, _ = io.WriteString(w, "data: "+string(frame)+"\n\ndata: [DONE]\n\n")
			return
		}
		lastReqBody = string(b)
		n := reqCount.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			// 第 1 次请求同时返回 ask_user 与另一个工具：ask_user 必须立刻挂起，跳过第 2 个工具，不再发起第 2 次模型请求。
			askArgs := `{"title":"需要确认","questions":[{"id":"q1","title":"目标环境","type":"single","options":[{"label":"测试环境","recommended":true}]}]}`
			frame, _ := json.Marshal(map[string]any{
				"choices": []any{map[string]any{
					"delta": map[string]any{
						"tool_calls": []any{
							map[string]any{"index": 0, "id": "tc_ask", "type": "function", "function": map[string]any{"name": "ask_user", "arguments": askArgs}},
							map[string]any{"index": 1, "id": "tc_skip", "type": "function", "function": map[string]any{"name": "list_flows", "arguments": "{}"}},
						},
					},
				}},
			})
			_, _ = io.WriteString(w, "data: "+string(frame)+"\n\ndata: [DONE]\n\n")
			return
		}
		frame, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": "收到，按测试环境继续。"}}}})
		_, _ = io.WriteString(w, "data: "+string(frame)+"\n\ndata: [DONE]\n\n")
	}))
	defer model.Close()

	s := newAIServerIn(t, cfgDir)
	cfgBody := `{"profiles":[{"id":"p1","name":"t","baseUrl":` + jsonStr(model.URL) + `,"model":"m1","apiKey":"k"}],"activeProfile":"p1"}`
	recCfg := httptest.NewRecorder()
	s.handleAIConfig(recCfg, httptest.NewRequest(http.MethodPost, "/api/ai/config", strings.NewReader(cfgBody)))
	if recCfg.Code != http.StatusOK {
		t.Fatalf("配置失败: %d %s", recCfg.Code, recCfg.Body.String())
	}

	// 第 1 轮：触发 ask_user 挂起
	rec1 := httptest.NewRecorder()
	s.handleAIChat(rec1, httptest.NewRequest(http.MethodPost, "/api/ai/chat", strings.NewReader(`{"conversationId":"conv-suspend","message":"帮我排查"}`)))
	if rec1.Code != http.StatusOK {
		t.Fatalf("chat1 失败: %d %s", rec1.Code, rec1.Body.String())
	}
	if got := reqCount.Load(); got != 1 {
		t.Fatalf("ask_user 挂起后不应再请求模型，实际请求次数=%d", got)
	}
	if strings.Contains(rec1.Body.String(), `"tool":"list_flows"`) {
		t.Fatalf("ask_user 挂起后同轮后续工具 list_flows 应被跳过: %s", rec1.Body.String())
	}

	// 模拟重启并校验持久化状态与 tool_call_id 完整性
	s2 := newAIServerIn(t, cfgDir)
	defer s2.waitAITitleTasks()
	rec, ok := s2.getAIConvStore().getConv("conv-suspend")
	if !ok || rec == nil || rec.PendingQuestion == nil || !rec.Meta.PendingQuestion {
		t.Fatalf("重启后应保留 PendingQuestion: ok=%v rec=%+v", ok, rec)
	}
	var toolIDs []string
	for _, m := range rec.Messages {
		if m.Role == ai.RoleTool {
			toolIDs = append(toolIDs, m.ToolCallID)
		}
	}
	if strings.Join(toolIDs, ",") != "tc_ask,tc_skip" {
		t.Fatalf("原生协议 tool_call_id 未对齐: %v", toolIDs)
	}

	// 同时写入一条脏计划，验证第 2 轮提交答复后静默同步且清除 dirty
	rec.Plan = &aiPlanState{Steps: []string{"查日志"}, PlanStatus: []string{"pending"}}
	s2.getAIConvStore().recordTurn(aiRecordTurnInput{
		ConversationID: "conv-suspend",
		Plan:           rec.Plan,
		Turn:           aiConvTurn{Question: "seed"},
		Persist:        true,
	})
	recP := httptest.NewRecorder()
	s2.handleAIConversations(recP, httptest.NewRequest(http.MethodPatch, "/api/ai/conversations/conv-suspend/plan", strings.NewReader(`{"index":0,"status":"done"}`)))
	if recP.Code != http.StatusOK {
		t.Fatalf("PATCH plan 失败: %d", recP.Code)
	}

	// 第 2 轮：提交 questionResponse 续跑
	qResp := `{"conversationId":"conv-suspend","questionResponse":{"questionId":` + jsonStr(rec.PendingQuestion.ID) + `,"answers":{"q1":"测试环境"}}}`
	rec2 := httptest.NewRecorder()
	s2.handleAIChat(rec2, httptest.NewRequest(http.MethodPost, "/api/ai/chat", strings.NewReader(qResp)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("chat2 失败: %d %s", rec2.Code, rec2.Body.String())
	}
	if !strings.Contains(lastReqBody, "测试环境") || !strings.Contains(lastReqBody, "用户已手动更新工作清单状态") {
		t.Fatalf("续跑请求未带入答复或脏清单同步:\n%s", lastReqBody)
	}
	recAfter, _ := s2.getAIConvStore().getConv("conv-suspend")
	if recAfter.Meta.PendingQuestion || recAfter.PendingQuestion != nil {
		t.Fatalf("续跑后应清除挂起提问: %+v", recAfter.Meta)
	}
	if recAfter.Plan == nil || recAfter.Plan.Dirty {
		t.Fatalf("脏清单同步后应清除 dirty 标志: %+v", recAfter.Plan)
	}
}

func TestAIMentionsFlowsIncludesHistory(t *testing.T) {
	s := newTestServerWithProxy(t)
	s.hist = history.New(t.TempDir())

	_, _, err := s.hist.Save(history.SaveInput{
		AppRunID:  "run-1",
		StartedAt: 1700000000000,
		Reason:    "manual",
		Flows: []history.FlowInput{
			{
				Flow: &proxy.Flow{
					ID:         "hist-f1",
					Method:     "POST",
					URL:        "https://api.example.com/v1/orders",
					Host:       "api.example.com",
					StatusCode: 201,
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Save history: %v", err)
	}

	rec := httptest.NewRecorder()
	s.handleAIMentions(rec, httptest.NewRequest(http.MethodGet, "/api/ai/mentions?kind=flow&q=orders", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/ai/mentions?kind=flow = %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Items []aiMentionItem `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("Unmarshal: %v", err)
	}
	if len(resp.Items) != 1 {
		t.Fatalf("期望命中 1 条历史抓包，实得 %+v", resp.Items)
	}
	if resp.Items[0].ID != "hist-f1" || resp.Items[0].Batch == "" || resp.Items[0].BatchLabel == "" {
		t.Fatalf("历史抓包 mention 字段不完整: %+v", resp.Items[0])
	}
}

func TestReadFlowImageToolAndFallback(t *testing.T) {
	s := newTestServerWithProxy(t)
	pngBytes, _ := base64.StdEncoding.DecodeString(tinyPNG64)

	// 1. gzip 压缩的 PNG 响应 -> 自动解压并嗅探 1x1 尺寸与原生注入
	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	_, _ = gw.Write(pngBytes)
	_ = gw.Close()

	// 2. SVG 响应 -> 返回 UTF-8 源码文本
	svgText := `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>`

	// 3. BMP 响应 -> 返回尺寸与 MIME 元信息提示不支持原生识图
	bmpBytes := make([]byte, 30)
	bmpBytes[0], bmpBytes[1] = 'B', 'M'
	bmpBytes[18] = 32 // width = 32
	bmpBytes[22] = 16 // height = 16

	// 4. 超 5MB PNG 响应 -> 返回尺寸与超限元信息
	oversizedPNG := make([]byte, ai.MaxImageBytes+64)
	copy(oversizedPNG, pngBytes)

	flowsJSON, err := json.Marshal([]*proxy.Flow{
		{
			ID:             "img-png-gz",
			Method:         "GET",
			URL:            "https://cdn.example.com/avatar.png",
			StatusCode:     200,
			RespHeaders:    [][2]string{{"Content-Type", "image/png"}, {"Content-Encoding", "gzip"}},
			RespBodyBase64: base64.StdEncoding.EncodeToString(gzBuf.Bytes()),
		},
		{
			ID:          "img-svg",
			Method:      "GET",
			URL:         "https://cdn.example.com/logo.svg",
			StatusCode:  200,
			RespHeaders: [][2]string{{"Content-Type", "image/svg+xml"}},
			RespBody:    svgText,
		},
		{
			ID:             "img-bmp",
			Method:         "GET",
			URL:            "https://cdn.example.com/icon.bmp",
			StatusCode:     200,
			RespHeaders:    [][2]string{{"Content-Type", "image/bmp"}},
			RespBodyBase64: base64.StdEncoding.EncodeToString(bmpBytes),
		},
		{
			ID:             "img-huge",
			Method:         "GET",
			URL:            "https://cdn.example.com/huge.png",
			StatusCode:     200,
			RespHeaders:    [][2]string{{"Content-Type", "image/png"}},
			RespBodyBase64: base64.StdEncoding.EncodeToString(oversizedPNG),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	tab, err := s.importTabs.OpenMemory(string(flowsJSON), "images.json", "flow")
	if err != nil {
		t.Fatalf("导入测试会话失败: %v", err)
	}

	tool := s.aiToolReadFlowImage()

	// 验证 PNG + gzip 解码与多模态注入（OpenMemory 导入后依次编号为 f-1..f-4）
	msg1, imgs1, err := tool.RunWithImages(context.Background(), json.RawMessage(`{"flowId":"f-1","source":`+jsonStr(tab.ID)+`}`))
	if err != nil || len(imgs1) != 1 || imgs1[0].MIME != "image/png" || imgs1[0].DataBase64 != tinyPNG64 {
		t.Fatalf("PNG 解码读取失败: err=%v msg=%q imgs=%+v", err, msg1, imgs1)
	}
	if !strings.Contains(msg1, "1x1") {
		t.Fatalf("PNG 元信息应包含尺寸 1x1: %s", msg1)
	}

	// 验证 get_flow 对图片响应输出引导提示
	fPNG, _, err := s.resolveFlowByIDAndSource("f-1", tab.ID)
	if err != nil {
		t.Fatal(err)
	}
	detailOut := s.renderFlowDetailFromSource(fPNG, tab.ID, nil)
	if !strings.Contains(detailOut, "read_flow_image") {
		t.Fatalf("get_flow 遇图应提示调用 read_flow_image: %s", detailOut)
	}

	// 验证 SVG 返回源码且不带 ImageRef
	msg2, imgs2, err := tool.RunWithImages(context.Background(), json.RawMessage(`{"flowId":"f-2","source":`+jsonStr(tab.ID)+`}`))
	if err != nil || len(imgs2) != 0 || !strings.Contains(msg2, "<circle") {
		t.Fatalf("SVG 应返回 XML 源码: err=%v imgs=%d msg=%s", err, len(imgs2), msg2)
	}

	// 验证 BMP 返回元信息且不带 ImageRef
	msg3, imgs3, err := tool.RunWithImages(context.Background(), json.RawMessage(`{"flowId":"f-3","source":`+jsonStr(tab.ID)+`}`))
	if err != nil || len(imgs3) != 0 || !strings.Contains(msg3, "image/bmp") || !strings.Contains(msg3, "32x16") {
		t.Fatalf("BMP 应返回格式与 32x16 尺寸元信息: err=%v imgs=%d msg=%s", err, len(imgs3), msg3)
	}

	// 验证超 5MB 大图返回超限元信息且不带 ImageRef
	msg4, imgs4, err := tool.RunWithImages(context.Background(), json.RawMessage(`{"flowId":"f-4","source":`+jsonStr(tab.ID)+`}`))
	if err != nil || len(imgs4) != 0 || !strings.Contains(msg4, "超过单张上限") {
		t.Fatalf("超限大图应返回体积超限提示: err=%v imgs=%d msg=%s", err, len(imgs4), msg4)
	}

	// 验证外部 MCP 白名单不包含 read_flow_image
	for _, name := range mcpExposedToolNames {
		if name == "read_flow_image" {
			t.Fatal("read_flow_image 不应暴露给纯文本外部 MCP 白名单")
		}
	}
}

func TestAIQuestionCardExpandAndCustomJS(t *testing.T) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("本机未安装 node，跳过 JS 行为子测")
	}
	cardsBytes, err := uiFS.ReadFile("web/js/ai_cards_tasks.js")
	if err != nil {
		t.Fatalf("读取 ai_cards_tasks.js 失败: %v", err)
	}

	harness := `
const assert = require('assert');
const vm = require('vm');

function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    _className: '',
    get className(){ return Array.from(this.classList._set).join(' '); },
    set className(v){ this._className = String(v || ''); this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean)); },
    dataset: {},
    attrs: {},
    style: {},
    children: [],
    childNodes: [],
    parentNode: null,
    disabled: false,
    type: '',
    value: '',
    placeholder: '',
    _text: '',
    _html: '',
    classList: {
      _set: new Set(),
      add(c){ String(c).split(/\s+/).filter(Boolean).forEach(x => this._set.add(x)); },
      remove(c){ String(c).split(/\s+/).filter(Boolean).forEach(x => this._set.delete(x)); },
      contains(c){ return this._set.has(c); }
    },
    setAttribute(k, v){ this.attrs[k] = String(v); },
    appendChild(ch){ ch.parentNode = this; this.children.push(ch); this.childNodes.push(ch); return ch; },
    focus(){},
    get textContent(){ return this._text; },
    set textContent(v){ this._text = String(v == null ? '' : v); },
    get innerHTML(){ return this._html; },
    set innerHTML(v){ this._html = String(v || ''); if(v === ''){ this.children = []; this.childNodes = []; } },
    querySelector(sel){ return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel){
      const out = [];
      const clsList = sel.split('.').filter(Boolean);
      const walk = (n) => {
        for(const c of (n.children || [])){
          if(clsList.length && clsList.every(cl => c.classList && c.classList.contains(cl))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  };
  return el;
}

let submitted = null;
const ctx = {
  console, Array, Object, String, Number, Boolean, Set, Map, Math, Date,
  QI18N: { t(k){ return k; } },
  qSvg(){ return ''; },
  qIcon(){ return ''; },
  aiEl(tag, cls, txt){ const e = makeEl(tag); if(cls) e.className = cls; if(txt !== undefined) e.textContent = txt; return e; },
  aiTurnEnsure(){ return null; },
  aiTurnAppend(){},
  aiScroll(){},
  aiDispatchItem(item){ submitted = item; },
  aiS: { conversationId: 'c1', flowIds: [], permission: 'approve' },
  document: {
    createElement(tag){ return makeEl(tag); },
    getElementById(){ return null; }
  }
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(cardsSrc, ctx);

const qObj = {
  id: 'ask_1',
  title: '确认配置',
  questions: [
    { id: 'q1', title: '环境', type: 'single', options: [{ value: 'prod', label: '生产' }, { value: 'test', label: '测试' }] },
    { id: 'q2', title: '模块', type: 'multiple', options: [{ value: 'http', label: 'HTTP' }, { value: 'ws', label: 'WS' }] }
  ]
};
const card = ctx.aiQuestionCard(qObj, { convId: 'c1' });
// 1. 默认分步视图仅展示 1 题，点击「展开全部」后同屏展示 2 题
assert.strictEqual(card.querySelectorAll('.ai-ask-qblock').length, 1);
const modeBtn = card.querySelector('.ai-ask-toggle');
assert.ok(modeBtn, '缺少展开全部按钮');
modeBtn.onclick();
assert.strictEqual(card.querySelectorAll('.ai-ask-qblock').length, 2);

// 2. 单选切换自定义输入（未显式传 allowCustom 也默认启用），多选同时勾选预设 + 自定义输入
const customBtns = card.querySelectorAll('.ai-ask-opt.is-custom');
assert.strictEqual(customBtns.length, 2);
customBtns[0].onclick();
card.querySelectorAll('.ai-ask-custom')[0].value = '灰度环境';
card.querySelectorAll('.ai-ask-custom')[0].oninput();

const allOpts = card.querySelectorAll('.ai-ask-opt');
// q2 的第一个预设选项（索引 3：q1 2预设+1自定义=3）
allOpts[3].onclick();
card.querySelectorAll('.ai-ask-opt.is-custom')[1].onclick();
card.querySelectorAll('.ai-ask-custom')[1].value = 'gRPC';
card.querySelectorAll('.ai-ask-custom')[1].oninput();

// 3. 提交后默认折叠摘要，点击「展开选项」高亮已选预设与自定义回答
card.querySelector('.primary').onclick();
assert.ok(submitted && submitted.questionResponse);
assert.strictEqual(submitted.questionResponse.answers.q1, '灰度环境');
assert.strictEqual(JSON.stringify(submitted.questionResponse.answers.q2), '["http","gRPC"]');
assert.strictEqual(card.querySelectorAll('.ai-ask-detail').length, 0);

const expandOptsBtn = card.querySelector('.ai-ask-toggle');
expandOptsBtn.onclick();
assert.strictEqual(card.querySelectorAll('.ai-ask-detail').length, 1);
assert.strictEqual(card.querySelectorAll('.ai-ask-opt.is-ro.on').length, 3);
assert.strictEqual(card.querySelectorAll('.ai-ask-custom-ro').length, 2);
`
	tmpFile := filepath.Join(t.TempDir(), "test_ask_card.js")
	fullJS := "const cardsSrc = " + jsonStr(string(cardsBytes)) + ";\n" + harness
	if err := os.WriteFile(tmpFile, []byte(fullJS), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(nodeBin, tmpFile)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Node AIQuestionCard 测试失败: %v\n%s", err, string(out))
	}
}
