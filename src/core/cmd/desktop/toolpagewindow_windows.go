//go:build windows

package main

// 独立工具页多实例窗口：/tool?id=<toolKey> 或 /tool?id=<toolKey>#<dupSeq>
// 不同工具各自独立原生窗口、独立几何记忆、自由并排；
// 同一工具默认单实例置前，带 #<dupSeq> 后缀时创建副本窗口并按 28px 级联错位。
// 所有工具窗均启用 destroyOnClose + skipCloseConfirm：点 X 直接销毁释放 WebView 内存。

import (
	"fmt"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"

	webview "github.com/webview/webview_go"

	"qing/core/internal/i18n"
	"qing/core/internal/shellapi"
)

const (
	toolPageCascadeStep = 28
	toolPageCascadeMax  = 6
)

var (
	toolPageMu   sync.Mutex
	toolPageWins = map[string]*childWin{}
)

func splitToolPageID(raw string) (baseKey, dupTag string) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "base64", ""
	}
	if i := strings.IndexByte(s, '#'); i >= 0 {
		base := strings.ToLower(strings.TrimSpace(s[:i]))
		tag := strings.TrimSpace(s[i+1:])
		if base == "" {
			base = "base64"
		}
		return base, tag
	}
	return strings.ToLower(s), ""
}

func toolPageSize(baseKey string) (defW, defH, minW, minH int32) {
	switch baseKey {
	case "base64", "url", "hex", "html", "unicode", "timestamp", "uuid":
		return shellapi.DefaultChildToolLightW, shellapi.DefaultChildToolLightH,
			shellapi.MinChildToolLightW, shellapi.MinChildToolLightH
	default:
		return shellapi.DefaultChildToolRichW, shellapi.DefaultChildToolRichH,
			shellapi.MinChildToolRichW, shellapi.MinChildToolRichH
	}
}

func toolPageTitleKey(baseKey string) string {
	switch baseKey {
	case "base64":
		return i18n.KeyShellTitleToolBase64
	case "url":
		return i18n.KeyShellTitleToolUrl
	case "hex":
		return i18n.KeyShellTitleToolHex
	case "html":
		return i18n.KeyShellTitleToolHtml
	case "unicode":
		return i18n.KeyShellTitleToolUnicode
	case "jwt":
		return i18n.KeyShellTitleToolJwt
	case "hash":
		return i18n.KeyShellTitleToolHash
	case "hmac":
		return i18n.KeyShellTitleToolHmac
	case "cipher":
		return i18n.KeyShellTitleToolCipher
	case "json":
		return i18n.KeyShellTitleToolJson
	case "xml":
		return i18n.KeyShellTitleToolXml
	case "timestamp":
		return i18n.KeyShellTitleToolTimestamp
	case "uuid":
		return i18n.KeyShellTitleToolUuid
	case "regex":
		return i18n.KeyShellTitleToolRegex
	default:
		return i18n.KeyShellTitleToolPage
	}
}

func toolPageTitle(id string) string {
	baseKey, dupTag := splitToolPageID(id)
	t := shellT(toolPageTitleKey(baseKey))
	if dupTag != "" {
		return fmt.Sprintf("%s #%s", t, dupTag)
	}
	return t
}

func toolPageChildWin(id string) (*childWin, string, int32, int32) {
	baseKey, dupTag := splitToolPageID(id)
	mapKey := baseKey
	if dupTag != "" {
		mapKey = baseKey + "#" + dupTag
	}
	defW, defH, minW, minH := toolPageSize(baseKey)

	toolPageMu.Lock()
	defer toolPageMu.Unlock()

	activeSame := 0
	for k, c := range toolPageWins {
		if c == nil || atomic.LoadInt32(&c.closed) != 0 {
			delete(toolPageWins, k)
			continue
		}
		kb, _ := splitToolPageID(k)
		if kb == baseKey {
			activeSame++
		}
	}

	c := toolPageWins[mapKey]
	if c == nil {
		isDup := dupTag != ""
		offset := int32(0)
		if isDup && activeSame > 0 {
			offset = int32(activeSame%toolPageCascadeMax) * toolPageCascadeStep
		}
		c = &childWin{
			posName:          "tool-" + baseKey,
			specName:         "openToolPageWindow",
			destroyOnClose:   true,
			skipCloseConfirm: true,
			minW:             minW,
			minH:             minH,
			cascadeOffset:    offset,
			skipPosSave:      isDup,
		}
		toolPageWins[mapKey] = c
	}
	return c, mapKey, defW, defH
}

func openToolPageWindow(mainWin webview.WebView, mainHwnd uintptr, uiURL, id string, dark bool) bool {
	c, mapKey, defW, defH := toolPageChildWin(id)
	path := "/tool?id=" + url.QueryEscape(mapKey)
	return c.open(mainWin, mainHwnd, uiURL, path, toolPageTitle(mapKey), defW, defH, dark)
}

func closeToolPageWindowsNow() {
	toolPageMu.Lock()
	list := make([]*childWin, 0, len(toolPageWins))
	for _, c := range toolPageWins {
		list = append(list, c)
	}
	toolPageMu.Unlock()
	for _, c := range list {
		c.closeNow()
	}
}
