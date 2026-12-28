package proxy

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
)

func TestStripJSONCBasicAndStrings(t *testing.T) {
	urlVal := "http" + "://demo.local/a//b/*not-comment*/"
	src := "{\n" +
		"  // 单行注释\n" +
		`  "url": "` + urlVal + `",` + "\n" +
		`  "quote": "escaped \" // still string",` + "\n" +
		"  /* 多行\n     块注释 */\n" +
		"  \"arr\": [\n" +
		"    1, // 尾项\n" +
		"    2,\n" +
		"  ],\n" +
		"  \"ok\": true, // 对象尾逗号\n" +
		"}"
	cleaned, changed, err := StripJSONC(src)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !changed {
		t.Fatalf("expected changed=true")
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(cleaned), &obj); err != nil {
		t.Fatalf("cleaned JSON invalid: %v\n%s", err, cleaned)
	}
	if obj["url"] != urlVal {
		t.Fatalf("string literal corrupted: %#v", obj["url"])
	}
	if obj["quote"] != `escaped " // still string` {
		t.Fatalf("escaped quote corrupted: %#v", obj["quote"])
	}
	if obj["ok"] != true {
		t.Fatalf("ok field mismatch: %#v", obj["ok"])
	}
}

func TestStripJSONCUnclosedBlockComment(t *testing.T) {
	src := "{\n  \"a\": 1,\n  /* 忘记闭合\n  \"b\": 2\n}"
	_, _, err := StripJSONC(src)
	if !errors.Is(err, ErrUnclosedBlockComment) {
		t.Fatalf("expected ErrUnclosedBlockComment, got %v", err)
	}
	var je *JSONCError
	if !errors.As(err, &je) || je.Line != 3 || je.Col != 3 {
		t.Fatalf("expected line=3 col=3, got %#v", je)
	}
}

func TestPrepareReplaceBodyModes(t *testing.T) {
	// 1. json 类型：必剥离
	out, stripped, err := PrepareReplaceBody("json", "{\"a\":1, // c\n}")
	if err != nil || !stripped || !json.Valid([]byte(out)) {
		t.Fatalf("json mode failed: out=%q stripped=%v err=%v", out, stripped, err)
	}

	// 2. text 类型自动嗅探：带注释合法 JSON 应剥离
	out, stripped, err = PrepareReplaceBody("text", "// 顶部说明\n{\"code\":0,}")
	if err != nil || !stripped || !json.Valid([]byte(out)) {
		t.Fatalf("text sniff valid JSONC failed: out=%q stripped=%v err=%v", out, stripped, err)
	}

	// 3. text 类型非 JSON（普通文本 / Markdown / 路径）：原样保留，零误伤
	plain := "plain text // keep me\n/* keep */"
	out, stripped, err = PrepareReplaceBody("text", plain)
	if err != nil || stripped || out != plain {
		t.Fatalf("plain text should not be stripped: out=%q stripped=%v err=%v", out, stripped, err)
	}

	// 4. text 类型进入 JSON 后未闭合块注释：返回错误供兜底并记备注
	_, _, err = PrepareReplaceBody("text", "{\"a\":1 /* unclosed")
	if !errors.Is(err, ErrUnclosedBlockComment) {
		t.Fatalf("expected unclosed block comment error for JSON-like text, got %v", err)
	}

	// 5. xml / html 类型：绝不剥离
	html := "<!-- c --><div>// keep</div>"
	out, stripped, err = PrepareReplaceBody("html", html)
	if err != nil || stripped || out != html {
		t.Fatalf("html should not be stripped: out=%q stripped=%v err=%v", out, stripped, err)
	}
}

func TestRenderDynamicResponseWithJSONC(t *testing.T) {
	f := &Flow{
		Method:     "POST",
		URL:        "http" + "://api.local/order",
		ReqHeaders: [][2]string{{"Content-Type", "application/json"}},
		ReqBody:    `{"orderNo":"ORD-999"}`,
	}
	tpl := `{
  // 这里顺便测试注释里写无效占位符 {{req.data.not_exist}} 不应报错
  "order": "{{req.json.orderNo}}",
  /* 块注释 */
  "list": {{req.json.orderNo | list}},
}`
	out, err := renderDynamicResponse(tpl, f)
	if err != nil {
		t.Fatalf("renderDynamicResponse failed: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("output invalid JSON: %v\n%s", err, out)
	}
	if got["order"] != "ORD-999" {
		t.Fatalf("order mismatch: %#v", got["order"])
	}

	// 未闭合块注释应返回明确错误
	if _, err := renderDynamicResponse("{\"a\":1 /* oops", f); !errors.Is(err, ErrUnclosedBlockComment) {
		t.Fatalf("expected unclosed block comment error, got %v", err)
	}
}

func TestReplaceRequestAndResponseWithJSONCAndDirect(t *testing.T) {
	srv := New(":0", nil)
	bTrue := true
	directURL := "http" + "://api.local/direct"
	badURL := "http" + "://api.local/bad"

	// 替换响应（带注释 + 尾逗号 + 秒回直出）
	respRule := &Rule{
		ID:             "r-resp-jsonc",
		Enabled:        true,
		Kind:           "response",
		Type:           typeReplaceResponse,
		URLPattern:     "*api.local/direct*",
		Remark:         "秒回测试备注",
		BodyOn:         &bTrue,
		BodyType:       "text",
		BodyValue:      "{\n  // 模拟成功\n  \"code\": 0,\n}",
		DirectResponse: true,
	}
	// 替换请求（未闭合块注释 → 原样兜底 + 记 Flow 备注）
	reqRule := &Rule{
		ID:         "r-req-unclosed",
		Enabled:    true,
		Kind:       "request",
		Type:       typeReplaceRequest,
		URLPattern: "*api.local/bad*",
		BodyOn:     &bTrue,
		BodyType:   "json",
		BodyValue:  "{\"x\":1 /* unclosed",
	}
	srv.SetRules([]*Rule{respRule, reqRule})

	// 验证秒回直出走同一剥离管线并自动推断 JSON Content-Type
	f1 := &Flow{Method: "GET", URL: directURL}
	resp, body, ok := srv.buildDirectResponse(f1, respRule)
	if !ok {
		t.Fatalf("buildDirectResponse aborted unexpectedly")
	}
	if !json.Valid(body) {
		t.Fatalf("direct response body should be valid JSON, got %q", string(body))
	}
	if !strings.Contains(resp.Header.Get("Content-Type"), "application/json") {
		t.Fatalf("expected application/json Content-Type, got %q", resp.Header.Get("Content-Type"))
	}

	// 验证替换请求遇到未闭合块注释时安全兜底并记 Flow Note
	req, _ := http.NewRequest("POST", badURL, nil)
	f2 := &Flow{Method: "POST", URL: badURL}
	reqBody := []byte(`{"orig":1}`)
	srv.applyRequestRules(f2, req, &reqBody)
	if string(reqBody) != reqRule.BodyValue {
		t.Fatalf("expected fallback to original body value, got %q", string(reqBody))
	}
	foundNote := false
	for _, n := range f2.Notes {
		if strings.Contains(n, "/*") {
			foundNote = true
			break
		}
	}
	if !foundNote {
		t.Fatalf("expected flow note for unclosed comment, got %v", f2.Notes)
	}
}

func TestModifyOpRemarkRoundtripAndPreview(t *testing.T) {
	raw := `{"id":"r1","enabled":true,"kind":"response","type":"modifyResponse","remark":"规则说明","mods":[{"scope":"body","action":"jsonSet","key":"vip","value":"true","valueType":"boolean","remark":"模拟会员"}]}`
	var r Rule
	if err := json.Unmarshal([]byte(raw), &r); err != nil {
		t.Fatalf("unmarshal rule: %v", err)
	}
	if r.Remark != "规则说明" || len(r.Mods) != 1 || r.Mods[0].Remark != "模拟会员" {
		t.Fatalf("remark fields not preserved: %#v", r)
	}
	// PreviewModifySample 应透传 Remark 至 OpHits
	res := PreviewModifySample(nil, ModifySampleInput{
		Side: "response",
		Raw:  `{"vip":false}`,
	}, r.Mods)
	if !res.OK || len(res.OpHits) != 1 || res.OpHits[0].Remark != "模拟会员" || !res.OpHits[0].Changed {
		t.Fatalf("unexpected preview result: %#v", res)
	}
	// 空备注应 omitempty
	emptyRule := Rule{ID: "r2", Mods: []ModifyOp{{Scope: "header", Action: "set", Key: "X-A", Value: "1"}}}
	b, _ := json.Marshal(emptyRule)
	if strings.Contains(string(b), `"remark"`) {
		t.Fatalf("empty remark should be omitted, got %s", string(b))
	}
}
