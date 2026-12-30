package uisrv

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func makeTestPNGDataURL(t *testing.T, size int, c color.NRGBA) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode(%d): %v", size, err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestBuildMultiSizeICO(t *testing.T) {
	f256 := makeTestPNGDataURL(t, 256, color.NRGBA{R: 15, G: 37, B: 64, A: 255})
	f16 := makeTestPNGDataURL(t, 16, color.NRGBA{R: 15, G: 37, B: 64, A: 255})
	ico, err := buildMultiSizeICO([]string{f256, f16, f16})
	if err != nil {
		t.Fatalf("buildMultiSizeICO: %v", err)
	}
	if got := binary.LittleEndian.Uint16(ico[0:2]); got != 0 {
		t.Fatalf("reserved = %d, want 0", got)
	}
	if got := binary.LittleEndian.Uint16(ico[2:4]); got != 1 {
		t.Fatalf("type = %d, want 1", got)
	}
	if got := binary.LittleEndian.Uint16(ico[4:6]); got != 2 {
		t.Fatalf("count = %d, want 2 (deduped)", got)
	}
	// sorted ascending: 16 first, 256 (encoded as 0) second
	if ico[6] != 16 || ico[7] != 16 {
		t.Fatalf("entry0 dim = (%d,%d), want (16,16)", ico[6], ico[7])
	}
	if ico[22] != 0 || ico[23] != 0 {
		t.Fatalf("entry1 dim = (%d,%d), want (0,0) for 256", ico[22], ico[23])
	}

	if _, err := buildMultiSizeICO([]string{"not-base64"}); err == nil {
		t.Fatal("expected error for invalid base64")
	}
	if _, err := buildMultiSizeICO(nil); err == nil {
		t.Fatal("expected error for empty frames")
	}
}

func TestThemePost_IconFramesPersistNotifyAndReset(t *testing.T) {
	dir := t.TempDir()
	srv := newConfigServerIn(t, dir)
	ch := srv.SubscribeIcon()
	defer srv.UnsubscribeIcon(ch)

	// 写入自定义图标帧：应落盘 app_0f2540.ico 并推送给订阅者
	f16 := makeTestPNGDataURL(t, 16, color.NRGBA{R: 15, G: 37, B: 64, A: 255})
	f32 := makeTestPNGDataURL(t, 32, color.NRGBA{R: 15, G: 37, B: 64, A: 255})
	body := `{"iconBg":"#0F2540","iconFrames":["` + f16 + `","` + f32 + `"]}`
	req := httptest.NewRequest(http.MethodPost, "/api/theme", bytes.NewBufferString(body))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST iconFrames status=%d body=%s", rec.Code, rec.Body.String())
	}
	wantPath := filepath.Join(dir, "icons", "app_0f2540.ico")
	if _, err := os.Stat(wantPath); err != nil {
		t.Fatalf("expected ico file %s: %v", wantPath, err)
	}
	select {
	case ev := <-ch:
		if ev.Bg != "#0f2540" || ev.Fg != DefaultIconFgHex || ev.Path != wantPath {
			t.Fatalf("unexpected icon event: %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for icon event")
	}

	// 白底 + 曜黑主体色：应生成唯一文件名 app_ffffff_1e293b.ico 并清理旧文件
	bodyFg := `{"iconBg":"#ffffff","iconFg":"#1E293B","iconFrames":["` + f16 + `","` + f32 + `"]}`
	req = httptest.NewRequest(http.MethodPost, "/api/theme", bytes.NewBufferString(bodyFg))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST iconFg status=%d body=%s", rec.Code, rec.Body.String())
	}
	wantFgPath := filepath.Join(dir, "icons", "app_ffffff_1e293b.ico")
	if _, err := os.Stat(wantFgPath); err != nil {
		t.Fatalf("expected ico file %s: %v", wantFgPath, err)
	}
	if _, err := os.Stat(wantPath); !os.IsNotExist(err) {
		t.Fatalf("expected previous ico %s to be removed, err=%v", wantPath, err)
	}
	select {
	case ev := <-ch:
		if ev.Bg != DefaultIconBgHex || ev.Fg != "#1e293b" || ev.Path != wantFgPath {
			t.Fatalf("unexpected fg icon event: %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for fg icon event")
	}

	// 切回默认双瓷白：应推送空 Path 并清理历史 app_*.ico
	req = httptest.NewRequest(http.MethodPost, "/api/theme", bytes.NewBufferString(`{"iconBg":"#ffffff","iconFg":"#ffffff"}`))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST reset status=%d body=%s", rec.Code, rec.Body.String())
	}
	select {
	case ev := <-ch:
		if ev.Bg != DefaultIconBgHex || ev.Fg != DefaultIconFgHex || ev.Path != "" {
			t.Fatalf("unexpected reset event: %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for reset event")
	}
	if _, err := os.Stat(wantFgPath); !os.IsNotExist(err) {
		t.Fatalf("expected stale ico %s to be removed, err=%v", wantFgPath, err)
	}
}
