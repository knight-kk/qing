package proxy

import (
	"errors"
	"io"
	"strings"
	"testing"
	"unicode"

	"qing/core/internal/i18n"
)

func containsHan(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

// TestFlowMessages_MultiLocale 验证会话展示层运行时错误、状态、备注、网关动作、
// 自动绕行原因与 gRPC 帧告警在 5 语种切换下均按活动语种输出，且英文/韩文不泄漏汉字。
func TestFlowMessages_MultiLocale(t *testing.T) {
	prev := i18n.ActiveLocale()
	t.Cleanup(func() { i18n.SetActiveLocale(prev) })

	locales := []string{"zh-CN", "zh-TW", "en", "ja", "ko"}
	for _, loc := range locales {
		t.Run(loc, func(t *testing.T) {
			i18n.SetActiveLocale(loc)
			s := New(":0", nil)
			noHan := loc == "en" || loc == "ko"

			check := func(name, got, want string) {
				t.Helper()
				if got != want {
					t.Errorf("[%s] %s = %q, want %q", loc, name, got, want)
				}
				if noHan && containsHan(got) {
					t.Errorf("[%s] %s leaked Han characters: %q", loc, name, got)
				}
			}

			// 1. TLS 建连成功但未发送 HTTP/2 请求
			noReqErr := s.recordNoRequestAutoBypass("", "127.0.0.1", "cn.bing.com", io.EOF, true, false, false)
			check("noReqClosed", noReqErr, i18n.T(loc, i18n.KeyCoreTunnelErrNoReqClosed, "proto", "HTTP/2"))

			// 2. 隧道状态与绕行状态
			s.publishNoRequestTunnelOpt("127.0.0.1:12345", "cn.bing.com:443", "cn.bing.com", noReqErr, tunnelOpt{proxyProto: "http"})
			flows := s.Flows()
			if len(flows) == 0 {
				t.Fatalf("[%s] expected published tunnel flow", loc)
			}
			check("tunnelStatus", flows[0].StatusText, i18n.T(loc, i18n.KeyCoreTunnelStatusNoHttpReq))
			check("tunnelError", flows[0].Error, noReqErr)

			bf := s.openBypassFlowWithStatusOpt("127.0.0.1:12346", "example.com:443", "example.com", "", tunnelOpt{proxyProto: "http"})
			if bf == nil {
				t.Fatalf("[%s] expected bypass flow", loc)
			}
			check("bypassStatus", bf.StatusText, i18n.T(loc, i18n.KeyCoreTunnelStatusBypass))

			// 3. L4 网关拦截（屏蔽 vs 仅允许）
			gbBlock := s.publishGateBlock(gateBlock{
				Method: "GET", Host: "ads.example.com", URL: "http://ads.example.com/",
				Reason: i18n.T(loc, i18n.KeyCoreFlowGwL4BlockHit, "pattern", "ads.example.com"),
			})
			check("gwBlockAction", gbBlock.GatewayAction, i18n.T(loc, i18n.KeyCoreFlowGwActBlockL4))
			check("gwBlockError", gbBlock.Error, i18n.T(loc, i18n.KeyCoreFlowErrBlocked, "reason", i18n.T(loc, i18n.KeyCoreFlowGwL4BlockHit, "pattern", "ads.example.com")))

			gbAllow := s.publishGateBlock(gateBlock{
				Method: "GET", Host: "other.example.com", URL: "http://other.example.com/",
				Reason:    i18n.T(loc, i18n.KeyCoreFlowGwL4NotAllowed),
				AllowOnly: true,
			})
			check("gwAllowAction", gbAllow.GatewayAction, i18n.T(loc, i18n.KeyCoreFlowGwActAllowL4))

			// 4. 网络限制错误与备注
			tf := &Flow{}
			markThrottleDrop(tf, &ThrottleProfile{ID: "p1", Name: "offline-test", Mode: ThrottleOffline}, true)
			wantOffMode := i18n.T(loc, i18n.KeyCoreThrottleModeOffline)
			check("throttleErr", tf.Error, i18n.T(loc, i18n.KeyCoreThrottleErrHung, "mode", wantOffMode))
			if len(tf.Notes) != 1 {
				t.Fatalf("[%s] expected 1 throttle note, got %v", loc, tf.Notes)
			}
			check("throttleNote", tf.Notes[0], i18n.T(loc, i18n.KeyCoreThrottleNoteHung, "rule", "offline-test", "mode", wantOffMode))

			// 5. 正文改写跳过备注
			nf := &Flow{}
			nf.noteRespBodyRulesSkipped(-1, 512*1024)
			nf.noteRespBodyBuffered(true)
			nf.noteReqBodyRulesSkipped(1024*1024, 512*1024)
			if len(nf.Notes) != 3 {
				t.Fatalf("[%s] expected 3 notes, got %v", loc, nf.Notes)
			}
			check("noteRespStream", nf.Notes[0], i18n.T(loc, i18n.KeyCoreNoteRespBodyStream))
			check("noteRespSlow", nf.Notes[1], i18n.T(loc, i18n.KeyCoreNoteRespBodyChunkedSlow))
			check("noteReqOverLimit", nf.Notes[2], i18n.T(loc, i18n.KeyCoreNoteReqBodyOverLimit, "size", "1.0 MB", "limit", "512.0 KB"))

			// 6. 自动绕行原因
			check("abStrikes", summarizeAutoBypassReason(errors.New("eof"), false), i18n.T(loc, i18n.KeyCoreTunnelAbReasonStrikes))
			check("abCloseAfterHs", summarizeAutoBypassReason(io.EOF, true), i18n.T(loc, i18n.KeyCoreTunnelAbReasonCloseAfterHs))

			// 7. gRPC 截断帧告警与错误
			raw := []byte{0x00, 0x00, 0x00, 0x00, 0x10, 0x01, 0x02}
			grpcRes, err := DecodeGRPCFrames(raw, "application/grpc", "")
			if err != nil {
				t.Fatalf("[%s] DecodeGRPCFrames error: %v", loc, err)
			}
			check("grpcWarn", grpcRes.Warning, i18n.T(loc, i18n.KeyCoreGrpcWarnFrameShort, "idx", 1, "declared", 16, "remain", 2))
			if len(grpcRes.Frames) != 1 {
				t.Fatalf("[%s] expected 1 truncated frame, got %d", loc, len(grpcRes.Frames))
			}
			check("grpcFrameErr", grpcRes.Frames[0].Error, i18n.T(loc, i18n.KeyCoreGrpcErrFrameTruncated))
			if loc == "en" && !strings.Contains(noReqErr, "HTTP/2") {
				t.Errorf("[en] expected HTTP/2 in noReqErr: %q", noReqErr)
			}
		})
	}
}
