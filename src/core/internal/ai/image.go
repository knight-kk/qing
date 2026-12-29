package ai

// 图片附件。
//
// 三件必须说清的事：
// 1. **线上形状**：OpenAI 多模态 —— 带图的消息 `content` 变成
// `[{type:"text",text:…},{type:"image_url",image_url:{url:"data:<mime>;base64,…"}}]`；
// 不带图的消息仍是纯字符串（保持与各家兼容）。
// 2. **只发该轮**（用户定板）：历史里的图**不重复发送**，后续轮次只在文本里留一个 `[图片]` 占位。
// 理由：多轮对话把历史图每轮重发会让 token/带宽暴涨，而模型仍知道「那里曾有图」。
// 3. **不进模型历史之外的地方**：`StripImages` 在把对话存回会话历史前把 base64 清掉
// （否则内存里会长期压着几 MB 的 base64）。

import (
	"fmt"
	"strings"
)

// 图片约束（与 SPEC 一致；前端也做同样的校验，这里是**服务端兜底**）。
const (
	MaxImagesPerTurn = 4
	MaxImageBytes    = 5 << 20 // 单张 5MB（按 base64 解码后的原始字节算）
)

// ImageRef 是一张随消息发送的图片。
type ImageRef struct {
	MIME       string `json:"mime"`
	DataBase64 string `json:"dataBase64"`
	// Hash 是内容哈希（前端算，用于历史去重与文件名）。
	Hash string `json:"hash,omitempty"`
	Name string `json:"name,omitempty"`
}

// imagePlaceholder 是「这里曾有图、但这轮不再重发」的占位。
const imagePlaceholder = "[图片]"

// messageToWire 把一个 Message 转成 provider 认识的 JSON 对象。
// keepImages=false 时，图片被替换为文本占位。
func messageToWire(m Message, keepImages bool) map[string]any {
	out := map[string]any{"role": m.Role}
	text := m.Content
	hasImages := len(m.Images) > 0

	switch {
	case !hasImages:
		out["content"] = text
	case !keepImages:
		out["content"] = withImagePlaceholder(text)
	default:
		parts := make([]any, 0, len(m.Images)+1)
		if strings.TrimSpace(text) != "" {
			parts = append(parts, map[string]any{"type": "text", "text": text})
		}
		for _, im := range m.Images {
			parts = append(parts, map[string]any{
				"type": "image_url",
				"image_url": map[string]any{
					"url": "data:" + im.MIME + ";base64," + im.DataBase64,
				},
			})
		}
		if len(parts) == 0 {
			parts = append(parts, map[string]any{"type": "text", "text": imagePlaceholder})
		}
		out["content"] = parts
	}

	if len(m.ToolCalls) > 0 {
		out["tool_calls"] = m.ToolCalls
	}
	if m.ToolCallID != "" {
		out["tool_call_id"] = m.ToolCallID
	}
	if m.Name != "" {
		out["name"] = m.Name
	}
	return out
}

func withImagePlaceholder(text string) string {
	if strings.Contains(text, imagePlaceholder) {
		return text
	}
	if strings.TrimSpace(text) == "" {
		return imagePlaceholder
	}
	return text + " " + imagePlaceholder
}

// WireMessages 按「只保留当前活跃回合内的图片（上限 MaxImagesPerTurn）」把消息转成线上形状。
// 这样同一回合内用户附图与工具读取的抓包图都能完整送达模型，而历史已结束回合自动退化为 `[图片]` 占位。
func WireMessages(msgs []Message) []map[string]any {
	activeStart := 0
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role == RoleAssistant && len(msgs[i].ToolCalls) == 0 {
			activeStart = i + 1
			break
		}
	}
	keepIdx := map[int]bool{}
	remaining := MaxImagesPerTurn
	for i := len(msgs) - 1; i >= activeStart && remaining > 0; i-- {
		if msgs[i].Role == RoleUser && len(msgs[i].Images) > 0 {
			keepIdx[i] = true
			remaining -= len(msgs[i].Images)
		}
	}
	out := make([]map[string]any, 0, len(msgs))
	for i, m := range msgs {
		out = append(out, messageToWire(m, keepIdx[i]))
	}
	return out
}

// HasWireImages 判断当前消息序列发往上游时是否包含活跃的原生图片块。
func HasWireImages(msgs []Message) bool {
	activeStart := 0
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role == RoleAssistant && len(msgs[i].ToolCalls) == 0 {
			activeStart = i + 1
			break
		}
	}
	for i := activeStart; i < len(msgs); i++ {
		if msgs[i].Role == RoleUser && len(msgs[i].Images) > 0 {
			return true
		}
	}
	return false
}

// StripImages 把消息里的图片 base64 清掉（存回会话历史前调用），
// 只在文本里留一个 `[图片]` 占位，避免历史里压着几 MB 的 base64。
func StripImages(msgs []Message) []Message {
	out := make([]Message, len(msgs))
	for i, m := range msgs {
		if len(m.Images) > 0 {
			m.Content = withImagePlaceholder(m.Content)
			m.Images = nil
		}
		out[i] = m
	}
	return out
}

// ValidateImages 做服务端兜底校验：数量、单张大小、MIME 白名单、base64 长度。
func ValidateImages(images []ImageRef) error {
	if len(images) > MaxImagesPerTurn {
		return fmt.Errorf("单轮最多 %d 张图片（收到 %d 张）", MaxImagesPerTurn, len(images))
	}
	for i, im := range images {
		if im.MIME == "" || !strings.HasPrefix(im.MIME, "image/") {
			return fmt.Errorf("第 %d 张图片的类型不支持: %q", i+1, im.MIME)
		}
		switch strings.ToLower(strings.TrimPrefix(im.MIME, "image/")) {
		case "png", "jpeg", "jpg", "webp", "gif":
		default:
			return fmt.Errorf("第 %d 张图片的类型不支持: %q（支持 png/jpeg/webp/gif）", i+1, im.MIME)
		}
		if im.DataBase64 == "" {
			return fmt.Errorf("第 %d 张图片没有数据", i+1)
		}
		// base64 解码后的字节数 ≈ 长度 × 3/4
		if approx := len(im.DataBase64) * 3 / 4; approx > MaxImageBytes {
			return fmt.Errorf("第 %d 张图片约 %d 字节，超过单张上限 %d 字节", i+1, approx, MaxImageBytes)
		}
	}
	return nil
}
