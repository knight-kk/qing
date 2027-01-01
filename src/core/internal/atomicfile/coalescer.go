package atomicfile

import (
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultCoalesceDebounce = 150 * time.Millisecond
	defaultCoalesceMaxWait  = 600 * time.Millisecond
)

// Coalescer 按文件路径分桶的异步合并写盘调度器。
//
// 设计目标：
// 1. 保存热路径只做内存更新与轻量投递，不被 Windows NTFS FlushFileBuffers / 安全软件扫描阻塞；
// 2. 同一文件短时间内连续多次保存合并为 1 次真实原子落盘，并受 maxWait 上限保护不发生饥饿；
// 3. 同一路径严格串行写盘，同步 WriteFile 会作废更早的待写快照，杜绝旧数据反覆写新数据；
// 4. 退出或数据导出前调用 FlushAll 强制把全部脏数据同步落盘。
type Coalescer struct {
	asyncEnabled atomic.Bool
	debounceNs   atomic.Int64
	maxWaitNs    atomic.Int64
	errHandler   atomic.Pointer[func(path string, err error)]

	mu    sync.Mutex
	slots map[string]*fileSlot
}

type fileSlot struct {
	path string

	// writeMu 保证同一路径同一时刻只有一次磁盘写操作，不阻塞 Enqueue 更新待写快照。
	writeMu sync.Mutex

	mu          sync.Mutex
	pending     bool
	data        []byte
	perm        os.FileMode
	withBackup  bool
	gen         uint64
	firstQueued time.Time
	timer       *time.Timer
	writing     bool
}

// DefaultCoalescer 为进程级共享的异步落盘合并器。
// 默认关闭异步（同步直写），确保单测直接读盘 100% 确定；由各可执行入口启动时显式开启。
var DefaultCoalescer = NewCoalescer(defaultCoalesceDebounce, defaultCoalesceMaxWait)

// NewCoalescer 创建一个新的合并写盘调度器（初始为同步模式，需显式调用 SetAsyncEnabled(true)）。
func NewCoalescer(debounce, maxWait time.Duration) *Coalescer {
	if debounce <= 0 {
		debounce = defaultCoalesceDebounce
	}
	if maxWait < debounce {
		maxWait = debounce * 4
	}
	c := &Coalescer{
		slots: make(map[string]*fileSlot),
	}
	c.debounceNs.Store(int64(debounce))
	c.maxWaitNs.Store(int64(maxWait))
	return c
}

// SetAsyncEnabled 开关异步合并写盘。关闭时会自动刷盘，确保待写任务不遗留。
func (c *Coalescer) SetAsyncEnabled(enabled bool) {
	if enabled {
		c.asyncEnabled.Store(true)
		return
	}
	c.asyncEnabled.Store(false)
	_ = c.FlushAll()
}

// SetTimings 调整防抖窗口与最大等待上限。
func (c *Coalescer) SetTimings(debounce, maxWait time.Duration) {
	if debounce <= 0 {
		debounce = defaultCoalesceDebounce
	}
	if maxWait < debounce {
		maxWait = debounce * 4
	}
	c.debounceNs.Store(int64(debounce))
	c.maxWaitNs.Store(int64(maxWait))
}

// SetErrorHandler 注册后台异步写盘失败时的回调（用于日志/SSE 告警）。
func (c *Coalescer) SetErrorHandler(fn func(path string, err error)) {
	if fn == nil {
		c.errHandler.Store(nil)
		return
	}
	c.errHandler.Store(&fn)
}

func normalizeSlotKey(path string) string {
	cleaned := filepath.Clean(path)
	if runtime.GOOS == "windows" {
		return strings.ToLower(cleaned)
	}
	return cleaned
}

func (c *Coalescer) getOrCreateSlot(path string) *fileSlot {
	key := normalizeSlotKey(path)
	c.mu.Lock()
	defer c.mu.Unlock()
	if s, ok := c.slots[key]; ok {
		return s
	}
	s := &fileSlot{path: filepath.Clean(path)}
	c.slots[key] = s
	return s
}

func (c *Coalescer) getSlot(path string) *fileSlot {
	key := normalizeSlotKey(path)
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.slots[key]
}

// beginSyncWrite 在同步直写前获取同路径写锁并作废尚未执行的旧异步快照。
func (c *Coalescer) beginSyncWrite(path string) func() {
	s := c.getSlot(path)
	if s == nil {
		return func() {}
	}
	s.writeMu.Lock()
	s.mu.Lock()
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	s.pending = false
	s.data = nil
	s.withBackup = false
	s.firstQueued = time.Time{}
	s.gen++
	s.mu.Unlock()
	return s.writeMu.Unlock
}

// Enqueue 提交一次写盘请求。异步关闭时退化为同步原子写；异步开启时立即返回并后台合并落盘。
func (c *Coalescer) Enqueue(path string, data []byte, perm os.FileMode, withBackup bool) error {
	if !c.asyncEnabled.Load() {
		if withBackup {
			return WriteFileWithBackup(path, data, perm)
		}
		return WriteFile(path, data, perm)
	}

	cp := make([]byte, len(data))
	copy(cp, data)

	s := c.getOrCreateSlot(path)
	debounce := time.Duration(c.debounceNs.Load())
	maxWait := time.Duration(c.maxWaitNs.Load())

	s.mu.Lock()
	s.path = filepath.Clean(path)
	s.data = cp
	s.perm = perm
	if withBackup {
		s.withBackup = true
	}
	s.pending = true
	s.gen++
	now := time.Now()
	if s.firstQueued.IsZero() {
		s.firstQueued = now
	}
	delay := debounce
	if elapsed := now.Sub(s.firstQueued); elapsed >= maxWait {
		delay = 0
	} else if remain := maxWait - elapsed; remain < delay {
		delay = remain
	}
	if s.timer != nil {
		s.timer.Stop()
	}
	if !s.writing {
		gen := s.gen
		s.timer = time.AfterFunc(delay, func() {
			c.drainSlot(s, gen)
		})
	}
	s.mu.Unlock()
	return nil
}

// drainSlot 把槽位内最新快照顺序落盘，若写盘期间又有新快照入队则继续按防抖窗口补写。
func (c *Coalescer) drainSlot(s *fileSlot, expectedGen uint64) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	s.mu.Lock()
	if !s.pending {
		s.mu.Unlock()
		return
	}
	// expectedGen != 0 时表示由定时器触发；若期间已被刷新或新定时器接管，跳过多余执行。
	if expectedGen != 0 && s.gen != expectedGen {
		s.mu.Unlock()
		return
	}
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	path := s.path
	data := s.data
	perm := s.perm
	withBackup := s.withBackup
	s.pending = false
	s.data = nil
	s.withBackup = false
	s.firstQueued = time.Time{}
	s.writing = true
	s.mu.Unlock()

	var err error
	if withBackup {
		err = writeFileWithBackupInternal(path, data, perm)
	} else {
		err = writeFileInternal(path, data, perm, true)
	}
	if err != nil {
		c.reportError(path, err)
	}

	s.mu.Lock()
	s.writing = false
	if s.pending {
		debounce := time.Duration(c.debounceNs.Load())
		maxWait := time.Duration(c.maxWaitNs.Load())
		delay := debounce
		if !s.firstQueued.IsZero() {
			elapsed := time.Since(s.firstQueued)
			if elapsed >= maxWait {
				delay = 0
			} else if remain := maxWait - elapsed; remain < delay {
				delay = remain
			}
		}
		gen := s.gen
		s.timer = time.AfterFunc(delay, func() {
			c.drainSlot(s, gen)
		})
	}
	s.mu.Unlock()
}

func (c *Coalescer) reportError(path string, err error) {
	log.Printf("异步持久化落盘失败(%s): %v", path, err) // i18n-ignore
	if h := c.errHandler.Load(); h != nil && *h != nil {
		(*h)(path, err)
	}
}

// FlushPath 同步等待指定路径所有待写/在写任务落盘完成。
func (c *Coalescer) FlushPath(path string) error {
	s := c.getSlot(path)
	if s == nil {
		return nil
	}
	return c.flushSlot(s)
}

func (c *Coalescer) flushSlot(s *fileSlot) error {
	var lastErr error
	for {
		s.writeMu.Lock()
		s.mu.Lock()
		if s.timer != nil {
			s.timer.Stop()
			s.timer = nil
		}
		if !s.pending {
			s.mu.Unlock()
			s.writeMu.Unlock()
			return lastErr
		}
		path := s.path
		data := s.data
		perm := s.perm
		withBackup := s.withBackup
		s.pending = false
		s.data = nil
		s.withBackup = false
		s.firstQueued = time.Time{}
		s.writing = true
		s.mu.Unlock()

		var err error
		if withBackup {
			err = writeFileWithBackupInternal(path, data, perm)
		} else {
			err = writeFileInternal(path, data, perm, true)
		}
		if err != nil {
			lastErr = err
			c.reportError(path, err)
		}

		s.mu.Lock()
		s.writing = false
		more := s.pending
		s.mu.Unlock()
		s.writeMu.Unlock()

		if !more {
			return lastErr
		}
	}
}

// FlushAll 同步刷出所有已入队或正在写入的配置文件，供优雅退出与数据导出前调用。
func (c *Coalescer) FlushAll() error {
	c.mu.Lock()
	slots := make([]*fileSlot, 0, len(c.slots))
	for _, s := range c.slots {
		slots = append(slots, s)
	}
	c.mu.Unlock()

	var (
		wg       sync.WaitGroup
		errMu    sync.Mutex
		firstErr error
	)
	for _, s := range slots {
		s.mu.Lock()
		need := s.pending || s.writing
		s.mu.Unlock()
		if !need {
			continue
		}
		wg.Add(1)
		go func(slot *fileSlot) {
			defer wg.Done()
			if err := c.flushSlot(slot); err != nil {
				errMu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				errMu.Unlock()
			}
		}(s)
	}
	wg.Wait()
	return firstErr
}

// EnableAsyncPersist 开启进程级默认异步合并写盘，通常由可执行入口启动时调用。
func EnableAsyncPersist(debounce time.Duration) {
	if debounce <= 0 {
		debounce = defaultCoalesceDebounce
	}
	DefaultCoalescer.SetTimings(debounce, debounce*4)
	DefaultCoalescer.SetAsyncEnabled(true)
}

// DisableAsyncPersist 关闭进程级默认异步合并写盘并先将所有待写数据刷盘。
func DisableAsyncPersist() {
	DefaultCoalescer.SetAsyncEnabled(false)
}

// IsAsyncPersistEnabled 返回进程级默认异步合并写盘是否已开启。
func IsAsyncPersistEnabled() bool {
	return DefaultCoalescer.asyncEnabled.Load()
}

// SetPersistErrorHandler 注册进程级异步落盘失败回调。
func SetPersistErrorHandler(fn func(path string, err error)) {
	DefaultCoalescer.SetErrorHandler(fn)
}

// WriteFileAsync 使用进程级默认合并器写盘（无 .bak）。
func WriteFileAsync(path string, data []byte, perm os.FileMode) error {
	return DefaultCoalescer.Enqueue(path, data, perm, false)
}

// WriteFileWithBackupAsync 使用进程级默认合并器写盘（保留异步无 fsync 的 .bak）。
func WriteFileWithBackupAsync(path string, data []byte, perm os.FileMode) error {
	return DefaultCoalescer.Enqueue(path, data, perm, true)
}

// FlushPath 同步刷出指定路径的待写快照。
func FlushPath(path string) error {
	return DefaultCoalescer.FlushPath(path)
}

// FlushAll 同步刷出进程级默认合并器中的全部待写快照。
func FlushAll() error {
	return DefaultCoalescer.FlushAll()
}
