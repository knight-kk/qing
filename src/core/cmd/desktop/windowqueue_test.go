//go:build windows

package main

// windowqueue.go 的单测：这三块状态机都不依赖 WebView2/CGO，逻辑可以脱离真机验证。
// 注意：cmd/desktop 整包依赖 webview（CGO），所以本机 CGO=0 下 `go test ./cmd/desktop`
// 编不过；验证方式见 M3-report.md（把本文件与 windowqueue.go 拷到隔离模块跑）。

import (
	"reflect"
	"sync"
	"testing"
	"time"
)

func TestCreateQueueSerializesExecution(t *testing.T) {
	q := newCreateQueue()
	// 真正的 UI 线程调度器会异步执行；这里用 goroutine 模拟，故意让调度不保序，
	// 只由队列保证「同一时刻只有一个任务在跑」。
	dispatch := func(f func()) { go f() }

	var mu sync.Mutex
	active, maxActive := 0, 0
	var order []string
	done := make(chan struct{}, 4)

	for _, name := range []string{"a", "b", "c", "d"} {
		name := name
		if !q.reserve(name) {
			t.Fatalf("reserve(%s) 首次应成功", name)
		}
		q.push(name, func() {
			mu.Lock()
			active++
			if active > maxActive {
				maxActive = active
			}
			order = append(order, name)
			active--
			mu.Unlock()
			done <- struct{}{}
		}, dispatch)
	}

	for i := 0; i < 4; i++ {
		<-done
	}

	mu.Lock()
	defer mu.Unlock()
	if maxActive != 1 {
		t.Fatalf("同时有 %d 个创建任务在执行，要求全局串行", maxActive)
	}
	if want := []string{"a", "b", "c", "d"}; !reflect.DeepEqual(order, want) {
		t.Fatalf("执行顺序 %v，要求 FIFO %v", order, want)
	}
}

func TestCreateQueueDedupesSameKey(t *testing.T) {
	q := newCreateQueue()
	if !q.reserve("k") {
		t.Fatal("首次 reserve 应成功")
	}
	if q.reserve("k") {
		t.Fatal("同 key 重复 reserve 应失败（同 key 去重）")
	}
	if !q.reserve("k2") {
		t.Fatal("不同 key 不应被去重")
	}
	q.release("k")
	if !q.reserve("k") {
		t.Fatal("release 之后应可重新占位")
	}
}

func TestCreateQueueFailureReleasesNext(t *testing.T) {
	q := newCreateQueue()
	q.reserve("boom")
	func() {
		defer func() { _ = recover() }() // 创建动作 panic 不属于本状态机要处理的范畴
		q.push("boom", func() { panic("创建失败") }, nil)
	}()
	if !q.reserve("boom") {
		t.Fatal("失败之后占位必须已释放，否则这个 key 再也打不开")
	}
}

func TestEvalQueueIsolatesByHwnd(t *testing.T) {
	q := newEvalQueue()
	q.push(1, "a")
	q.push(2, "b")
	q.push(1, "c")

	if got := q.drain(1); !reflect.DeepEqual(got, []string{"a", "c"}) {
		t.Fatalf("hwnd=1 取到 %v，要求按入队顺序 [a c]", got)
	}
	if got := q.drain(2); !reflect.DeepEqual(got, []string{"b"}) {
		t.Fatalf("hwnd=2 取到 %v，要求 [b]（按窗口隔离）", got)
	}
	if got := q.drain(1); len(got) != 0 {
		t.Fatalf("drain 之后不应残留：%v", got)
	}

	q.push(3, "x")
	q.drop(3)
	if got := q.drain(3); len(got) != 0 {
		t.Fatalf("drop 之后不应残留：%v", got)
	}

	q.push(0, "ignored")
	if got := q.drain(0); len(got) != 0 {
		t.Fatalf("hwnd=0 不应入队：%v", got)
	}
}

func TestCloseDeferPostsOnce(t *testing.T) {
	s := newCloseConfirmState()
	const hwnd = 42

	if wait, post := s.begin(hwnd); wait || post {
		t.Fatal("未登记脏确认的子窗不应被拦截")
	}

	s.mark(hwnd)
	wait, post := s.begin(hwnd)
	if !wait || !post {
		t.Fatal("首次关闭应当拦截并投递确认")
	}
	for i := 0; i < 3; i++ {
		if wait, post := s.begin(hwnd); !wait || post {
			t.Fatalf("等回电期间第 %d 次关闭：应拦截且不再投递确认", i+2)
		}
	}
}

func TestCloseDeferTimeoutReleasesOnce(t *testing.T) {
	s := newCloseConfirmState()
	const hwnd = 43
	s.mark(hwnd)
	s.begin(hwnd)

	if !s.timeout(hwnd) {
		t.Fatal("等待超时应当放行（页面可能已卡死）")
	}
	if s.timeout(hwnd) {
		t.Fatal("已不在等待态时超时不得再次放行")
	}
}

func TestCloseDeferApprovePassesOnce(t *testing.T) {
	s := newCloseConfirmState()
	const hwnd = 44
	s.mark(hwnd)
	s.begin(hwnd)
	s.approve(hwnd) // 页面回电 nativeFinishClose

	if wait, post := s.begin(hwnd); wait || post {
		t.Fatal("前端已确认放行后不应再拦截")
	}
	// 放行只消费一次：多个 WM_CLOSE 里只有紧接回电的那一次被放行。
	// （同一轮关闭里不会再插进第二条 WM_CLOSE —— 放行与真正关闭在同一条消息里完成。）
	if s.timeout(hwnd) {
		t.Fatal("已回电的窗口超时不应放行")
	}
}

func TestCloseDeferUnmarkStopsTimeout(t *testing.T) {
	s := newCloseConfirmState()
	const hwnd = 45
	s.mark(hwnd)
	s.begin(hwnd)
	s.unmark(hwnd)
	if s.timeout(hwnd) {
		t.Fatal("已注销（窗口已销毁/hwnd 可能被复用）的窗口超时不得放行")
	}
}

func TestCloseDeferCancelWaitAllowsRepost(t *testing.T) {
	s := newCloseConfirmState()
	const hwnd = 46
	s.mark(hwnd)
	s.begin(hwnd)
	s.cancelWait(hwnd) // 发现没有页面可询问
	if wait, post := s.begin(hwnd); !wait || !post {
		t.Fatal("撤销等待态后再次关闭应当重新投递确认")
	}
	s.mark(hwnd) // 重新登记（新窗口复用同一 hwnd）
	if wait, post := s.begin(hwnd); !wait || !post {
		t.Fatal("mark 之后应当重新进入拦截+投递")
	}
}

func TestCloseDeferPromptingCancelsTimeout(t *testing.T) {
	s := newCloseConfirmState()
	const hwnd = 47
	s.mark(hwnd)
	if wait, post := s.begin(hwnd); !wait || !post {
		t.Fatal("首次关闭应当拦截并投递确认")
	}
	s.markPrompting(hwnd) // 前端已弹窗，取消假死超时

	if s.timeout(hwnd) {
		t.Fatal("前端已弹出确认框（prompting），5s 超时不得强杀窗口")
	}
	if wait, post := s.begin(hwnd); !wait || post {
		t.Fatal("确认框打开期间重复关闭应拦截且不再投递第二个确认")
	}
	s.approve(hwnd)
	if wait, post := s.begin(hwnd); wait || post {
		t.Fatal("用户确认放弃并关闭后，approve 应一次性放行")
	}
}

func TestCloseDeferCancelFromPromptingAllowsNextClose(t *testing.T) {
	s := newCloseConfirmState()
	const hwnd = 48
	s.mark(hwnd)
	s.begin(hwnd)
	s.markPrompting(hwnd)
	s.cancelWait(hwnd) // 用户点击「取消」继续编辑

	if s.timeout(hwnd) {
		t.Fatal("取消等待后超时不得误放行")
	}
	if wait, post := s.begin(hwnd); !wait || !post {
		t.Fatal("用户取消后再次点关闭应重新拦截并投递确认")
	}
	if !s.timeout(hwnd) {
		t.Fatal("重新进入 pending 且未回电时，超时仍应兜底放行")
	}
}

func TestMainCloseNormalAckAndFinish(t *testing.T) {
	s := newMainCloseState()
	t0 := time.Unix(1000, 0)

	act, gen, reason := s.onClose(t0, true)
	if act != mainCloseStartWait || reason != "" {
		t.Fatalf("首次关闭应进入等待，实得 act=%v reason=%q", act, reason)
	}
	if !s.stillWaiting() {
		t.Fatal("等待期间 stillWaiting 应为 true")
	}
	if !s.ack() {
		t.Fatal("首次 ack 应成功")
	}
	if s.ack() {
		t.Fatal("重复 ack 应返回 false")
	}
	if s.expireAck(gen) {
		t.Fatal("已收到 ACK 后，expireAck 不得误中断保存")
	}
	if !s.finish() {
		t.Fatal("finish 应返回 true")
	}
	if s.stillWaiting() {
		t.Fatal("finish 后 stillWaiting 应为 false")
	}
	act2, _, reason2 := s.onClose(t0.Add(20*time.Millisecond), true)
	if act2 != mainCloseProceed || reason2 != "" {
		t.Fatalf("finish 后再次 WM_CLOSE 应正常放行，实得 act=%v reason=%q", act2, reason2)
	}
}

func TestMainCloseWebViewDeadImmediate(t *testing.T) {
	s := newMainCloseState()
	t0 := time.Unix(1000, 0)

	act, _, reason := s.onClose(t0, false)
	if act != mainCloseProceed || reason != "webview-dead" {
		t.Fatalf("空壳首次关闭应立刻放行，实得 act=%v reason=%q", act, reason)
	}

	actWait, gen, _ := s.onClose(t0.Add(time.Second), true)
	if actWait != mainCloseStartWait {
		t.Fatalf("存活时应进入等待，实得 act=%v", actWait)
	}
	actDead, _, reasonDead := s.onClose(t0.Add(1100*time.Millisecond), false)
	if actDead != mainCloseProceed || reasonDead != "webview-dead" {
		t.Fatalf("等待中发现空壳应立刻放行，实得 act=%v reason=%q", actDead, reasonDead)
	}
	if s.expireAck(gen) || s.expireSave(gen) {
		t.Fatal("空壳强退后旧代次定时器不得再触发")
	}
}

func TestMainCloseNoAckTimeoutFastFallback(t *testing.T) {
	s := newMainCloseState()
	t0 := time.Unix(1000, 0)

	act, gen, _ := s.onClose(t0, true)
	if act != mainCloseStartWait {
		t.Fatalf("首次关闭应进入等待，实得 act=%v", act)
	}
	if !s.expireAck(gen) {
		t.Fatal("未收到 ACK 时 expireAck 应提前放行")
	}
	if s.expireSave(gen) {
		t.Fatal("expireAck 放行后 expireSave 不得重复触发")
	}
	act2, _, _ := s.onClose(t0.Add(mainCloseAckTimeout), true)
	if act2 != mainCloseProceed {
		t.Fatalf("超时后的 WM_CLOSE 应放行，实得 act=%v", act2)
	}
}

func TestMainCloseRepeatClickEscapeValve(t *testing.T) {
	s := newMainCloseState()
	t0 := time.Unix(1000, 0)

	// 未 ACK 场景：<300ms 防抖忽略，>=300ms 直接强退。
	s.onClose(t0, true)
	if act, _, _ := s.onClose(t0.Add(100*time.Millisecond), true); act != mainCloseIgnoreRepeat {
		t.Fatalf("防抖窗口内重复关闭应忽略，实得 act=%v", act)
	}
	if act, _, reason := s.onClose(t0.Add(mainCloseRepeatNoAckMinAge), true); act != mainCloseProceed || reason != "force-repeat-no-ack" {
		t.Fatalf("未 ACK 且超过防抖窗口再点关闭应强退，实得 act=%v reason=%q", act, reason)
	}

	// 已 ACK 场景：前两次或 <1.5s 忽略，>=1.5s 且累计 3 次重复点击强退。
	s.onClose(t0.Add(time.Second), true)
	s.ack()
	if act, _, _ := s.onClose(t0.Add(1200*time.Millisecond), true); act != mainCloseIgnoreRepeat {
		t.Fatalf("第 1 次重复点击应忽略，实得 act=%v", act)
	}
	if act, _, _ := s.onClose(t0.Add(3000*time.Millisecond), true); act != mainCloseIgnoreRepeat {
		t.Fatalf("第 2 次重复点击应忽略，实得 act=%v", act)
	}
	if act, _, reason := s.onClose(t0.Add(3100*time.Millisecond), true); act != mainCloseProceed || reason != "force-repeat-saving" {
		t.Fatalf("已 ACK 且 >=1.5s 第 3 次重复点击应强退，实得 act=%v reason=%q", act, reason)
	}
}

func TestMainCloseStaleTimerIgnored(t *testing.T) {
	s := newMainCloseState()
	t0 := time.Unix(1000, 0)

	_, gen1, _ := s.onClose(t0, true)
	s.finish()
	s.onClose(t0.Add(50*time.Millisecond), true) // 消费 done，放行第一轮

	_, gen2, _ := s.onClose(t0.Add(time.Second), true)
	if gen1 == gen2 {
		t.Fatal("新一轮关闭应递增 gen")
	}
	if s.expireAck(gen1) || s.expireSave(gen1) {
		t.Fatal("上一轮的 gen 不得触发第二轮超时")
	}
	if !s.stillWaiting() {
		t.Fatal("第二轮等待状态不应被旧定时器破坏")
	}
}
