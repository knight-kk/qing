package uisrv

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"qing/core/internal/ai"
	"qing/core/internal/i18n"
)

const (
	aiTitleGenTimeout = 25 * time.Second
	aiTitleMaxRunes   = 48
)

const aiTitleSystemPrompt = "你是抓包与网络调试助手的对话标题生成器。请根据提供的抓包摘要与对话内容，提炼一个简洁、具体的对话标题。\n" + // i18n-ignore
	"严格遵守以下规则：\n" + // i18n-ignore
	"1. 仅输出标题文本本身，禁止包含引号、书名号、Markdown 标记、序号或任何解释说明。\n" + // i18n-ignore
	"2. 严格跟随用户提问的主要语言：中文控制在 10–18 个汉字，英文控制在 4–8 个单词，日文/韩文保持同等精炼短语。\n" + // i18n-ignore
	"3. 优先提炼核心排障目标、接口路径/域名、异常状态码或协议特征（例如「登录接口 401 鉴权排查」或「Debug OAuth Token Refresh 401」）。\n" + // i18n-ignore
	"4. 结尾不要加句号、感叹号或问号。" // i18n-ignore

// cleanGeneratedTitle 清洗模型输出的原始标题：剥离思维链标签、首尾引号/括号与句末标点。
func cleanGeneratedTitle(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// 剥离部分兼容网关混入正文的 <think>...</think> 推理块。
	for {
		lo := strings.ToLower(s)
		start := strings.Index(lo, "<think>")
		if start < 0 {
			break
		}
		end := strings.Index(lo[start+7:], "</think>")
		if end < 0 {
			s = strings.TrimSpace(s[:start])
			break
		}
		s = strings.TrimSpace(s[:start] + " " + s[start+7+end+8:])
	}

	var picked string
	for _, ln := range strings.Split(s, "\n") {
		t := strings.TrimSpace(ln)
		if t == "" || strings.HasPrefix(t, "```") {
			continue
		}
		picked = t
		break
	}
	if picked == "" {
		return ""
	}

	picked = strings.TrimLeft(picked, "#*-•> \t")
	for _, pfx := range []string{"标题：", "标题:", "Title:", "Title：", "title:", "title："} { // i18n-ignore
		if strings.HasPrefix(picked, pfx) {
			picked = strings.TrimSpace(strings.TrimPrefix(picked, pfx))
			break
		}
	}

	for {
		prev := picked
		picked = strings.TrimSpace(picked)
		picked = strings.Trim(picked, "\"'`“”‘’「」『』《》【】[]()") // i18n-ignore
		picked = strings.TrimRight(picked, "。．.!！?？;；:：,，")   // i18n-ignore
		if picked == prev {
			break
		}
	}

	picked = strings.Join(strings.Fields(picked), " ")
	if picked == "" {
		return ""
	}
	if utf8.RuneCountInString(picked) > aiTitleMaxRunes {
		runes := []rune(picked)
		picked = strings.TrimSpace(string(runes[:aiTitleMaxRunes]))
		picked = strings.TrimRight(picked, "。．.!！?？;；:：,，-_/|") // i18n-ignore
	}
	return picked
}

func aiTruncateRunes(raw string, maxRunes int) string {
	s := strings.Join(strings.Fields(strings.TrimSpace(raw)), " ")
	if s == "" || maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes]) + "…"
}

// buildTitlePrompt 聚合首轮（及多轮重生成时的末轮）提问、抓包会话摘要与助手回复要点。
func buildTitlePrompt(rec *aiConvRecord) []ai.Message {
	var b strings.Builder
	if rec != nil && len(rec.FlowSnaps) > 0 {
		b.WriteString("【关联抓包会话】\n") // i18n-ignore
		limit := len(rec.FlowSnaps)
		if limit > 5 {
			limit = 5
		}
		for i := 0; i < limit; i++ {
			f := rec.FlowSnaps[i]
			method := strings.TrimSpace(f.Method)
			if method == "" {
				method = "REQ"
			}
			u := aiTruncateRunes(f.URL, 120)
			if u == "" {
				u = f.ID
			}
			if f.StatusCode > 0 {
				fmt.Fprintf(&b, "- %s %s -> %d\n", method, u, f.StatusCode)
			} else {
				fmt.Fprintf(&b, "- %s %s\n", method, u)
			}
		}
		b.WriteByte('\n')
	}

	if rec != nil && len(rec.Turns) > 0 {
		first := rec.Turns[0]
		q1 := aiTruncateRunes(first.Question, 600)
		if q1 == "" && len(first.Images) > 0 {
			q1 = "[图片附件]" // i18n-ignore
		}
		if q1 != "" {
			b.WriteString("【首轮用户提问】\n") // i18n-ignore
			b.WriteString(q1)
			b.WriteString("\n\n")
		}
		if ans1 := summarizeTurnBlocksForTitle(first, 800); ans1 != "" {
			b.WriteString("【首轮助手结论】\n") // i18n-ignore
			b.WriteString(ans1)
			b.WriteString("\n\n")
		}
		if len(rec.Turns) > 1 {
			last := rec.Turns[len(rec.Turns)-1]
			if qLast := aiTruncateRunes(last.Question, 400); qLast != "" {
				b.WriteString("【最新一轮提问】\n") // i18n-ignore
				b.WriteString(qLast)
				b.WriteString("\n\n")
			}
			if ansLast := summarizeTurnBlocksForTitle(last, 400); ansLast != "" {
				b.WriteString("【最新一轮结论】\n") // i18n-ignore
				b.WriteString(ansLast)
				b.WriteString("\n\n")
			}
		}
	}

	userText := strings.TrimSpace(b.String())
	if userText == "" && rec != nil {
		userText = rec.Meta.Title
	}
	return []ai.Message{
		{Role: ai.RoleSystem, Content: aiTitleSystemPrompt},
		{Role: ai.RoleUser, Content: userText},
	}
}

func summarizeTurnBlocksForTitle(t aiConvTurn, maxRunes int) string {
	var texts []string
	var tools []string
	seenTool := map[string]bool{}
	for _, blk := range t.Blocks {
		switch blk.Type {
		case "text":
			if s := strings.TrimSpace(blk.Content); s != "" {
				texts = append(texts, s)
			}
		case "tool":
			if blk.Tool != "" && !seenTool[blk.Tool] {
				seenTool[blk.Tool] = true
				tools = append(tools, blk.Tool)
			}
		}
	}
	if len(texts) > 0 {
		return aiTruncateRunes(strings.Join(texts, "\n"), maxRunes)
	}
	if len(tools) > 0 {
		return aiTruncateRunes("已调用工具："+strings.Join(tools, ", "), maxRunes) // i18n-ignore
	}
	return ""
}

func (a *Server) generateConvTitleSync(ctx context.Context, prof ai.Profile, apiKey string, rec *aiConvRecord) (string, error) {
	if a.aiClient == nil {
		return "", errors.New("ai client unavailable")
	}
	// 标题生成无需工具声明与深度思考档位，避免推理模型耗时过长。
	profCopy := prof
	profCopy.ReasoningEffort = ""
	msgs := buildTitlePrompt(rec)
	maxTok := 96
	temp := 0.3
	res, err := a.aiClient.StreamChat(ctx, profCopy, apiKey, ai.ChatRequest{
		Model:       profCopy.Model,
		Messages:    msgs,
		MaxTokens:   &maxTok,
		Temperature: &temp,
	}, nil)
	if err != nil {
		return "", err
	}
	title := cleanGeneratedTitle(res.Content)
	if title == "" {
		return "", errors.New("empty generated title")
	}
	return title, nil
}

// triggerAutoConvTitle 在首轮对话落库后派生独立后台协程生成摘要标题，不阻塞主 SSE 流收尾。
func (a *Server) triggerAutoConvTitle(convID string, prof ai.Profile, apiKey string) {
	if strings.TrimSpace(convID) == "" || strings.TrimSpace(prof.BaseURL) == "" || strings.TrimSpace(prof.Model) == "" {
		return
	}
	a.aiTitleWG.Add(1)
	go func() {
		defer a.aiTitleWG.Done()
		store := a.getAIConvStore()
		rec, ok := store.getConv(convID)
		if !ok || rec == nil || rec.Meta.TitleLocked || rec.Meta.Kind == aiConvKindTask {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), aiTitleGenTimeout)
		defer cancel()
		title, err := a.generateConvTitleSync(ctx, prof, apiKey, rec)
		if err != nil || title == "" {
			return
		}
		store.applyAutoTitle(convID, title, false)
	}()
}

// waitAITitleTasks 等待所有后台异步标题生成协程退出（供单测同步断言）。
func (a *Server) waitAITitleTasks() {
	a.aiTitleWG.Wait()
}

// handleAIConvTitle 处理 POST /api/ai/conversations/{id}/title，支持用户在侧栏右键手动重新生成标题。
func (a *Server) handleAIConvTitle(w http.ResponseWriter, r *http.Request, convID string) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	locale := a.RequestLocale(r)
	store := a.getAIConvStore()
	rec, ok := store.getConv(convID)
	if !ok || rec == nil {
		http.Error(w, a.tReq(r, i18n.KeyCoreErrRecordNotFound), http.StatusNotFound)
		return
	}
	if rec.Meta.Kind == aiConvKindTask {
		http.Error(w, a.tReq(r, i18n.KeyCoreErrAiTaskTitleFixed), http.StatusBadRequest)
		return
	}

	cfg := a.aiStore.Snapshot()
	profID := strings.TrimSpace(rec.Meta.ProfileID)
	if profID == "" {
		profID = cfg.ActiveID
	}
	prof, found := a.aiStore.GetProfile(profID)
	if !found || strings.TrimSpace(prof.BaseURL) == "" {
		profID = cfg.ActiveID
		prof, found = a.aiStore.GetProfile(profID)
	}
	if !found || strings.TrimSpace(prof.BaseURL) == "" {
		http.Error(w, a.tReq(r, i18n.KeyCoreErrAiNoProfile), http.StatusBadRequest)
		return
	}
	if m := strings.TrimSpace(rec.Meta.Model); m != "" {
		prof.Model = m
	}
	if strings.TrimSpace(prof.Model) == "" {
		http.Error(w, a.tReq(r, i18n.KeyCoreErrAiNoModel), http.StatusBadRequest)
		return
	}
	key, _ := a.aiStore.ResolveKey(profID)

	ctx, cancel := context.WithTimeout(r.Context(), aiTitleGenTimeout)
	defer cancel()
	title, err := a.generateConvTitleSync(ctx, prof, key, rec)
	if err != nil {
		http.Error(w, i18n.T(locale, i18n.KeyCoreErrAiTitleGenFail, "err", err.Error()), http.StatusBadGateway)
		return
	}
	meta, updated := store.applyAutoTitle(convID, title, true)
	if !updated {
		http.Error(w, a.tReq(r, i18n.KeyCoreErrRecordNotFound), http.StatusNotFound)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "meta": meta})
}
