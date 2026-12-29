package uisrv

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"qing/core/internal/proxy"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"qing/core/internal/i18n"
)

// handleFlowDetail 按 id 返回单条会话的完整内容（含 Body），供详情面板按需加载。
// DELETE 时按 id 删除该会话。
//
// ws 子资源：
//
// GET /api/flow/{id}/ws 消息增量（?after=N）+ 挂起项 + 会话压缩状态
// GET|POST /api/flow/{id}/ws/hold 读/写挂起配置
// POST /api/flow/{id}/ws/act 对某条挂起项给出动作（放行 / 放行改写后 / 丢弃）
//
// 判断顺序必须**从长到短**：否则 "/ws" 会先把 "/ws/send" 当成 id 的一部分吃掉。
func (a *Server) handleFlowDetail(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/flow/")
	switch {
	case strings.HasSuffix(id, "/live"):
		a.handleFlowLive(w, r, strings.TrimSuffix(id, "/live"))
		return
	case strings.HasSuffix(id, "/ws/send"):
		a.handleFlowWSSend(w, r, strings.TrimSuffix(id, "/ws/send"))
		return
	case strings.HasSuffix(id, "/ws/hold"):
		a.handleFlowWSHold(w, r, strings.TrimSuffix(id, "/ws/hold"))
		return
	case strings.HasSuffix(id, "/ws/act"):
		a.handleFlowWSAct(w, r, strings.TrimSuffix(id, "/ws/act"))
		return
	case strings.HasSuffix(id, "/wsmsg"):
		a.handleFlowWSMsg(w, r, strings.TrimSuffix(id, "/wsmsg"))
		return
	case strings.HasSuffix(id, "/ws"):
		a.handleFlowWS(w, r, strings.TrimSuffix(id, "/ws"))
		return
	case strings.HasSuffix(id, "/sse"):
		a.handleFlowSSE(w, r, strings.TrimSuffix(id, "/sse"))
		return
	case strings.HasSuffix(id, "/dns"):
		a.handleFlowDNS(w, r, strings.TrimSuffix(id, "/dns"))
		return
	case strings.HasSuffix(id, "/tcp"):
		a.handleFlowTCP(w, r, strings.TrimSuffix(id, "/tcp"))
		return
	case strings.HasSuffix(id, "/cbor"):
		a.handleFlowCBOR(w, r, strings.TrimSuffix(id, "/cbor"))
		return
	case strings.HasSuffix(id, "/body/decoded"):
		a.handleFlowBodyDecoded(w, r, strings.TrimSuffix(id, "/body/decoded"))
		return
	case strings.HasSuffix(id, "/body"):
		a.handleFlowBody(w, r, strings.TrimSuffix(id, "/body"))
		return
	}
	if r.Method == http.MethodDelete {
		n := a.srv.DeleteByIDs([]string{id})
		writeJSON(w, 200, map[string]any{"ok": n > 0, "deleted": n})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	// ?lite=1：64KB 内 UTF-8 文本随首包内联直出，超出 64KB、二进制/图片、落盘体与断点快照仍剥离并由 /body/decoded 按需拉取。
	if strings.TrimSpace(r.URL.Query().Get("lite")) == "1" {
		lite := liteFlowDetail(f)
		a.sniffSpooledOctetStreams(f, lite)
		writeJSON(w, 200, lite)
		return
	}
	writeJSON(w, 200, f)
}

// liteInlineMaxBytes 是 ?lite=1 首包允许直接内联的 UTF-8 文本正文体积上限（64KB）。
// 覆盖绝大多数常规 API JSON/表单/文本，做到 1 次请求秒开；大响应与二进制/图片仍走按需拉取。
const liteInlineMaxBytes = 64 * 1024

// liteFlowDetail 复制一份 Flow：对 ≤64KB 的完整内存 UTF-8 文本正文直接内联，
// 对超大正文、图片/二进制、multipart 原始体及断点快照仍严格剥离（0B），
// 同时保留轻量嗅探类型与体积元数据，避免未拉正文时子视图页签跳动。
// 实时详情与导入文件标签详情共用此口径。
func liteFlowDetail(f *proxy.Flow) *proxy.Flow {
	return liteFlowDetailWithOptions(f, true)
}

// liteFlowDetailStripOnly 保持 0B 严格剥离（不内联正文），供历史批次 FlowLite 零读盘路径使用。
func liteFlowDetailStripOnly(f *proxy.Flow) *proxy.Flow {
	return liteFlowDetailWithOptions(f, false)
}

func isInlineTextCT(ct string) bool {
	low := strings.ToLower(strings.TrimSpace(ct))
	if low == "" {
		return true
	}
	if semi := strings.IndexByte(low, ';'); semi >= 0 {
		low = strings.TrimSpace(low[:semi])
	}
	if strings.Contains(low, "image/svg+xml") {
		return true
	}
	if strings.HasPrefix(low, "image/") ||
		strings.HasPrefix(low, "audio/") ||
		strings.HasPrefix(low, "video/") ||
		strings.HasPrefix(low, "font/") ||
		strings.HasPrefix(low, "multipart/") {
		return false
	}
	for _, kw := range []string{
		"octet-stream", "pdf", "zip", "gzip", "x-tar", "rar", "7z",
		"wasm", "protobuf", "grpc", "msgpack", "cbor", "excel", "msword", "officedocument",
	} {
		if strings.Contains(low, kw) {
			return false
		}
	}
	return true
}

func isInlineUTF8Text(ct, text, sniff string) bool {
	if text == "" || len(text) > liteInlineMaxBytes {
		return false
	}
	if sniff == "image" || sniff == "binary" {
		return false
	}
	if !isInlineTextCT(ct) {
		return false
	}
	if strings.IndexByte(text, 0) >= 0 || !utf8.ValidString(text) {
		return false
	}
	scan := len(text)
	if scan > 512 {
		scan = 512
	}
	bad := 0
	for i := 0; i < scan; i++ {
		b := text[i]
		if b < 7 || (b > 14 && b < 32) {
			bad++
		}
	}
	if scan > 0 && bad*100/scan > 10 {
		return false
	}
	return true
}

func liteFlowDetailWithOptions(f *proxy.Flow, allowInline bool) *proxy.Flow {
	c := *f
	if c.ReqContentType == "" {
		c.ReqContentType = headerValue(f.ReqHeaders, "Content-Type")
	}
	// WS 帧计数与未解密隧道字节会复用 ReqBodySize/RespBodySize；仅当内存或落盘真实持有正文时才标记 Lite，避免前端误拉 /body/decoded 报 404。
	// allowInline=false（历史批次 FlowLite 回退索引摘要时）仅允许非 WS / 非隧道 / 非省略的普通会话凭 BodySize 保持 Lite。
	hasReqData := f.ReqBody != "" || f.ReqBodyRawB64 != "" || f.ReqBodyBase64 != "" || f.ReqBodyFile != ""
	hasReq := !f.IsWebSocket && (hasReqData || (!allowInline && !f.Tunnel && f.ReqBodyOmitted == "" && f.ReqBodySize > 0))
	if !hasReq {
		c.ReqBodyLite = false
	} else {
		if c.ReqBodySniff == "" {
			b64 := f.ReqBodyBase64
			if b64 == "" {
				b64 = f.ReqBodyRawB64
			}
			c.ReqBodySniff = sniffLiteBodyKindWithEnc(c.ReqContentType, headerValue(f.ReqHeaders, "Content-Encoding"), f.ReqBody, b64)
		}
		if c.ReqBodySize == 0 {
			c.ReqBodySize = max(len(f.ReqBody), decodedB64Len(f.ReqBodyBase64), decodedB64Len(f.ReqBodyRawB64), int(f.ReqBodyFileSize))
		}
		inlineReq := allowInline &&
			!f.ReqTruncated &&
			f.ReqBodyFile == "" &&
			f.ReqBodyBase64 == "" &&
			f.ReqBody != "" &&
			len(f.ReqBody) <= liteInlineMaxBytes &&
			(f.ReqBodySize == 0 || f.ReqBodySize <= liteInlineMaxBytes) &&
			isInlineUTF8Text(c.ReqContentType, f.ReqBody, c.ReqBodySniff)
		if inlineReq {
			c.ReqBody = f.ReqBody
			c.ReqBodyRawB64 = ""
			c.ReqBodyBase64 = ""
			c.ReqBodyLite = false
		} else {
			c.ReqBody = ""
			c.ReqBodyRawB64 = ""
			c.ReqBodyBase64 = ""
			c.ReqBodyLite = true
		}
	}
	respCT := f.RespContentType
	if respCT == "" {
		respCT = headerValue(f.RespHeaders, "Content-Type")
	}
	hasRespData := f.RespBody != "" || f.RespBodyBase64 != "" || f.RespBodyFile != ""
	hasResp := !f.IsWebSocket && f.StatusCode != 101 && (hasRespData || (!allowInline && !f.Tunnel && f.RespBodyOmitted == "" && f.RespBodySize > 0))
	if !hasResp {
		c.RespBodyLite = false
	} else {
		if c.RespBodySniff == "" {
			c.RespBodySniff = sniffLiteBodyKindWithEnc(respCT, headerValue(f.RespHeaders, "Content-Encoding"), f.RespBody, f.RespBodyBase64)
		}
		if c.RespBodySize == 0 {
			c.RespBodySize = max(len(f.RespBody), decodedB64Len(f.RespBodyBase64), int(f.RespBodyFileSize))
		}
		inlineResp := allowInline &&
			!f.RespTruncated &&
			f.RespBodyFile == "" &&
			f.RespBody != "" &&
			len(f.RespBody) <= liteInlineMaxBytes &&
			(f.RespBodySize == 0 || f.RespBodySize <= liteInlineMaxBytes) &&
			isInlineUTF8Text(respCT, f.RespBody, c.RespBodySniff)
		if inlineResp {
			c.RespBody = f.RespBody
			c.RespBodyBase64 = ""
			c.RespBodyLite = false
		} else {
			c.RespBody = ""
			c.RespBodyBase64 = ""
			c.RespBodyLite = true
		}
	}
	if f.RespOrig != nil {
		c.RespOrig = liteRespSnapshot(f.RespOrig)
	}
	if f.RespDraft != nil {
		c.RespDraft = liteRespSnapshot(f.RespDraft)
	}
	c.BodyLite = c.ReqBodyLite || c.RespBodyLite
	return &c
}

// liteRespSnapshot 复制一份断点快照并剥离其正文，绝不原地修改原指针。
func liteRespSnapshot(s *proxy.RespSnapshot) *proxy.RespSnapshot {
	if s == nil {
		return nil
	}
	cp := *s
	hasBody := s.Body != "" || s.BodyBase64 != "" || s.BodyFile != ""
	if !hasBody {
		cp.BodyLite = false
	} else {
		if cp.BodySniff == "" {
			ct := s.ContentType
			if ct == "" {
				ct = headerValue(s.Headers, "Content-Type")
			}
			cp.BodySniff = sniffLiteBodyKindWithEnc(ct, headerValue(s.Headers, "Content-Encoding"), s.Body, s.BodyBase64)
		}
		if cp.BodySize == 0 {
			cp.BodySize = max(len(s.Body), decodedB64Len(s.BodyBase64), int(s.BodyFileSize))
		}
		cp.Body = ""
		cp.BodyBase64 = ""
		cp.BodyLite = true
	}
	return &cp
}

func decodedB64Len(b64 string) int {
	n := len(b64)
	if n == 0 {
		return 0
	}
	pad := 0
	if strings.HasSuffix(b64, "==") {
		pad = 2
	} else if strings.HasSuffix(b64, "=") {
		pad = 1
	}
	sz := (n*3)/4 - pad
	if sz < 0 {
		return 0
	}
	return sz
}

// isSniffableOctetOrEmptyCT 判断 Content-Type 是否为空或泛化二进制类型（application/octet-stream）。
// 这类类型需要靠实际字节内容判定究竟是可读文本/JSON 还是二进制，不能按头一刀切。
func isSniffableOctetOrEmptyCT(ct string) bool {
	low := strings.ToLower(strings.TrimSpace(ct))
	if low == "" {
		return true
	}
	if semi := strings.IndexByte(low, ';'); semi >= 0 {
		low = strings.TrimSpace(low[:semi])
	}
	return low == "" || low == "application/octet-stream"
}

// sniffSpooledOctetStreams 对仅落盘无内存副本的 octet-stream/无类型正文读取前 512 字节做轻量嗅探，
// 让服务端误标 application/octet-stream 的 JSON/XML/纯文本响应在打开详情时直接命中文本视图而非锁进 Hex。
func (a *Server) sniffSpooledOctetStreams(f, lite *proxy.Flow) {
	if a == nil || a.srv == nil || f == nil || lite == nil {
		return
	}
	if lite.RespBodySniff == "" && f.RespBody == "" && f.RespBodyBase64 == "" && f.RespBodyFile != "" {
		respCT := f.RespContentType
		if respCT == "" {
			respCT = headerValue(f.RespHeaders, "Content-Type")
		}
		if isSniffableOctetOrEmptyCT(respCT) {
			if path, ok := a.srv.BodyFilePath(f.ID); ok {
				if sample, _, _, status, _ := decodeSpooledBodyPrefix(path, headerValue(f.RespHeaders, "Content-Encoding"), 512); status == http.StatusOK && len(sample) > 0 {
					lite.RespBodySniff = sniffLiteBodySample(respCT, sample)
				}
			}
		}
	}
	if lite.ReqBodySniff == "" && f.ReqBody == "" && f.ReqBodyBase64 == "" && f.ReqBodyRawB64 == "" && f.ReqBodyFile != "" {
		reqCT := f.ReqContentType
		if reqCT == "" {
			reqCT = headerValue(f.ReqHeaders, "Content-Type")
		}
		if isSniffableOctetOrEmptyCT(reqCT) {
			if path, ok := a.srv.ReqBodyFilePath(f.ID); ok {
				if sample, _, _, status, _ := decodeSpooledBodyPrefix(path, headerValue(f.ReqHeaders, "Content-Encoding"), 512); status == http.StatusOK && len(sample) > 0 {
					lite.ReqBodySniff = sniffLiteBodySample(reqCT, sample)
				}
			}
		}
	}
}

// isExplicitTextMIME 判断 Content-Type 是否为明确的文本/脚本/样式/结构化文本类型，
// 防止 ?lite=1 剥离正文但带落盘路径时，因嗅探返回空串被前端误判为二进制 Hex。
func isExplicitTextMIME(ct string) bool {
	low := strings.ToLower(strings.TrimSpace(ct))
	if low == "" {
		return false
	}
	if semi := strings.IndexByte(low, ';'); semi >= 0 {
		low = strings.TrimSpace(low[:semi])
	}
	if strings.HasPrefix(low, "text/") {
		return true
	}
	for _, kw := range []string{
		"json", "xml", "javascript", "ecmascript", "graphql",
		"yaml", "yml", "csv", "markdown", "x-www-form-urlencoded", "event-stream",
	} {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}

// looksLikeBinaryMagicPrefix 识别常见非图片二进制魔数，避免将其误判为文本。
func looksLikeBinaryMagicPrefix(b []byte) bool {
	if len(b) < 2 {
		return false
	}
	if b[0] == 0x1f && b[1] == 0x8b { // gzip
		return true
	}
	if len(b) >= 4 {
		if bytes.HasPrefix(b, []byte("%PDF")) ||
			bytes.HasPrefix(b, []byte("PK\x03\x04")) ||
			bytes.HasPrefix(b, []byte("\x00asm")) ||
			bytes.HasPrefix(b, []byte("\x7fELF")) ||
			bytes.HasPrefix(b, []byte("Rar!")) ||
			bytes.HasPrefix(b, []byte("7z\xbc\xaf")) {
			return true
		}
	}
	return false
}

// stripXSSIForSniff 剥离常见的反 XSSI 前缀（Google 系接口常在 JSON 前垫 )]}'），
// 保证嗅探器能准确识别为 json 而非普通文本。
func stripXSSIForSniff(s string) string {
	s = strings.TrimPrefix(s, "\ufeff")
	s = strings.TrimSpace(s)
	for _, p := range []string{")]}'", "for(;;);", "while(1);"} {
		if strings.HasPrefix(s, p) {
			s = strings.TrimSpace(s[len(p):])
		}
	}
	return s
}

func looksEscapedBinaryPrefix(text string) bool {
	if len(text) < 8 {
		return false
	}
	probe := text
	if len(probe) > 256 {
		probe = probe[:256]
	}
	return strings.Count(probe, `\x`) >= 4
}

// sniffLiteBodyKind 仅基于 Content-Type 与前 512 字节做 O(1) 轻量类型嗅探，
// 供 0B 剥离后的详情页准确初始化子视图页签。
func sniffLiteBodyKind(ct, text, b64 string) string {
	return sniffLiteBodyKindWithEnc(ct, "", text, b64)
}

func sniffLiteBodyKindWithEnc(ct, contentEncoding, text, b64 string) string {
	lowCT := strings.ToLower(strings.TrimSpace(ct))
	switch {
	case strings.Contains(lowCT, "image/svg+xml"):
		return "svg"
	case strings.HasPrefix(lowCT, "image/"):
		return "image"
	case strings.Contains(lowCT, "json"):
		return "json"
	case strings.Contains(lowCT, "text/html"), strings.Contains(lowCT, "application/xhtml+xml"):
		return "html"
	case strings.Contains(lowCT, "xml"):
		return "xml"
	case strings.Contains(lowCT, "x-www-form-urlencoded"):
		return "form"
	}

	var b64Sample []byte
	if b64 != "" {
		need := 700
		if len(b64) < need {
			need = len(b64)
		}
		cut := b64[:need]
		cut = cut[:len(cut)-(len(cut)%4)]
		if cut != "" {
			if decoded, err := base64.StdEncoding.DecodeString(cut); err == nil {
				b64Sample = decoded
			}
		}
	}
	var textSample []byte
	if text != "" {
		if len(text) > 512 {
			textSample = proxy.TrimUTF8Boundary([]byte(text[:512]))
		} else {
			textSample = []byte(text)
		}
	}

	// b64 里可能是原始图片魔数，先识别图片避免被 text 的转义串掩盖。
	if len(b64Sample) > 0 && looksLikeImageMagic(b64Sample) {
		return "image"
	}

	// 若存在 Content-Encoding（b64 存的是压缩态字节）或 text 已是合法可读解码文本，
	// 优先用 text 嗅探，避免把 gzip/GBK 原始字节误判为 binary 并锁进 Hex。
	var sample []byte
	if len(textSample) > 0 && !looksEscapedBinaryPrefix(string(textSample)) &&
		(strings.TrimSpace(contentEncoding) != "" || len(b64Sample) == 0 || !utf8.Valid(proxy.TrimUTF8Boundary(b64Sample))) {
		sample = textSample
	} else if len(b64Sample) > 0 {
		if enc := strings.TrimSpace(contentEncoding); enc != "" {
			if dec, _, derr := proxy.DecodeReaderPrefix(bytes.NewReader(b64Sample), enc, 512); derr == nil && len(dec) > 0 {
				sample = dec
			}
		}
		if len(sample) == 0 {
			sample = b64Sample
		}
	} else if len(textSample) > 0 {
		sample = textSample
	}

	if len(sample) == 0 {
		if isExplicitTextMIME(ct) {
			return "text"
		}
		return ""
	}
	res := sniffLiteBodySample(ct, sample)
	if res == "" && isExplicitTextMIME(ct) {
		return "text"
	}
	return res
}

func sniffLiteBodySample(ct string, sample []byte) string {
	if len(sample) == 0 {
		return ""
	}
	if len(sample) > 512 {
		sample = sample[:512]
	}

	if looksLikeImageMagic(sample) {
		return "image"
	}
	if looksLikeBinaryMagicPrefix(sample) {
		return "binary"
	}

	var decodedText string
	if cs := proxy.ExtractCharset(ct); cs != "" && cs != "utf-8" && cs != "utf8" {
		if s, ok := proxy.DecodeCharsetToUTF8(sample, ct); ok {
			decodedText = s
		}
	}
	if decodedText == "" {
		if len(sample) >= 2 && ((sample[0] == 0xFF && sample[1] == 0xFE) || (sample[0] == 0xFE && sample[1] == 0xFF)) {
			if s, ok := proxy.DecodeCharsetToUTF8(sample, ""); ok {
				decodedText = s
			}
		}
	}
	if decodedText == "" {
		if bytes.IndexByte(sample, 0) >= 0 {
			return "binary"
		}
		trimmed := proxy.TrimUTF8Boundary(sample)
		if !utf8.Valid(trimmed) {
			// 未声明 charset 的 GBK/GB18030 中文接口（常见于传统系统）按 GB18030 尝试解码，
			// 截断末尾最多退 1 字节避开双字节汉字半截导致误判成 binary。
			gbTry := trimmed
			if s, ok := proxy.DecodeCharsetToUTF8(gbTry, "text/plain; charset=gb18030"); ok {
				decodedText = s
			} else if len(gbTry) > 1 {
				if s2, ok2 := proxy.DecodeCharsetToUTF8(gbTry[:len(gbTry)-1], "text/plain; charset=gb18030"); ok2 {
					decodedText = s2
				}
			}
			if decodedText == "" {
				return "binary"
			}
		} else {
			bad := 0
			for _, b := range trimmed {
				if b < 7 || (b > 14 && b < 32) {
					bad++
				}
			}
			if len(trimmed) > 0 && bad*100/len(trimmed) > 10 {
				return "binary"
			}
			decodedText = string(trimmed)
		}
	}

	s := stripXSSIForSniff(decodedText)
	if s == "" {
		if isSniffableOctetOrEmptyCT(ct) || isExplicitTextMIME(ct) {
			return "text"
		}
		return ""
	}
	low := strings.ToLower(s)
	switch {
	case strings.HasPrefix(low, "<svg"), strings.HasPrefix(low, "<?xml") && strings.Contains(low, "<svg"):
		return "svg"
	case strings.HasPrefix(low, "<!doctype html"), strings.HasPrefix(low, "<html"), strings.HasPrefix(low, "<head"), strings.HasPrefix(low, "<body"):
		return "html"
	case strings.HasPrefix(low, "<?xml"), strings.HasPrefix(low, "<rss"), strings.HasPrefix(low, "<feed"):
		return "xml"
	case strings.HasPrefix(s, "{"), strings.HasPrefix(s, "["):
		return "json"
	case looksLikeFormSample(s):
		return "form"
	}
	if isSniffableOctetOrEmptyCT(ct) || isExplicitTextMIME(ct) {
		return "text"
	}
	return ""
}

func looksLikeImageMagic(b []byte) bool {
	if len(b) < 4 {
		return false
	}
	if b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4e && b[3] == 0x47 {
		return true
	}
	if b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff {
		return true
	}
	if b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x38 {
		return true
	}
	if len(b) >= 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' &&
		b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P' {
		return true
	}
	if b[0] == 0x42 && b[1] == 0x4d {
		return true
	}
	if b[0] == 0x00 && b[1] == 0x00 && b[2] == 0x01 && b[3] == 0x00 {
		return true
	}
	return false
}

func looksLikeFormSample(s string) bool {
	if strings.ContainsAny(s, "\r\n{}<>") {
		return false
	}
	parts := strings.Split(s, "&")
	if len(parts) < 2 {
		return false
	}
	valid := 0
	for _, p := range parts {
		if p == "" {
			continue
		}
		eq := strings.IndexByte(p, '=')
		if eq <= 0 {
			return false
		}
		key := p[:eq]
		for i := 0; i < len(key); i++ {
			c := key[i]
			if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.' || c == '[' || c == ']' || c == '%') {
				return false
			}
		}
		valid++
	}
	return valid >= 2
}

// handleFlowBody 下发「落盘的完整正文」。
//
// 为什么单开一个端点而不是塞进详情 JSON：完整正文可能有几十上百 MB，塞进详情会
// 把内存与界面渲染一起拖死；这里走 http.ServeFile，天然支持 Range，前端「另存为」
// 与「十六进制浏览」都复用它。文件内容 = 当初转发的原始字节（压缩的仍是压缩的）。
//
// （去截断）：`?side=req` 时下发**请求体**的落盘全文（reqKey 登记），
// 前端文本/十六进制视图按 Range 分段拉取，滚到哪拉到哪。
func (a *Server) handleFlowBody(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	side := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("side")))
	if side == "req" {
		path, ok := a.srv.ReqBodyFilePath(id)
		if !ok {
			writeJSON(w, 404, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsNoReqSpool)})
			return
		}
		if ct := headerValue(f.ReqHeaders, "Content-Type"); ct != "" {
			w.Header().Set("X-Qing-Body-Type", ct)
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", id+".req.bin"))
		http.ServeFile(w, r, path)
		return
	}
	if side == "orig" || side == "draft" {
		var (
			path string
			ok   bool
			ct   string
			name string
		)
		if side == "orig" {
			path, ok = a.srv.OrigRespBodyFilePath(id)
			if f.RespOrig != nil {
				ct = strings.TrimSpace(f.RespOrig.ContentType)
			}
			name = id + ".orig.bin"
		} else {
			path, ok = a.srv.DraftRespBodyFilePath(id)
			if f.RespDraft != nil {
				ct = strings.TrimSpace(f.RespDraft.ContentType)
			}
			name = id + ".draft.bin"
		}
		if !ok {
			writeJSON(w, 404, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsNoBodySpool)})
			return
		}
		if ct != "" {
			w.Header().Set("X-Qing-Body-Type", ct)
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", name))
		http.ServeFile(w, r, path)
		return
	}
	path, ok := a.srv.BodyFilePath(id)
	if !ok {
		writeJSON(w, 404, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsNoBodySpool)})
		return
	}
	if ct := strings.TrimSpace(f.RespContentType); ct != "" {
		w.Header().Set("X-Qing-Body-Type", ct)
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", id+".bin"))
	http.ServeFile(w, r, path)
}

// handleFlowWS 返回 WebSocket 会话的消息（支持增量）。
// 为什么不放进详情 JSON：ws 是长连接，消息可持续增长到上千条，
// 详情按需加载一次拿全会把面板撑爆 —— 这里按 after 增量拉，前端 1s 轮询。
func (a *Server) handleFlowWS(w http.ResponseWriter, r *http.Request, id string) {
	f := a.srv.FlowByID(id)
	if f == nil || f.WS == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	after := 0
	if v := r.URL.Query().Get("after"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			after = n
		}
	}
	msgs, open, total, dropped := f.SnapshotWS(after)
	writeJSON(w, 200, map[string]any{
		"messages": msgs,
		"open":     open,
		"total":    total,
		"dropped":  dropped,
		// 挂起项与会话状态随增量一起下发：前端已经在轮询这个端点，
		// 再单开一个长轮询通道纯属多余（也不会比 1s 更快地让用户看到）。
		"holds": f.WSHolds(),
		"state": f.WSState(),
	})
}

// handleFlowSSE 返回 SSE 会话的事件列表（支持 ?after=N 增量拉取，流未结束时实时更新）。
func (a *Server) handleFlowSSE(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	after := 0
	if q := r.URL.Query().Get("after"); q != "" {
		if n, err := strconv.Atoi(q); err == nil && n > 0 {
			after = n
		}
	}
	events, open, total, dropped := f.SnapshotSSE(after)
	if events == nil {
		events = []proxy.SSEEvent{}
	}
	writeJSON(w, 200, map[string]any{
		"events":  events,
		"open":    open,
		"total":   total,
		"dropped": dropped,
	})
}

// handleFlowDNS 解析 UDP:53 / TCP:53 / DoH 会话的完整 DNS 报文（Phase 4 F1）。
func (a *Server) handleFlowDNS(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	reqRaw := a.readFlowRawBytes(f, "req")
	respRaw := a.readFlowRawBytes(f, "resp")
	// DoH GET 请求的查询在 ?dns=<base64url> 参数里
	if len(reqRaw) == 0 {
		if qBytes, ok := proxy.ExtractDoHQueryParam(f.URL); ok {
			reqRaw = qBytes
		}
	}
	isTCP := strings.EqualFold(f.Scheme, "tcp")
	res := proxy.DecodeFlowDNS(reqRaw, respRaw, isTCP)
	writeJSON(w, 200, res)
}

// handleFlowTCP 返回原始 TCP 会话的实时消息流与嗅探出的协议名（Phase 4 F2/F3）。
func (a *Server) handleFlowTCP(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	after := 0
	if q := r.URL.Query().Get("after"); q != "" {
		if n, err := strconv.Atoi(q); err == nil && n > 0 {
			after = n
		}
	}
	chunks, open, total, dropped, appProto, appSummary := f.SnapshotTCP(after)
	if chunks == nil {
		chunks = []proxy.TCPChunk{}
	}
	writeJSON(w, 200, map[string]any{
		"chunks":     chunks,
		"open":       open,
		"total":      total,
		"dropped":    dropped,
		"appProto":   appProto,
		"appSummary": appSummary,
	})
}

// handleFlowCBOR 解码指定会话请求体或响应体的 CBOR 负载（Phase 4 F3）。
func (a *Server) handleFlowCBOR(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	side := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("side")))
	if side != "req" {
		side = "resp"
	}
	raw := a.readFlowRawBytes(f, side)
	val, err := proxy.DecodeCBOR(raw)
	if err != nil {
		writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "value": val})
}

// handleFlowWSMsg 下发单条 ws 消息的完整正文。
//
// 正文超过预览长度的部分在消息日志里（FileOff/FileLen）；没有日志副本时 Text 就是全文。
// 支持 Range：超大消息前端按视口分段拉取（与正文 /body 端点同一个思路）。
func (a *Server) handleFlowWSMsg(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil || f.WS == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	seq, err := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("seq")))
	if err != nil {
		writeJSON(w, 400, map[string]string{"error": a.tReq(r, i18n.KeyCoreErrInvalidSeq)})
		return
	}
	m, ok := f.WSMessageBySeq(seq)
	if !ok {
		writeJSON(w, 404, map[string]string{"error": a.tReq(r, i18n.KeyCoreErrWsMsgNotFound)})
		return
	}
	if m.FileLen <= 0 {
		// 没有日志副本：优先按 RawB64 还原无损二进制，否则直接输出 Text
		var raw []byte
		if m.RawB64 != "" {
			if dec, derr := base64.StdEncoding.DecodeString(m.RawB64); derr == nil {
				raw = dec
			}
		}
		if raw == nil {
			raw = []byte(m.Text)
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(raw)
		return
	}
	path, ok := a.srv.WSLogFilePath(id)
	if !ok {
		writeJSON(w, 404, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsWsLogCleaned)})
		return
	}
	fh, err := os.Open(path)
	if err != nil {
		writeJSON(w, 404, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsWsLogReadCleaned)})
		return
	}
	defer fh.Close()
	sec := io.NewSectionReader(fh, m.FileOff, m.FileLen)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Qing-WS-Seq", strconv.Itoa(seq))
	w.Header().Set("X-Qing-WS-Kind", m.Kind)
	w.Header().Set("X-Qing-WS-Size", strconv.Itoa(m.Size))
	http.ServeContent(w, r, fmt.Sprintf("wsmsg-%d.bin", seq), time.Time{}, sec)
}

// handleFlowWSSend 界面主动往某条 ws 连接里发消息。
//
// 由我们构造后注入，因此记录时会带 injected 标记，界面可以据此与抓到的消息区分。
func (a *Server) handleFlowWSSend(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodPost {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil || f.WS == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	var in proxy.WSSendCmd
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, 400, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsInvalidJsonErr, "err", err)})
		return
	}
	seq, err := f.SendWS(in)
	if err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "seq": seq})
}

// handleFlowWSHold 读写某条 ws 会话的挂起配置。
func (a *Server) handleFlowWSHold(w http.ResponseWriter, r *http.Request, id string) {
	f := a.srv.FlowByID(id)
	if f == nil || f.WS == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, 200, f.WSHoldState())
	case http.MethodPost:
		var in proxy.WSHoldConfig
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			writeJSON(w, 400, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsInvalidJsonErr, "err", err)})
			return
		}
		// fail closed：正则非法时**拒绝并且不改动任何状态**，
		// 与 A9 过滤表达式「保存前强制拒绝」同一口径 —— 半生效的配置比不配置更难查。
		if err := f.SetWSHold(in); err != nil {
			writeJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, f.WSHoldState())
	default:
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
	}
}

// handleFlowWSAct 对一条挂起消息给出动作：放行 / 放行改写后 / 丢弃。
func (a *Server) handleFlowWSAct(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodPost {
		writeJSON(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	f := a.srv.FlowByID(id)
	if f == nil || f.WS == nil {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	var in proxy.WSHoldCmd
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, 400, map[string]string{"error": a.tReq(r, i18n.KeyCoreFlowsInvalidJsonErr, "err", err)})
		return
	}
	ok, err := f.ResolveWSHold(in)
	if err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	// ok=false 表示该挂起项已经不存在了（多半是超时自动放行了）。
	// 这不是错误，但**必须如实告诉界面** —— 静默成功会让用户以为"我放行的就是我改的那条"。
	writeJSON(w, 200, map[string]any{"ok": ok, "gone": !ok})
}

// ---- 流量 ----

func (a *Server) handleFlows(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeFlowsJSON(w, r, a.filter(r))
	case http.MethodDelete:
		a.srv.Clear()
		writeJSON(w, 200, map[string]any{"status": "cleared", "clearedSeq": a.srv.ClearedSeq()})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

var streamBufPool = sync.Pool{
	New: func() any {
		b := new(bytes.Buffer)
		b.Grow(4096)
		return b
	},
}

// stripStreamFlow 剥离实时列表不展示的 TLS 证书详单与脚本输出，减小 SSE 序列化与跨进程 IPC 传输体积；
// 点开会话详情会走 GET /api/flow/{id} 获取完整对象（含完整 TLS 与 ScriptLogs 信息）。
func stripStreamFlow(f *proxy.Flow) *proxy.Flow {
	if f == nil || (f.TLS == nil && len(f.ScriptLogs) == 0) {
		return f
	}
	cp := *f
	cp.TLS = nil
	cp.ScriptLogs = nil
	return &cp
}

func encodeJSONNoNewline(buf *bytes.Buffer, v any) bool {
	start := buf.Len()
	if err := json.NewEncoder(buf).Encode(v); err != nil {
		buf.Truncate(start)
		return false
	}
	b := buf.Bytes()
	if len(b) > start && b[len(b)-1] == '\n' {
		buf.Truncate(len(b) - 1)
	}
	return true
}

func writeSSEBatch(w http.ResponseWriter, fl http.Flusher, batch []*proxy.Flow, useBatchEvent bool) error {
	if len(batch) == 0 {
		return nil
	}
	buf := streamBufPool.Get().(*bytes.Buffer)
	buf.Reset()
	defer func() {
		if buf.Cap() <= 256*1024 {
			streamBufPool.Put(buf)
		}
	}()
	if useBatchEvent && len(batch) > 1 {
		buf.WriteString("event: batch\ndata: [")
		wrote := 0
		for _, f := range batch {
			mark := buf.Len()
			if wrote > 0 {
				buf.WriteByte(',')
			}
			if !encodeJSONNoNewline(buf, stripStreamFlow(f)) {
				buf.Truncate(mark)
				continue
			}
			wrote++
		}
		buf.WriteString("]\n\n")
	} else {
		f := batch[0]
		if useBatchEvent {
			f = stripStreamFlow(f)
		}
		buf.WriteString("data: ")
		if !encodeJSONNoNewline(buf, f) {
			return nil
		}
		buf.WriteString("\n\n")
	}
	if _, err := w.Write(buf.Bytes()); err != nil {
		return err
	}
	fl.Flush()
	return nil
}

func (a *Server) handleStream(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	ch := a.srv.Subscribe()
	defer a.srv.Unsubscribe(ch)
	metaCh := a.subscribeAppMeta()
	defer a.unsubscribeAppMeta(metaCh)
	cfgCh := a.subscribeConfigChanged()
	defer a.unsubscribeConfigChanged(cfgCh)
	extOpenCh := subscribeExternalOpen()
	defer unsubscribeExternalOpen(extOpenCh)

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	fl.Flush()
	if _, err := w.Write([]byte(": connected\n\n")); err != nil {
		return
	}
	fl.Flush()

	batchMode := r.URL.Query().Get("batch") == "1"
	const (
		maxBatchItems = 64
		batchWindow   = 16 * time.Millisecond
	)

	batch := make([]*proxy.Flow, 0, maxBatchItems)
	for {
		select {
		case <-r.Context().Done():
			return
		case f, ok := <-ch:
			if !ok {
				return
			}
			if !batchMode {
				if err := writeSSEBatch(w, fl, []*proxy.Flow{f}, false); err != nil {
					return
				}
				continue
			}
			batch = append(batch[:0], f)
			// 非阻塞尽量排空已就绪队列；若当下仍有并发流入，短暂合并至多 16ms / 64 条以削减 IPC 与 Flush 次数。
		drainImmediate:
			for len(batch) < maxBatchItems {
				select {
				case f2, ok2 := <-ch:
					if !ok2 {
						_ = writeSSEBatch(w, fl, batch, true)
						return
					}
					batch = append(batch, f2)
				default:
					break drainImmediate
				}
			}
			if len(batch) > 1 && len(batch) < maxBatchItems {
				timer := time.NewTimer(batchWindow)
			drainWindow:
				for len(batch) < maxBatchItems {
					select {
					case <-r.Context().Done():
						timer.Stop()
						return
					case f2, ok2 := <-ch:
						if !ok2 {
							timer.Stop()
							_ = writeSSEBatch(w, fl, batch, true)
							return
						}
						batch = append(batch, f2)
					case <-timer.C:
						break drainWindow
					}
				}
				timer.Stop()
			}
			if err := writeSSEBatch(w, fl, batch, true); err != nil {
				return
			}
		case rev, ok := <-metaCh:
			if !ok {
				return
			}
			fmt.Fprintf(w, "event: appmeta\ndata: {\"rev\":%d}\n\n", rev)
			fl.Flush()
		case ev, ok := <-cfgCh:
			if !ok {
				return
			}
			if b, err := json.Marshal(ev); err == nil {
				if _, err := fmt.Fprintf(w, "event: config_changed\ndata: %s\n\n", b); err != nil {
					return
				}
				fl.Flush()
			}
		case ev, ok := <-extOpenCh:
			if !ok {
				return
			}
			if b, err := json.Marshal(ev); err == nil {
				if _, err := fmt.Fprintf(w, "event: open-file\ndata: %s\n\n", b); err != nil {
					return
				}
				fl.Flush()
			}
		}
	}
}

// filter 支持「多条件同时生效」：域名 + 方法 + 状态码 + 关键字。
func (a *Server) filter(r *http.Request) []*proxy.Flow {
	q := r.URL.Query()
	host := strings.ToLower(q.Get("host"))
	method := strings.ToUpper(q.Get("method"))
	status := q.Get("status")
	keyword := strings.ToLower(q.Get("q"))
	// B7：分页游标。非空时返回该 id **之前**（更旧）的一页，
	// 语义与下面的「取最近 limit 条」互斥 —— 分页是往后翻，不是取尾部。
	before := q.Get("before")
	limit := 0
	if v := q.Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			limit = n
		}
	}

	all := a.srv.Flows() // 已是摘要（不含 Body）
	out := make([]*proxy.Flow, 0, len(all))
	for _, f := range all {
		if host != "" && !strings.Contains(strings.ToLower(f.Host), host) {
			continue
		}
		if method != "" && f.Method != method {
			continue
		}
		if status != "" && !statusMatch(f.StatusCode, status) {
			continue
		}
		// 关键词过滤：f 这里是 **Summary**（ReqHeaders/RespHeaders/ReqBody/RespBody 被清空），
		// 所以必须按 id 回到内核内部全量数据取证，否则「搜 body / 搜请求头」恒不命中
		// （旧实现 keywordHit 读的正是 Summary，body/头分支是死代码）。
		if keyword != "" && !a.srv.KeywordHit(f.ID, keyword) {
			continue
		}
		out = append(out, f)
	}
	// B7：带游标 → 取「更旧的一页」，不参与尾截断。
	if before != "" {
		page, hit := pageBefore(out, before, limit)
		if !hit {
			// 游标已不在缓冲里（被 maxFlows 上限淘汰，或换了筛选条件）→
			// 视为「没有更早的了」。返回空数组而非 nil：前端会直接读 .length。
			return []*proxy.Flow{}
		}
		return page
	}
	// 只返回最近的 limit 条（从尾部截取），减少传输量
	if limit > 0 && len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out
}

// pageBefore 按游标取「更旧的一页」：返回 all 中 beforeID 之前的 limit 条。
//
// all 的顺序是**旧 → 新**（proxy.Server.flows 的天然顺序：新流量 append 到尾部，
// 超限时从头丢最旧）。所以「更早」= 下标更小的一侧。
//
// 返回 (页内容, 游标是否命中)。命中但页为空 = 确实没有更早的了；
// 未命中 = 游标已不在缓冲里（被淘汰/换了筛选），调用方按「没有了」处理。
//
// 抽成纯函数是为了能直接单测：不需要起代理、不需要塞真实会话。
func pageBefore(all []*proxy.Flow, beforeID string, limit int) ([]*proxy.Flow, bool) {
	idx := -1
	for i, f := range all {
		if f.ID == beforeID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return nil, false
	}
	start := idx - limit
	if limit <= 0 || start < 0 {
		start = 0
	}
	return all[start:idx], true
}

// statusMatch 支持 "2xx" / "404" / "5xx" 这类写法。
func statusMatch(code int, pattern string) bool {
	if pattern == "" {
		return true
	}
	if strings.HasSuffix(pattern, "xx") && len(pattern) == 3 {
		return code/100 == int(pattern[0]-'0')
	}
	return itoa(code) == pattern
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [12]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
