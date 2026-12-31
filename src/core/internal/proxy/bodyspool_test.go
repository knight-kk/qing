package proxy

// 大响应正文落盘 + 截断标记回归测试。
//
// 守的是一组「静默不完整」缺陷：
// - 响应体超过 512KB 时，内存副本只有前 512KB —— 必须**如实**标 truncated；
// （旧判据是「追加时溢出」，读取块恰好对齐上限时永远不成立 ⇒ 4MB 分块下载截断了却不标）
// - 二进制/超大响应过去一个字节都不留、也没有任何说明 —— 现在必须给出原因，
// 并且（默认开启时）把**完整原始字节**落盘，供 /api/flow/{id}/body 取回；
// - 落盘文件必须与会话同生命周期（删除/清空/淘汰后不留孤儿），目录总量有上限。

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// chunkedFlushHandler 按 fixed 大小分片写出、每片 Flush + 短暂停顿。
//
// 为什么要停顿：测试要复现「读取块恰好对齐捕获上限」这个边界 —— 不停顿的话
// Transport 一次就能读走 32KB，边界条件根本触发不到，旧判据的漏标也就测不出来。
func chunkedFlushHandler(body []byte, fixed int, contentType string, withLength bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		if withLength {
			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		}
		w.WriteHeader(http.StatusOK)
		fl, _ := w.(http.Flusher)
		for i := 0; i < len(body); i += fixed {
			end := i + fixed
			if end > len(body) {
				end = len(body)
			}
			if _, err := w.Write(body[i:end]); err != nil {
				return
			}
			if fl != nil {
				fl.Flush()
			}
			time.Sleep(time.Millisecond)
		}
	}
}

// readSpooledBody 通过公开入口取回落盘正文（就是 /api/flow/{id}/body 读的那份文件）。
func readSpooledBody(t *testing.T, s *Server, id string) []byte {
	t.Helper()
	p, ok := s.BodyFilePath(id)
	if !ok {
		t.Fatalf("会话 %s 没有落盘文件", id)
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("读落盘文件失败: %v", err)
	}
	return b
}

// TestRespTruncatedFlagSurvivesChunkAlignment 是本次核心回归：
// 捕获上限 1024、响应体 8192 且按 1024 分片（正好整除）——
// 旧实现「追加溢出才算截断」在整除时永远不成立，会给出 truncated=false。
func TestRespTruncatedFlagSurvivesChunkAlignment(t *testing.T) {
	const limit = int64(1024)
	body := []byte(strings.Repeat("a", 8192))

	for _, withLength := range []bool{true, false} {
		name := "chunked"
		if withLength {
			name = "content-length"
		}
		t.Run(name, func(t *testing.T) {
			upstream := httptest.NewServer(chunkedFlushHandler(body, 1024, "text/plain", withLength))
			defer upstream.Close()

			s := newTestServer(limit)
			stubUpstream(s, upstream)
			ch := s.Subscribe()
			defer s.Unsubscribe(ch)

			req := httptest.NewRequest(http.MethodGet, "http://example.com/big", nil)
			rec := httptest.NewRecorder()
			s.handlePlainHTTP(rec, req)

			if got := rec.Body.Len(); got != len(body) {
				t.Fatalf("客户端实收 %d 字节，应为 %d（转发完整性）", got, len(body))
			}
			f := waitFlow(t, ch)
			if f.RespBodyKept != limit {
				t.Fatalf("内存副本应保留 %d 字节，实际 %d", limit, f.RespBodyKept)
			}
			if !f.RespTruncated {
				t.Fatalf("正文被截断却没标 truncated（seen=%d kept=%d）——块对齐漏标回归",
					f.RespBodySize, f.RespBodyKept)
			}
		})
	}
}

// TestBodySpoolKeepsCompleteBytes 验证：落盘文件与客户端收到的**逐字节一致**，
// 且 Flow 上的文件信息可用于详情展示。
func TestBodySpoolKeepsCompleteBytes(t *testing.T) {
	const limit = int64(1024)
	body := []byte(strings.Repeat("payload-", 2048)) // 16KB

	upstream := httptest.NewServer(chunkedFlushHandler(body, 4096, "text/plain", true))
	defer upstream.Close()

	s := newTestServer(limit)
	s.SetBodySpool(t.TempDir(), true, 0, 0)
	stubUpstream(s, upstream)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	req := httptest.NewRequest(http.MethodGet, "http://example.com/download", nil)
	rec := httptest.NewRecorder()
	s.handlePlainHTTP(rec, req)

	f := waitFlow(t, ch)
	if f.RespBodyFile == "" {
		t.Fatal("超过捕获上限的响应应当落盘，但 Flow 上没有文件名")
	}
	if f.RespBodyFileSize != int64(len(body)) {
		t.Fatalf("落盘大小 = %d，应为 %d", f.RespBodyFileSize, len(body))
	}
	if f.RespBodyFileCapped {
		t.Fatal("16KB 远小于单文件上限，不应标记 capped")
	}
	if f.RespBodyKept != limit {
		t.Fatalf("内存副本 = %d，应为上限 %d（落盘不应改变内存策略）", f.RespBodyKept, limit)
	}
	got := readSpooledBody(t, s, f.ID)
	if string(got) != string(body) {
		t.Fatalf("落盘内容与原始响应不一致：%d vs %d 字节", len(got), len(body))
	}
	if rec.Body.String() != string(body) {
		t.Fatal("客户端收到的字节不完整（落盘影响了转发路径）")
	}
}

// TestBodySpoolBinaryTypeGetsFileAndReason 验证：命中「二进制类型不保留内存副本」的响应
// 仍然完整落盘，并在 Flow 上写明原因（而不是留一片没有任何解释的空白）。
func TestBodySpoolBinaryTypeGetsFileAndReason(t *testing.T) {
	body := []byte(strings.Repeat("Z", 5000))

	upstream := httptest.NewServer(chunkedFlushHandler(body, 2500, "application/octet-stream", true))
	defer upstream.Close()

	s := newTestServer(512 * 1024)
	s.SetBodySpool(t.TempDir(), true, 0, 0)
	stubUpstream(s, upstream)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	req := httptest.NewRequest(http.MethodGet, "http://example.com/file.bin", nil)
	rec := httptest.NewRecorder()
	s.handlePlainHTTP(rec, req)

	f := waitFlow(t, ch)
	if f.RespBodyOmitted != "binary_type" {
		t.Fatalf("未保留正文的原因应为 binary_type，实际 %q", f.RespBodyOmitted)
	}
	if f.RespBody != "" {
		t.Fatal("二进制类型的正文不应进内存副本")
	}
	if f.RespBodyFileSize != int64(len(body)) {
		t.Fatalf("二进制响应应完整落盘 %d 字节，实际 %d", len(body), f.RespBodyFileSize)
	}
	if got := readSpooledBody(t, s, f.ID); string(got) != string(body) {
		t.Fatal("落盘的二进制内容与原始响应不一致")
	}
}

// TestBodySpoolDisabledKeepsHistoricalBehaviour 验证：关掉落盘后行为与历史完全一致
// （只有截断标记/原因，没有任何文件），避免「功能没开却悄悄写盘」。
func TestBodySpoolDisabledKeepsHistoricalBehaviour(t *testing.T) {
	dir := t.TempDir()
	body := []byte(strings.Repeat("q", 4096))

	upstream := httptest.NewServer(chunkedFlushHandler(body, 2048, "application/octet-stream", true))
	defer upstream.Close()

	s := newTestServer(1024)
	s.SetBodySpool(dir, false, 0, 0)
	stubUpstream(s, upstream)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	req := httptest.NewRequest(http.MethodGet, "http://example.com/x.bin", nil)
	rec := httptest.NewRecorder()
	s.handlePlainHTTP(rec, req)

	f := waitFlow(t, ch)
	if f.RespBodyFile != "" {
		t.Fatal("落盘已关闭，不应产生文件")
	}
	if f.RespBodyOmitted != "binary_type" {
		t.Fatalf("仍应写明未保留原因，实际 %q", f.RespBodyOmitted)
	}
	if f.RespBodySize != len(body) {
		t.Fatalf("响应大小应记录完整转发量 %d，实际 %d", len(body), f.RespBodySize)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("读目录失败: %v", err)
	}
	for _, e := range entries {
		if filepath.Ext(e.Name()) == ".bin" {
			t.Fatalf("落盘关闭时不该有文件: %s", e.Name())
		}
	}
}

// TestBodySpoolRemovedWithFlow 验证「会话没了，文件也没了」——
// 删除、清空两条路径都必须清干净，否则 bodies 目录只会越攒越大。
func TestBodySpoolRemovedWithFlow(t *testing.T) {
	upstream := httptest.NewServer(chunkedFlushHandler([]byte(strings.Repeat("d", 4096)), 2048, "text/plain", true))
	defer upstream.Close()

	s := newTestServer(1024)
	dir := t.TempDir()
	s.SetBodySpool(dir, true, 0, 0)
	stubUpstream(s, upstream)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	run := func() *Flow {
		req := httptest.NewRequest(http.MethodGet, "http://example.com/d", nil)
		s.handlePlainHTTP(httptest.NewRecorder(), req)
		return waitFlow(t, ch)
	}

	f1 := run()
	p1, ok := s.BodyFilePath(f1.ID)
	if !ok {
		t.Fatal("第一条会话应有落盘文件")
	}
	if n := s.DeleteByIDs([]string{f1.ID}); n != 1 {
		t.Fatalf("删除会话数 = %d，应为 1", n)
	}
	if _, err := os.Stat(p1); !os.IsNotExist(err) {
		t.Fatalf("删除会话后文件应被删掉: %v", err)
	}

	f2 := run()
	p2, ok := s.BodyFilePath(f2.ID)
	if !ok {
		t.Fatal("第二条会话应有落盘文件")
	}
	s.Clear()
	if _, err := os.Stat(p2); !os.IsNotExist(err) {
		t.Fatalf("清空会话后文件应被删掉: %v", err)
	}
}

// TestBodySpoolTotalBudgetEvictsOldest 验证目录总量上限：超预算时淘汰最旧的，
// 并把对应会话标成「文件已清理」，而不是留下一个指向不存在文件的 Filename。
func TestBodySpoolTotalBudgetEvictsOldest(t *testing.T) {
	upstream := httptest.NewServer(chunkedFlushHandler([]byte(strings.Repeat("e", 1000)), 1000, "text/plain", true))
	defer upstream.Close()

	s := newTestServer(100)                        // 内存副本 100 字节 ⇒ 每条都会落盘
	s.SetBodySpool(t.TempDir(), true, 1<<20, 1500) // 目录上限 1500 字节 ⇒ 第 2 条就会挤掉第 1 条
	stubUpstream(s, upstream)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	run := func() *Flow {
		req := httptest.NewRequest(http.MethodGet, "http://example.com/e", nil)
		s.handlePlainHTTP(httptest.NewRecorder(), req)
		return waitFlow(t, ch)
	}

	f1 := run()
	f2 := run()
	if _, ok := s.BodyFilePath(f1.ID); ok {
		t.Fatal("超预算时应淘汰最旧的文件")
	}
	if _, ok := s.BodyFilePath(f2.ID); !ok {
		t.Fatal("刚写入的文件不应被自己挤掉")
	}
	got := s.FlowByID(f1.ID)
	if got == nil {
		t.Fatal("会话本身不该被删（只有文件被清理）")
	}
	if got.RespBodyFile != "" || got.RespBodyOmitted != "spool_evicted" {
		t.Fatalf("被清理的会话要如实标注，实际 file=%q omitted=%q",
			got.RespBodyFile, got.RespBodyOmitted)
	}
}

// TestBodySpoolSweepsOrphansOnConfigure 验证启动清理的边界：
// 只删「一天以前的孤儿」，年轻文件可能是另一个正在运行的实例的，绝不能碰。
func TestBodySpoolSweepsOrphansOnConfigure(t *testing.T) {
	dir := t.TempDir()
	old := filepath.Join(dir, "f-999.1.abc.bin")
	if err := os.WriteFile(old, []byte("stale"), 0o644); err != nil {
		t.Fatalf("造陈旧孤儿文件失败: %v", err)
	}
	oldTime := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(old, oldTime, oldTime); err != nil {
		t.Fatalf("改 mtime 失败: %v", err)
	}
	fresh := filepath.Join(dir, "f-1000.2.def.bin")
	if err := os.WriteFile(fresh, []byte("live"), 0o644); err != nil {
		t.Fatalf("造新鲜文件失败: %v", err)
	}
	keep := filepath.Join(dir, "keep.txt")
	if err := os.WriteFile(keep, []byte("keep"), 0o644); err != nil {
		t.Fatalf("造非目标文件失败: %v", err)
	}

	s := newTestServer(1024)
	s.SetBodySpool(dir, true, 0, 0)
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("陈旧孤儿 .bin 应被清掉")
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Fatal("新鲜 .bin 可能属于另一个实例，不该被删")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatal("非 .bin 文件不该被误删")
	}
}

// TestBodySpoolPublishDropsDeadFileRef 验证「文件在写完到发布之间被淘汰」时，
// 发布出去的那条会话不能再挂着文件名（否则界面显示「已保存」，点下载 404）。
func TestBodySpoolPublishDropsDeadFileRef(t *testing.T) {
	s := newTestServer(1024)
	s.SetBodySpool(t.TempDir(), true, 0, 0)
	f := &Flow{ID: "f-dead", URL: "http://x/y", RespBodySize: 4096, RespBodyKept: 512,
		RespBodyFile: "gone.bin", RespBodyFileSize: 4096}
	s.publish(f)
	got := s.FlowByID("f-dead")
	if got == nil {
		t.Fatal("会话应已入库")
	}
	if got.RespBodyFile != "" || got.RespBodyOmitted != "spool_evicted" {
		t.Fatalf("失效的文件引用应被清掉并标注，实际 file=%q omitted=%q",
			got.RespBodyFile, got.RespBodyOmitted)
	}
}

// TestBodySpoolDisabledMidFlight 验证运行期关掉落盘：文件必须删掉、不登记，
// 且 Flow 上标成「落盘失败」而不是挂一个指向已删文件的名字（复核 G2）。
func TestBodySpoolDisabledMidFlight(t *testing.T) {
	dir := t.TempDir()
	sp := newBodySpool()
	sp.Configure(dir, true, 0, 0)

	f := &Flow{ID: "f-mid", RespBodySize: 4096, RespBodyKept: 512}
	s := &Server{spool: sp}
	run := &respSpoolRun{s: s, f: f, fromStart: true, prefix: func() []byte { return nil }}
	run.Write([]byte("hello"))     // 打开文件并写入
	sp.Configure(dir, false, 0, 0) // 写到一半时被关掉
	run.Close()

	if f.RespBodyFile != "" {
		t.Fatalf("关掉落盘后不该挂文件名，实际 %q", f.RespBodyFile)
	}
	if f.RespBodyOmitted != "spool_failed" {
		t.Fatalf("应如实标注落盘失败，实际 %q", f.RespBodyOmitted)
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if filepath.Ext(e.Name()) == ".bin" {
			t.Fatalf("关掉落盘后不该留孤儿文件: %s", e.Name())
		}
	}
}

// TestBodySpoolRangeReadable 验证落盘文件可按 Range 读取（前端「十六进制」分段拉取依赖它）。
func TestBodySpoolRangeReadable(t *testing.T) {
	body := []byte(strings.Repeat("r", 4096))
	upstream := httptest.NewServer(chunkedFlushHandler(body, 4096, "text/plain", true))
	defer upstream.Close()

	s := newTestServer(1024)
	s.SetBodySpool(t.TempDir(), true, 0, 0)
	stubUpstream(s, upstream)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	req := httptest.NewRequest(http.MethodGet, "http://example.com/r", nil)
	s.handlePlainHTTP(httptest.NewRecorder(), req)
	f := waitFlow(t, ch)

	p, ok := s.BodyFilePath(f.ID)
	if !ok {
		t.Fatal("应落盘")
	}
	fh, err := os.Open(p)
	if err != nil {
		t.Fatalf("打开失败: %v", err)
	}
	defer fh.Close()
	if _, err := fh.Seek(4000, io.SeekStart); err != nil {
		t.Fatalf("seek 失败: %v", err)
	}
	rest, _ := io.ReadAll(fh)
	if len(rest) != 96 || string(rest) != string(body[4000:]) {
		t.Fatalf("尾部读取不一致：%d 字节", len(rest))
	}
}

// TestBodySpoolClearedOnShutdown 验证进程退出时清空落盘目录：
// 这些文件只服务于内存里的会话列表，退出后没有任何引用，留着只会白占磁盘。
func TestBodySpoolClearedOnShutdown(t *testing.T) {
	dir := t.TempDir()
	s := newTestServer(1024)
	s.SetBodySpool(dir, true, 0, 0)

	w := s.spool.open("f-bye")
	if w == nil {
		t.Fatal("open 失败")
	}
	_, _ = w.Write([]byte("payload"))
	if _, _, _, ok := w.Close(); !ok {
		t.Fatal("写入应成功登记")
	}
	if _, ok := s.BodyFilePath("f-bye"); !ok {
		t.Fatal("登记后应能取到路径")
	}

	if err := s.Shutdown(); err != nil {
		t.Fatalf("Shutdown 失败: %v", err)
	}
	if _, ok := s.BodyFilePath("f-bye"); ok {
		t.Fatal("退出后不该再登记任何落盘文件")
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if filepath.Ext(e.Name()) == ".bin" {
			t.Fatalf("退出后不该留文件: %s", e.Name())
		}
	}
}

// TestBodySpoolLargeBinarySkipsDiskAndKeepsHead 验证大体积二进制/应用下载：
// 超过二进制跳过阈值时跳过全量落盘、不生成临时 .bin 文件、标注 large_binary，
// 且在内存中保留前 64KB 文件头供前端 Hex/魔数识别，客户端仍收到 100% 完整字节。
func TestBodySpoolLargeBinarySkipsDiskAndKeepsHead(t *testing.T) {
	body := make([]byte, 256*1024)
	copy(body, []byte{0x50, 0x4b, 0x03, 0x04}) // ZIP / IPA 魔数
	for i := 4; i < len(body); i++ {
		body[i] = byte((i*31 + 7) & 0xff)
	}
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="demo.ipa"`)
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		_, _ = w.Write(body)
	}))
	defer up.Close()

	dir := t.TempDir()
	s := newTestServer(32 * 1024)
	s.SetBodySpool(dir, true, 0, 0)
	s.SetBinarySpoolSkipBytes(128 * 1024)
	stubUpstream(s, up)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "http://cdn.example.com/pkg/demo.ipa?sign=abc", nil)
	s.handlePlainHTTP(rec, req)

	if !bytes.Equal(rec.Body.Bytes(), body) {
		t.Fatalf("客户端转发字节不一致: got=%d want=%d", rec.Body.Len(), len(body))
	}
	f := waitFlow(t, ch)
	full := s.FlowByID(f.ID)
	if full == nil {
		t.Fatalf("应能通过 FlowByID 取回完整会话 %q", f.ID)
	}
	if full.RespBodyOmitted != "large_binary" {
		t.Fatalf("大体积二进制应标注 large_binary，实际 %q", full.RespBodyOmitted)
	}
	if full.RespBodyFile != "" {
		t.Fatalf("大体积二进制不应生成落盘文件，实际 %q", full.RespBodyFile)
	}
	if full.RespBodyKept != binaryHeadPreviewBytes {
		t.Fatalf("应保留前 %d 字节文件头，实际 %d", binaryHeadPreviewBytes, full.RespBodyKept)
	}
	head, err := base64.StdEncoding.DecodeString(full.RespBodyBase64)
	if err != nil {
		t.Fatalf("文件头 base64 解码失败: %v", err)
	}
	if !bytes.Equal(head, body[:binaryHeadPreviewBytes]) {
		t.Fatalf("保留的文件头字节与原始响应前缀不一致")
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("跳过落盘不应在 spool 目录遗留文件，实际 %d 个", len(entries))
	}
}

// TestBodySpoolChunkedLargeBinaryAbortsSpoolAndKeepsHead 验证未知长度（chunked）的二进制下载：
// 中途跨过阈值后中止并删除临时落盘文件、转为 large_binary 并保留前 64KB 文件头。
func TestBodySpoolChunkedLargeBinaryAbortsSpoolAndKeepsHead(t *testing.T) {
	body := make([]byte, 200*1024)
	copy(body, []byte{0x50, 0x4b, 0x03, 0x04})
	for i := 4; i < len(body); i++ {
		body[i] = byte((i*17 + 3) & 0xff)
	}
	up := httptest.NewServer(chunkedFlushHandler(body, 16*1024, "application/vnd.android.package-archive", false))
	defer up.Close()

	dir := t.TempDir()
	s := newTestServer(32 * 1024)
	s.SetBodySpool(dir, true, 0, 0)
	s.SetBinarySpoolSkipBytes(128 * 1024)
	stubUpstream(s, up)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "http://cdn.example.com/release/app.apk", nil)
	s.handlePlainHTTP(rec, req)

	if !bytes.Equal(rec.Body.Bytes(), body) {
		t.Fatalf("chunked 转发字节不一致: got=%d want=%d", rec.Body.Len(), len(body))
	}
	f := waitFlow(t, ch)
	full := s.FlowByID(f.ID)
	if full == nil {
		t.Fatalf("应能通过 FlowByID 取回完整会话 %q", f.ID)
	}
	if full.RespBodyOmitted != "large_binary" {
		t.Fatalf("chunked 大二进制跨阈后应标 large_binary，实际 %q", full.RespBodyOmitted)
	}
	if full.RespBodyFile != "" || s.BodySpoolTotal() != 0 {
		t.Fatalf("中途放弃的临时文件应彻底清理: file=%q total=%d", full.RespBodyFile, s.BodySpoolTotal())
	}
	head, err := base64.StdEncoding.DecodeString(full.RespBodyBase64)
	if err != nil || !bytes.Equal(head, body[:binaryHeadPreviewBytes]) {
		t.Fatalf("chunked 跨阈后保留的 64KB 文件头不一致 (err=%v len=%d)", err, len(head))
	}
}

// TestBodySpoolLargeJSONStillSpoolsFull 验证二进制跳过阈值不影响大文本/JSON 正常落盘。
func TestBodySpoolLargeJSONStillSpoolsFull(t *testing.T) {
	body := []byte(`{"payload":"` + strings.Repeat("x", 200*1024) + `"}`)
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		_, _ = w.Write(body)
	}))
	defer up.Close()

	dir := t.TempDir()
	s := newTestServer(32 * 1024)
	s.SetBodySpool(dir, true, 0, 0)
	s.SetBinarySpoolSkipBytes(128 * 1024)
	stubUpstream(s, up)
	ch := s.Subscribe()
	defer s.Unsubscribe(ch)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "http://api.example.com/api/big.json", nil)
	s.handlePlainHTTP(rec, req)

	f := waitFlow(t, ch)
	if f.RespBodyFile == "" || f.RespBodyOmitted == "large_binary" {
		t.Fatalf("大 JSON 仍应完整落盘: file=%q omitted=%q", f.RespBodyFile, f.RespBodyOmitted)
	}
	if f.RespBodyFileSize != int64(len(body)) {
		t.Fatalf("大 JSON 落盘大小不符: got=%d want=%d", f.RespBodyFileSize, len(body))
	}
}

// TestBodySpoolCoalescesSmallChunks 验证高频小帧写入（模拟 HTTP/2 16KB DATA 帧）经合并入队后不溢出、零落盘失败。
func TestBodySpoolCoalescesSmallChunks(t *testing.T) {
	dir := t.TempDir()
	s := newTestServer(32 * 1024)
	s.SetBodySpool(dir, true, 0, 0)

	w := s.spool.open("f-h2-small")
	if w == nil {
		t.Fatal("open 失败")
	}
	const chunkCount = 512
	const chunkSize = 4096
	var expected bytes.Buffer
	chunk := make([]byte, chunkSize)
	for i := 0; i < chunkCount; i++ {
		for j := range chunk {
			chunk[j] = byte((i + j) & 0xff)
		}
		expected.Write(chunk)
		_, _ = w.Write(chunk)
	}
	name, sz, capped, ok := w.Close()
	if !ok || name == "" || capped || sz != int64(expected.Len()) {
		t.Fatalf("高频小帧落盘异常: ok=%v name=%q capped=%v sz=%d want=%d", ok, name, capped, sz, expected.Len())
	}
	p, exists := s.BodyFilePath("f-h2-small")
	if !exists {
		t.Fatal("落盘登记缺失")
	}
	diskBytes, err := os.ReadFile(p)
	if err != nil || !bytes.Equal(diskBytes, expected.Bytes()) {
		t.Fatalf("落盘文件内容不一致: err=%v len=%d want=%d", err, len(diskBytes), expected.Len())
	}
}
