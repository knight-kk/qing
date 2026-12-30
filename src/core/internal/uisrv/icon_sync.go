package uisrv

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"qing/core/internal/atomicfile"
	"sort"
	"strings"
	"sync"
)

const (
	maxIconFrames      = 12
	maxIconTotalBytes  = 512 * 1024
	iconDirName        = "icons"
	customIconFilePref = "app_"
)

// IconEvent 描述当前生效的桌面应用图标变更（Bg/Fg 为小写 #rrggbb；Path 为空表示恢复 exe 内置默认图标）。
type IconEvent struct {
	Bg   string
	Fg   string
	Path string
}

var (
	iconSubsMu sync.Mutex
	iconSubs   = make(map[chan IconEvent]struct{})
)

// SubscribeIcon 订阅桌面应用图标底色变更，供桌面壳同步原生窗口 WM_SETICON 与快捷方式。
func (a *Server) SubscribeIcon() chan IconEvent {
	ch := make(chan IconEvent, 4)
	iconSubsMu.Lock()
	iconSubs[ch] = struct{}{}
	iconSubsMu.Unlock()
	return ch
}

// UnsubscribeIcon 取消图标变更订阅。
func (a *Server) UnsubscribeIcon(ch chan IconEvent) {
	iconSubsMu.Lock()
	if _, ok := iconSubs[ch]; ok {
		delete(iconSubs, ch)
		close(ch)
	}
	iconSubsMu.Unlock()
}

func (a *Server) notifyIcon(ev IconEvent) {
	iconSubsMu.Lock()
	defer iconSubsMu.Unlock()
	for ch := range iconSubs {
		select {
		case ch <- ev:
		default:
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- ev:
			default:
			}
		}
	}
}

func (a *Server) iconsDir() string {
	if a.configPath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(a.configPath), iconDirName)
}

// IconFilePath 返回指定底色与主体色对应的本地多尺寸 .ico 路径；默认双瓷白或路径不可用返回空串。
func (a *Server) IconFilePath(bgHex, fgHex string) string {
	bg, ok := NormalizeAccentHex(bgHex)
	if !ok {
		bg = DefaultIconBgHex
	}
	fg, ok := NormalizeAccentHex(fgHex)
	if !ok {
		fg = DefaultIconFgHex
	}
	if bg == DefaultIconBgHex && fg == DefaultIconFgHex {
		return ""
	}
	dir := a.iconsDir()
	if dir == "" {
		return ""
	}
	name := customIconFilePref + strings.TrimPrefix(bg, "#")
	if fg != DefaultIconFgHex {
		name += "_" + strings.TrimPrefix(fg, "#")
	}
	return filepath.Join(dir, name+".ico")
}

// EffectiveIconState 返回启动/运行期当前生效的图标底色、主体色、磁盘 .ico 路径与就绪标记。
func (a *Server) EffectiveIconState() (bg string, fg string, icoPath string, ready bool) {
	a.cfgMu.Lock()
	rawBg := a.cfg.IconBg
	rawFg := a.cfg.IconFg
	a.cfgMu.Unlock()
	bg = DefaultIconBgHex
	if norm, ok := NormalizeAccentHex(rawBg); ok {
		bg = norm
	}
	fg = DefaultIconFgHex
	if norm, ok := NormalizeAccentHex(rawFg); ok {
		fg = norm
	}
	if bg == DefaultIconBgHex && fg == DefaultIconFgHex {
		return DefaultIconBgHex, DefaultIconFgHex, "", true
	}
	p := a.IconFilePath(bg, fg)
	if p == "" {
		return bg, fg, "", false
	}
	if st, err := os.Stat(p); err == nil && !st.IsDir() && st.Size() > 22 {
		return bg, fg, p, true
	}
	return bg, fg, "", false
}

// cleanupStaleIconFiles 删除不再使用的历史 app_*.ico（被资源管理器短暂占用时静默跳过）。
func cleanupStaleIconFiles(dir, keepName string) {
	if dir == "" {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, ent := range entries {
		if ent.IsDir() {
			continue
		}
		name := ent.Name()
		if !strings.HasPrefix(name, customIconFilePref) || !strings.HasSuffix(strings.ToLower(name), ".ico") {
			continue
		}
		if keepName != "" && strings.EqualFold(name, keepName) {
			continue
		}
		_ = os.Remove(filepath.Join(dir, name))
	}
}

type icoFrame struct {
	size int
	data []byte
}

// buildMultiSizeICO 把若干正方形 PNG 帧（base64 或 data URL）打包为标准 PNG-in-ICO（Vista+ 通用）。
func buildMultiSizeICO(rawFrames []string) ([]byte, error) {
	if len(rawFrames) == 0 {
		return nil, errors.New("empty icon frames")
	}
	if len(rawFrames) > maxIconFrames {
		return nil, errors.New("too many icon frames")
	}
	total := 0
	seen := make(map[int]bool, len(rawFrames))
	frames := make([]icoFrame, 0, len(rawFrames))
	for _, raw := range rawFrames {
		s := strings.TrimSpace(raw)
		if idx := strings.Index(s, ","); idx >= 0 && strings.HasPrefix(s[:idx], "data:image/png;base64") {
			s = s[idx+1:]
		}
		b, err := base64.StdEncoding.DecodeString(s)
		if err != nil || len(b) == 0 {
			return nil, errors.New("invalid png frame encoding")
		}
		total += len(b)
		if total > maxIconTotalBytes {
			return nil, errors.New("icon payload too large")
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(b))
		if err != nil || cfg.Width < 1 || cfg.Width > 256 || cfg.Height != cfg.Width {
			return nil, errors.New("invalid png frame dimensions")
		}
		if seen[cfg.Width] {
			continue
		}
		seen[cfg.Width] = true
		frames = append(frames, icoFrame{size: cfg.Width, data: b})
	}
	if len(frames) == 0 {
		return nil, errors.New("no valid icon frames")
	}
	sort.Slice(frames, func(i, j int) bool { return frames[i].size < frames[j].size })

	var buf bytes.Buffer
	// ICONDIR: reserved(0), type(1=icon), count
	_ = binary.Write(&buf, binary.LittleEndian, uint16(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(len(frames)))

	offset := uint32(6 + 16*len(frames))
	for _, fr := range frames {
		dim := byte(fr.size)
		if fr.size == 256 {
			dim = 0
		}
		buf.WriteByte(dim)                                           // bWidth
		buf.WriteByte(dim)                                           // bHeight
		buf.WriteByte(0)                                             // bColorCount
		buf.WriteByte(0)                                             // bReserved
		_ = binary.Write(&buf, binary.LittleEndian, uint16(1))       // wPlanes
		_ = binary.Write(&buf, binary.LittleEndian, uint16(32))      // wBitCount
		_ = binary.Write(&buf, binary.LittleEndian, uint32(len(fr.data)))
		_ = binary.Write(&buf, binary.LittleEndian, offset)
		offset += uint32(len(fr.data))
	}
	for _, fr := range frames {
		buf.Write(fr.data)
	}
	return buf.Bytes(), nil
}

func (a *Server) writeCustomIconFile(bgHex, fgHex string, rawFrames []string) (string, error) {
	dst := a.IconFilePath(bgHex, fgHex)
	if dst == "" {
		return "", errors.New("icon directory unavailable")
	}
	icoBytes, err := buildMultiSizeICO(rawFrames)
	if err != nil {
		return "", err
	}
	dir := filepath.Dir(dst)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	if err := atomicfile.WriteFile(dst, icoBytes, 0o644); err != nil {
		return "", err
	}
	cleanupStaleIconFiles(dir, filepath.Base(dst))
	return dst, nil
}
