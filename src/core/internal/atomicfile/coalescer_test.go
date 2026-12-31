package atomicfile

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCoalescerDebounceAndFlushAll(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "rules.json")

	c := NewCoalescer(60*time.Millisecond, 250*time.Millisecond)
	c.SetAsyncEnabled(true)
	defer c.SetAsyncEnabled(false)

	// 连续快速写入 50 次，热路径应迅速返回且不阻塞
	start := time.Now()
	for i := 1; i <= 50; i++ {
		if err := c.Enqueue(target, []byte(fmt.Sprintf(`{"v":%d}`, i)), 0o644, true); err != nil {
			t.Fatalf("Enqueue %d: %v", i, err)
		}
	}
	if elapsed := time.Since(start); elapsed > 40*time.Millisecond {
		t.Fatalf("50 async enqueues took too long: %v", elapsed)
	}

	// 立即 FlushAll 应把最后一版同步落盘
	if err := c.FlushAll(); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	got, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	if string(got) != `{"v":50}` {
		t.Fatalf("got %q, want %q", string(got), `{"v":50}`)
	}

	// 再写一版并等待防抖窗口自然落盘，应同步生成 .bak 为上一版
	if err := c.Enqueue(target, []byte(`{"v":51}`), 0o644, true); err != nil {
		t.Fatalf("Enqueue 51: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(target); err == nil && string(b) == `{"v":51}` {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	got, _ = os.ReadFile(target)
	if string(got) != `{"v":51}` {
		t.Fatalf("after debounce got %q, want %q", string(got), `{"v":51}`)
	}
	bak, err := os.ReadFile(target + ".bak")
	if err != nil {
		t.Fatalf("ReadFile .bak: %v", err)
	}
	if string(bak) != `{"v":50}` {
		t.Fatalf("bak = %q, want %q", string(bak), `{"v":50}`)
	}
}

func TestSyncWriteOverridesPendingAsync(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "config.json")

	EnableAsyncPersist(120 * time.Millisecond)
	defer DisableAsyncPersist()

	// 先异步入队旧内容
	if err := WriteFileAsync(target, []byte("stale-async"), 0o644); err != nil {
		t.Fatalf("WriteFileAsync: %v", err)
	}
	// 立即同步写入新内容，必须作废旧异步快照
	if err := WriteFile(target, []byte("fresh-sync"), 0o644); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	// 等过防抖窗口，确认旧快照不会反覆写回来
	time.Sleep(220 * time.Millisecond)
	got, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	if string(got) != "fresh-sync" {
		t.Fatalf("got %q, want %q (stale async overwrote sync)", string(got), "fresh-sync")
	}
}

func TestCoalescerConcurrentAndErrorCallback(t *testing.T) {
	dir := t.TempDir()
	c := NewCoalescer(25*time.Millisecond, 100*time.Millisecond)
	c.SetAsyncEnabled(true)
	defer c.SetAsyncEnabled(false)

	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			p := filepath.Join(dir, fmt.Sprintf("f%d.json", id%3))
			for i := 0; i < 30; i++ {
				_ = c.Enqueue(p, []byte(fmt.Sprintf(`{"g":%d,"i":%d}`, id, i)), 0o644, true)
			}
		}(g)
	}
	wg.Wait()
	if err := c.FlushAll(); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	for i := 0; i < 3; i++ {
		p := filepath.Join(dir, fmt.Sprintf("f%d.json", i))
		if b, err := os.ReadFile(p); err != nil || len(b) == 0 {
			t.Fatalf("file %s missing or empty: err=%v", p, err)
		}
	}

	// 验证写盘失败能触发错误回调（目标路径指向已存在的目录）
	badDir := filepath.Join(dir, "isdir")
	if err := os.MkdirAll(badDir, 0o755); err != nil {
		t.Fatal(err)
	}
	var errCount atomic.Int32
	c.SetErrorHandler(func(path string, err error) {
		if path != "" && err != nil {
			errCount.Add(1)
		}
	})
	_ = c.Enqueue(badDir, []byte("x"), 0o644, false)
	_ = c.FlushPath(badDir)
	if errCount.Load() == 0 {
		t.Fatalf("expected error callback to fire for invalid target path")
	}
}
