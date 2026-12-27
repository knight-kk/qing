import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qing_mobile/core/kernel_api.dart';
import 'package:qing_mobile/l10n/generated/app_localizations.dart';
import 'package:qing_mobile/pages/flow_detail_page.dart';
import 'package:qing_mobile/state/capture_controller.dart';

class _FakeProgressiveApi extends KernelApi {
  _FakeProgressiveApi({
    required this.detailCompleter,
    this.decodedResp = '',
  }) : super(baseUrl: 'http://127.0.0.1:9001');

  final Completer<FlowItem?> detailCompleter;
  final String decodedResp;
  final List<(String id, bool lite)> detailCalls = [];
  final List<(String id, String side, int? maxBytes)> bodyCalls = [];

  @override
  Future<FlowItem?> fetchFlowDetail(String id, {bool lite = true}) {
    detailCalls.add((id, lite));
    return detailCompleter.future;
  }

  @override
  Future<String?> fetchFlowBodyDecoded(
    String id, {
    String side = 'resp',
    String batchId = '',
    int? maxBytes,
  }) async {
    bodyCalls.add((id, side, maxBytes));
    return decodedResp;
  }
}

class _FakeProgressiveController extends CaptureController {
  _FakeProgressiveController(this._api);

  final KernelApi _api;

  @override
  KernelApi get api => _api;

  @override
  Future<bool> setFlowsRead(List<String> ids, bool read) async => true;
}

Widget _wrapPage(Widget child) {
  return MaterialApp(
    locale: const Locale('zh'),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: child,
  );
}

void main() {
  testWidgets('详情页立即渲染总览而不整页转圈，并默认请求 ?lite=1', (tester) async {
    final completer = Completer<FlowItem?>();
    final api = _FakeProgressiveApi(detailCompleter: completer);
    final ctrl = _FakeProgressiveController(api);
    const summary = FlowItem(
      id: 'f-instant-1',
      method: 'GET',
      scheme: 'https',
      host: 'api.example.com',
      path: '/v1/ping',
      url: 'https://api.example.com/v1/ping',
      statusCode: 200,
      respSize: 128,
      durationMs: 24,
    );

    await tester.pumpWidget(
      _wrapPage(FlowDetailPage(flowSummary: summary, ctrl: ctrl)),
    );
    await tester.pump();

    // 详情网络未返回前，总览内容与 URL 必须已可见，不能被整页加载遮挡
    expect(find.byType(TabBarView), findsOneWidget);
    expect(find.text('https://api.example.com/v1/ping'), findsAtLeastNWidgets(1));
    expect(api.detailCalls, [('f-instant-1', true)]);

    // 返回含 64KB 内联正文和响应头的轻详情后，无需二次拉正文
    completer.complete(
      const FlowItem(
        id: 'f-instant-1',
        method: 'GET',
        scheme: 'https',
        host: 'api.example.com',
        path: '/v1/ping',
        url: 'https://api.example.com/v1/ping',
        statusCode: 200,
        respSize: 12,
        respBodySize: 12,
        respContentType: 'application/json',
        respHeaders: [
          ['Content-Type', 'application/json'],
        ],
        respBody: '{"ok":true}',
        respBodyLite: false,
      ),
    );
    await tester.pumpAndSettle();

    expect(api.bodyCalls, isEmpty);
  });

  testWidgets('超过 2MB 的 lite 响应体自动走 64KB 预览并保留加载完整正文入口', (tester) async {
    final completer = Completer<FlowItem?>();
    final api = _FakeProgressiveApi(
      detailCompleter: completer,
      decodedResp: '{"preview":true}',
    );
    final ctrl = _FakeProgressiveController(api);
    const summary = FlowItem(
      id: 'f-big-1',
      method: 'GET',
      scheme: 'https',
      host: 'cdn.example.com',
      path: '/big.json',
      url: 'https://cdn.example.com/big.json',
      statusCode: 200,
      respSize: 3 * 1024 * 1024,
    );

    await tester.pumpWidget(
      _wrapPage(FlowDetailPage(flowSummary: summary, ctrl: ctrl)),
    );
    completer.complete(
      const FlowItem(
        id: 'f-big-1',
        method: 'GET',
        scheme: 'https',
        host: 'cdn.example.com',
        path: '/big.json',
        url: 'https://cdn.example.com/big.json',
        statusCode: 200,
        respSize: 3 * 1024 * 1024,
        respBodySize: 3 * 1024 * 1024,
        respContentType: 'application/json',
        respHeaders: [
          ['Content-Type', 'application/json'],
        ],
        respBodyLite: true,
      ),
    );
    await tester.pumpAndSettle();

    expect(api.bodyCalls, [('f-big-1', 'resp', 64 * 1024)]);
  });
}
