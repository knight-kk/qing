//go:build windows

package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"
)

var (
	shell32Icon             = syscall.NewLazyDLL("shell32.dll")
	procSHGetFolderPathW    = shell32Icon.NewProc("SHGetFolderPathW")
	procSHChangeNotify      = shell32Icon.NewProc("SHChangeNotify")
	procDestroyIcon         = user32.NewProc("DestroyIcon")
	ole32Icon               = syscall.NewLazyDLL("ole32.dll")
	procCoInitializeExIcon  = ole32Icon.NewProc("CoInitializeEx")
	procCoUninitializeIcon  = ole32Icon.NewProc("CoUninitialize")
	procCoCreateInstanceIco = ole32Icon.NewProc("CoCreateInstance")
)

const (
	csidlDesktopDir    = 0x0010
	csidlStartMenu     = 0x000b
	shcneUpdateItem    = 0x00002000
	shcnfPathW         = 0x0005
	lrLoadFromFile     = 0x00000010
	coinitAptThreaded  = 0x2
	clsctxInprocServer = 0x1
	stgmRead           = 0x00000000
	stgmReadWrite      = 0x00000002
	maxPathUTF16       = 520
)

type winGUID struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

var (
	clsidShellLink = winGUID{0x00021401, 0x0000, 0x0000, [8]byte{0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}}
	iidShellLinkW  = winGUID{0x000214F9, 0x0000, 0x0000, [8]byte{0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}}
	iidPersistFile = winGUID{0x0000010b, 0x0000, 0x0000, [8]byte{0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}}
)

type activeWinIcon struct {
	mu      sync.Mutex
	path    string
	hBig    uintptr
	hSm     uintptr
	owned   bool // true = LoadImageW(LR_LOADFROMFILE)，替换全部窗口后需 DestroyIcon
}

var curWinIcon activeWinIcon

func loadIconHandles(icoPath, exePath string) (hBig, hSm uintptr, owned bool) {
	cxBig, _, _ := procGetMetrics.Call(smCXIcon)
	cyBig, _, _ := procGetMetrics.Call(smCYIcon)
	cxSm, _, _ := procGetMetrics.Call(smCXSmIcon)
	cySm, _, _ := procGetMetrics.Call(smCYSmIcon)

	if icoPath != "" {
		if st, err := os.Stat(icoPath); err == nil && !st.IsDir() {
			if p, err := syscall.UTF16PtrFromString(icoPath); err == nil {
				b, _, _ := procLoadImage.Call(0, uintptr(unsafe.Pointer(p)), imageIcon, cxBig, cyBig, lrLoadFromFile)
				s, _, _ := procLoadImage.Call(0, uintptr(unsafe.Pointer(p)), imageIcon, cxSm, cySm, lrLoadFromFile)
				if b != 0 || s != 0 {
					return b, s, true
				}
			}
		}
	}

	var hInst uintptr
	if exePath != "" {
		if p, err := syscall.UTF16PtrFromString(exePath); err == nil {
			hInst, _, _ = procGetModuleHandle.Call(uintptr(unsafe.Pointer(p)))
		}
	}
	if hInst == 0 {
		hInst, _, _ = procGetModuleHandle.Call(0)
	}
	if hInst == 0 {
		return 0, 0, false
	}
	const appIconResID = 1
	b, _, _ := procLoadImage.Call(hInst, appIconResID, imageIcon, cxBig, cyBig, lrShared)
	s, _, _ := procLoadImage.Call(hInst, appIconResID, imageIcon, cxSm, cySm, lrShared)
	return b, s, false
}

func currentWindowIconHandles(exePath string) (hBig, hSm uintptr) {
	curWinIcon.mu.Lock()
	defer curWinIcon.mu.Unlock()
	if curWinIcon.hBig != 0 || curWinIcon.hSm != 0 {
		return curWinIcon.hBig, curWinIcon.hSm
	}
	b, s, owned := loadIconHandles(curWinIcon.path, exePath)
	curWinIcon.hBig, curWinIcon.hSm, curWinIcon.owned = b, s, owned
	return b, s
}

func setActiveWindowIconPath(icoPath string) {
	curWinIcon.mu.Lock()
	if curWinIcon.path == icoPath {
		curWinIcon.mu.Unlock()
		return
	}
	curWinIcon.path = icoPath
	curWinIcon.mu.Unlock()
}

func syncAllWindowsIcon(mainHwnd uintptr, exePath, icoPath string) {
	b, s, owned := loadIconHandles(icoPath, exePath)
	if b == 0 && s == 0 {
		return
	}

	curWinIcon.mu.Lock()
	oldBig, oldSm, oldOwned := curWinIcon.hBig, curWinIcon.hSm, curWinIcon.owned
	curWinIcon.path = icoPath
	curWinIcon.hBig, curWinIcon.hSm, curWinIcon.owned = b, s, owned
	curWinIcon.mu.Unlock()

	seen := make(map[uintptr]struct{})
	applyOne := func(wh uintptr) {
		if wh == 0 {
			return
		}
		if _, dup := seen[wh]; dup {
			return
		}
		seen[wh] = struct{}{}
		if alive, _, _ := procIsWindow.Call(wh); alive == 0 {
			return
		}
		if b != 0 {
			procSendMessage.Call(wh, wmSetIcon, iconBig, b)
		}
		if s != 0 {
			procSendMessage.Call(wh, wmSetIcon, iconSmall, s)
		}
		const (
			swpNoSize       = 0x0001
			swpNoMove       = 0x0002
			swpNoZOrder     = 0x0004
			swpNoActivate   = 0x0010
			swpFrameChanged = 0x0020
		)
		procSetWindowPos.Call(wh, 0, 0, 0, 0, 0,
			swpNoSize|swpNoMove|swpNoZOrder|swpNoActivate|swpFrameChanged)
	}

	applyOne(mainHwnd)
	for _, wh := range listWindowHwnds() {
		applyOne(wh)
	}

	if oldOwned {
		if oldBig != 0 && oldBig != b {
			procDestroyIcon.Call(oldBig)
		}
		if oldSm != 0 && oldSm != s {
			procDestroyIcon.Call(oldSm)
		}
	}
}

func sameNormalizedPath(a, b string) bool {
	na := strings.TrimSpace(a)
	nb := strings.TrimSpace(b)
	if na == "" || nb == "" {
		return false
	}
	if abs, err := filepath.Abs(na); err == nil {
		na = abs
	}
	if abs, err := filepath.Abs(nb); err == nil {
		nb = abs
	}
	return strings.EqualFold(filepath.Clean(na), filepath.Clean(nb))
}

func getFolderPath(csidl int) string {
	buf := make([]uint16, maxPathUTF16)
	hr, _, _ := procSHGetFolderPathW.Call(0, uintptr(csidl), 0, 0, uintptr(unsafe.Pointer(&buf[0])))
	if hr != 0 {
		return ""
	}
	return syscall.UTF16ToString(buf)
}

func collectShortcutFiles(root string, maxDepth int) []string {
	if root == "" {
		return nil
	}
	var out []string
	baseDepth := strings.Count(filepath.Clean(root), string(os.PathSeparator))
	_ = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			depth := strings.Count(filepath.Clean(path), string(os.PathSeparator)) - baseDepth
			if depth > maxDepth {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.EqualFold(filepath.Ext(d.Name()), ".lnk") {
			out = append(out, path)
		}
		return nil
	})
	return out
}

func comRelease(obj uintptr) {
	if obj == 0 {
		return
	}
	vtable := *(*uintptr)(unsafe.Pointer(obj))
	release := *(*uintptr)(unsafe.Pointer(vtable + 2*unsafe.Sizeof(uintptr(0))))
	syscall.SyscallN(release, obj)
}

func comQueryInterface(obj uintptr, iid *winGUID) uintptr {
	if obj == 0 {
		return 0
	}
	var out uintptr
	vtable := *(*uintptr)(unsafe.Pointer(obj))
	qi := *(*uintptr)(unsafe.Pointer(vtable + 0))
	hr, _, _ := syscall.SyscallN(qi, obj, uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&out)))
	if int32(hr) < 0 {
		return 0
	}
	return out
}

func updateShortcutIfOwned(lnkPath, exePath, wantIcon string) bool {
	var sl uintptr
	hr, _, _ := procCoCreateInstanceIco.Call(
		uintptr(unsafe.Pointer(&clsidShellLink)),
		0,
		clsctxInprocServer,
		uintptr(unsafe.Pointer(&iidShellLinkW)),
		uintptr(unsafe.Pointer(&sl)),
	)
	if int32(hr) < 0 || sl == 0 {
		return false
	}
	defer comRelease(sl)

	pf := comQueryInterface(sl, &iidPersistFile)
	if pf == 0 {
		return false
	}
	defer comRelease(pf)

	lnkUTF16, err := syscall.UTF16PtrFromString(lnkPath)
	if err != nil {
		return false
	}

	pfVt := *(*uintptr)(unsafe.Pointer(pf))
	pfLoad := *(*uintptr)(unsafe.Pointer(pfVt + 5*unsafe.Sizeof(uintptr(0))))
	pfSave := *(*uintptr)(unsafe.Pointer(pfVt + 6*unsafe.Sizeof(uintptr(0))))

	// 先用只读模式探测 TargetPath，避免碰触任何无关快捷方式。
	hr, _, _ = syscall.SyscallN(pfLoad, pf, uintptr(unsafe.Pointer(lnkUTF16)), stgmRead)
	if int32(hr) < 0 {
		return false
	}

	slVt := *(*uintptr)(unsafe.Pointer(sl))
	slGetPath := *(*uintptr)(unsafe.Pointer(slVt + 3*unsafe.Sizeof(uintptr(0))))
	slGetIcon := *(*uintptr)(unsafe.Pointer(slVt + 16*unsafe.Sizeof(uintptr(0))))
	slSetIcon := *(*uintptr)(unsafe.Pointer(slVt + 17*unsafe.Sizeof(uintptr(0))))

	targetBuf := make([]uint16, maxPathUTF16)
	hr, _, _ = syscall.SyscallN(slGetPath, sl, uintptr(unsafe.Pointer(&targetBuf[0])), uintptr(len(targetBuf)), 0, 0)
	if int32(hr) < 0 {
		return false
	}
	if !sameNormalizedPath(syscall.UTF16ToString(targetBuf), exePath) {
		return false
	}

	curIconBuf := make([]uint16, maxPathUTF16)
	var curIconIdx int32
	hr, _, _ = syscall.SyscallN(slGetIcon, sl, uintptr(unsafe.Pointer(&curIconBuf[0])), uintptr(len(curIconBuf)), uintptr(unsafe.Pointer(&curIconIdx)))
	if int32(hr) >= 0 && curIconIdx == 0 && sameNormalizedPath(syscall.UTF16ToString(curIconBuf), wantIcon) {
		return false
	}

	// 确认目标精确匹配且图标不同后，以读写模式重新加载并复核一次再落盘。
	hr, _, _ = syscall.SyscallN(pfLoad, pf, uintptr(unsafe.Pointer(lnkUTF16)), stgmReadWrite)
	if int32(hr) < 0 {
		return false
	}
	targetBuf = make([]uint16, maxPathUTF16)
	hr, _, _ = syscall.SyscallN(slGetPath, sl, uintptr(unsafe.Pointer(&targetBuf[0])), uintptr(len(targetBuf)), 0, 0)
	if int32(hr) < 0 || !sameNormalizedPath(syscall.UTF16ToString(targetBuf), exePath) {
		return false
	}
	wantUTF16, err := syscall.UTF16PtrFromString(wantIcon)
	if err != nil {
		return false
	}
	hr, _, _ = syscall.SyscallN(slSetIcon, sl, uintptr(unsafe.Pointer(wantUTF16)), 0)
	if int32(hr) < 0 {
		return false
	}
	hr, _, _ = syscall.SyscallN(pfSave, pf, uintptr(unsafe.Pointer(lnkUTF16)), 1)
	if int32(hr) < 0 {
		return false
	}
	procSHChangeNotify.Call(shcneUpdateItem, shcnfPathW, uintptr(unsafe.Pointer(lnkUTF16)), 0)
	return true
}

// syncOwnedShortcuts 仅更新桌面与开始菜单中 TargetPath 精确等于 exePath 的已有快捷方式。
func syncOwnedShortcuts(exePath, icoPath string) {
	if exePath == "" {
		return
	}
	wantIcon := exePath
	if icoPath != "" {
		if st, err := os.Stat(icoPath); err == nil && !st.IsDir() {
			wantIcon = icoPath
		}
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	hr, _, _ := procCoInitializeExIcon.Call(0, coinitAptThreaded)
	// S_OK (0) 或 S_FALSE (1) 才配对 CoUninitialize；RPC_E_CHANGED_MODE 时线程已有套间。
	if hr == 0 || hr == 1 {
		defer procCoUninitializeIcon.Call()
	}

	seen := make(map[string]struct{})
	for _, root := range []string{getFolderPath(csidlDesktopDir), getFolderPath(csidlStartMenu)} {
		for _, lnk := range collectShortcutFiles(root, 3) {
			key := strings.ToLower(filepath.Clean(lnk))
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			updateShortcutIfOwned(lnk, exePath, wantIcon)
		}
	}
}
