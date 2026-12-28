package proxy

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"

	"qing/core/internal/i18n"
)

// ErrUnclosedBlockComment 表示 JSONC 文本中存在未闭合的 /* 块注释。
var ErrUnclosedBlockComment = errors.New("unclosed block comment /*")

// JSONCError 携带未闭合块注释的行列定位，便于运行态提示与测试断言。
type JSONCError struct {
	Line int
	Col  int
	Err  error
}

func (e *JSONCError) Error() string {
	if e == nil {
		return ""
	}
	return i18n.TActive(i18n.KeyCoreRewriteJsoncUnclosedErr, "line", e.Line, "col", e.Col)
}

func (e *JSONCError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// StripJSONC 剥离标准 JSONC 注释（// 单行注释与 /* */ 块注释）以及对象/数组末尾尾逗号。
// 字符串字面量内部的 //、/*、*/ 与逗号一律原样保留。
// 返回值：cleaned=剥离后的文本，changed=是否移除了注释或尾逗号，err=语法级错误（未闭合 /*）。
func StripJSONC(src string) (cleaned string, changed bool, err error) {
	if src == "" {
		return "", false, nil
	}
	raw := src
	bomStripped := false
	if strings.HasPrefix(raw, "\xef\xbb\xbf") {
		raw = raw[3:]
		bomStripped = true
	}

	// 第一遍：剥离字符串外的 // 与 /* */ 注释。
	var b strings.Builder
	b.Grow(len(raw))
	n := len(raw)
	inStr := false
	hadComments := false
	line, col := 1, 1

	advancePos := func(ch byte) {
		if ch == '\n' {
			line++
			col = 1
		} else {
			col++
		}
	}

	for i := 0; i < n; {
		ch := raw[i]
		if inStr {
			b.WriteByte(ch)
			advancePos(ch)
			if ch == '\\' && i+1 < n {
				i++
				b.WriteByte(raw[i])
				advancePos(raw[i])
				i++
				continue
			}
			if ch == '"' {
				inStr = false
			}
			i++
			continue
		}

		if ch == '"' {
			inStr = true
			b.WriteByte(ch)
			advancePos(ch)
			i++
			continue
		}

		// 单行注释 // ...
		if ch == '/' && i+1 < n && raw[i+1] == '/' {
			hadComments = true
			i += 2
			col += 2
			for i < n && raw[i] != '\n' && raw[i] != '\r' {
				i++
				col++
			}
			continue
		}

		// 块注释 /* ... */
		if ch == '/' && i+1 < n && raw[i+1] == '*' {
			hadComments = true
			startLine, startCol := line, col
			i += 2
			col += 2
			closed := false
			hasNewline := false
			for i < n {
				if raw[i] == '*' && i+1 < n && raw[i+1] == '/' {
					i += 2
					col += 2
					closed = true
					break
				}
				if raw[i] == '\n' {
					hasNewline = true
				}
				advancePos(raw[i])
				i++
			}
			if !closed {
				return src, false, &JSONCError{Line: startLine, Col: startCol, Err: ErrUnclosedBlockComment}
			}
			// 块注释替换为单个换行或空格，防止相邻 token 意外粘连（如 true/*c*/false）。
			if hasNewline {
				b.WriteByte('\n')
			} else {
				b.WriteByte(' ')
			}
			continue
		}

		b.WriteByte(ch)
		advancePos(ch)
		i++
	}

	noComments := b.String()

	// 第二遍：在无注释串上移除对象/数组闭合前的尾逗号（支持多层嵌套与空白跨行）。
	var out strings.Builder
	out.Grow(len(noComments))
	m := len(noComments)
	inStr = false
	hadTrailingComma := false
	for i := 0; i < m; i++ {
		ch := noComments[i]
		if inStr {
			out.WriteByte(ch)
			if ch == '\\' && i+1 < m {
				i++
				out.WriteByte(noComments[i])
				continue
			}
			if ch == '"' {
				inStr = false
			}
			continue
		}
		if ch == '"' {
			inStr = true
			out.WriteByte(ch)
			continue
		}
		if ch == ',' {
			j := i + 1
			for j < m && (noComments[j] == ' ' || noComments[j] == '\t' || noComments[j] == '\r' || noComments[j] == '\n') {
				j++
			}
			if j < m && (noComments[j] == '}' || noComments[j] == ']') {
				hadTrailingComma = true
				continue
			}
		}
		out.WriteByte(ch)
	}

	if !hadComments && !hadTrailingComma {
		return src, false, nil
	}
	res := out.String()
	if bomStripped {
		return res, true, nil
	}
	return res, true, nil
}

// looksLikeJSONCStart 判断文本去除前置空白/BOM 后，是否可能是一段 JSON / JSONC 对象或数组。
func looksLikeJSONCStart(s string) bool {
	s = strings.TrimPrefix(s, "\xef\xbb\xbf")
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	if s[0] == '{' || s[0] == '[' {
		return true
	}
	if strings.HasPrefix(s, "//") || strings.HasPrefix(s, "/*") {
		return true
	}
	return false
}

// firstNonCommentByte 返回跳过前置空白与已闭合注释后的首个非空白字节（未闭合前也能判定是否已进入对象/数组）。
func firstNonCommentByte(s string) byte {
	s = strings.TrimPrefix(s, "\xef\xbb\xbf")
	n := len(s)
	for i := 0; i < n; {
		ch := s[i]
		if ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' {
			i++
			continue
		}
		if ch == '/' && i+1 < n && s[i+1] == '/' {
			i += 2
			for i < n && s[i] != '\n' && s[i] != '\r' {
				i++
			}
			continue
		}
		if ch == '/' && i+1 < n && s[i+1] == '*' {
			i += 2
			closed := false
			for i < n {
				if s[i] == '*' && i+1 < n && s[i+1] == '/' {
					i += 2
					closed = true
					break
				}
				i++
			}
			if !closed {
				return 0
			}
			continue
		}
		return ch
	}
	return 0
}

// PrepareReplaceBody 在替换请求体 / 替换响应体生效前处理 JSONC 注释与尾逗号：
//   - bodyType == "json"：强制走 StripJSONC（未闭合 /* 返回错误供调用方兜底并记备注）；
//   - bodyType == "text" 或空：自动嗅探——若剥离注释/尾逗号后为合法 JSON 对象或数组则采用剥离结果，
//     否则（纯文本、URL、Markdown 等）原样返回；若已进入 JSON 结构但遇到未闭合 /* 则返回错误；
//   - 其他类型（xml / html / file / empty 等）：原样返回。
func PrepareReplaceBody(bodyType, raw string) (out string, stripped bool, err error) {
	bt := strings.ToLower(strings.TrimSpace(bodyType))
	switch bt {
	case "json":
		cleaned, changed, err := StripJSONC(raw)
		if err != nil {
			return raw, false, err
		}
		if !changed {
			return raw, false, nil
		}
		return cleaned, true, nil

	case "", bodyTypeText:
		if !looksLikeJSONCStart(raw) {
			return raw, false, nil
		}
		if !strings.Contains(raw, "//") && !strings.Contains(raw, "/*") && !strings.Contains(raw, ",") {
			return raw, false, nil
		}
		cleaned, changed, err := StripJSONC(raw)
		if err != nil {
			first := firstNonCommentByte(raw)
			if first == '{' || first == '[' {
				return raw, false, err
			}
			return raw, false, nil
		}
		if !changed {
			return raw, false, nil
		}
		trimmed := bytes.TrimSpace([]byte(cleaned))
		if len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[') && json.Valid(trimmed) {
			return cleaned, true, nil
		}
		return raw, false, nil

	default:
		return raw, false, nil
	}
}
