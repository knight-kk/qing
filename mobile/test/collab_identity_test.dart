import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:qing_mobile/core/native_bridge.dart';
import 'package:qing_mobile/l10n/generated/app_localizations.dart';
import 'package:qing_mobile/pages/collab_page.dart';
import 'package:qing_mobile/state/capture_controller.dart';
import 'package:qing_mobile/state/locale_controller.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const ch = MethodChannel('com.qing.proxy/native');

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    LocaleController.updateEffectiveLocale(const Locale('zh'));
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ch, null);
  });

  test('DesktopProfile & DiscoveredDesktop parse desktopId cleanly', () {
    final p = DesktopProfile.fromMap({
      'id': 'desk-1',
      'proxyAddr': '192.168.1.10:9000',
      'controlAddr': '192.168.1.10:9001',
      'defaultName': 'PC-A',
      'customName': '公司电脑',
      'desktopId': 'dt-aaaa1111',
      'caSha256': 'AABB',
      'kind': 'qing',
    });
    expect(p.desktopId, 'dt-aaaa1111');
    expect(p.displayName, '公司电脑');
    expect(p.isQingDesktop, isTrue);

    final d = DiscoveredDesktop.fromJson({
      'desktopId': 'dt-aaaa1111',
      'name': 'PC-A',
      'host': '192.168.1.25',
      'proxyPort': 9000,
      'uiPort': 9001,
      'capturing': true,
    });
    expect(d.desktopId, 'dt-aaaa1111');
    expect(d.address, '192.168.1.25:9000');
  });

  test('CaptureController.hasCollabCandidate binds strictly to activeDesktopId', () {
    final ctrl = CaptureController();
    addTearDown(ctrl.dispose);

    ctrl.prefs = const CapturePrefs(
      mode: 'collaborative',
      activeDesktopId: 'desk-a',
      collabAddr: '192.168.1.10:9000',
      desktops: [
        DesktopProfile(
          id: 'desk-a',
          proxyAddr: '192.168.1.10:9000',
          desktopId: 'dt-aaa',
          customName: '机器A',
        ),
        DesktopProfile(
          id: 'desk-b',
          proxyAddr: '192.168.1.11:9000',
          desktopId: 'dt-bbb',
          customName: '机器B',
        ),
      ],
    );

    ctrl.status = CaptureStatus.fromMap({
      'capturing': true,
      'mode': 'collaborative',
      'collabState': 'ip_changed',
      'collabCandidateProfileId': 'desk-a',
      'collabCandidateDesktopId': 'dt-aaa',
      'collabCandidateOldAddr': '192.168.1.10:9000',
      'collabCandidateNewProxyAddr': '192.168.1.20:9000',
      'collabCandidateNewControlAddr': '192.168.1.20:9001',
    });
    expect(ctrl.hasCollabCandidate, isTrue);

    ctrl.prefs = const CapturePrefs(
      mode: 'collaborative',
      activeDesktopId: 'desk-b',
      collabAddr: '192.168.1.11:9000',
      desktops: [
        DesktopProfile(
          id: 'desk-a',
          proxyAddr: '192.168.1.10:9000',
          desktopId: 'dt-aaa',
          customName: '机器A',
        ),
        DesktopProfile(
          id: 'desk-b',
          proxyAddr: '192.168.1.11:9000',
          desktopId: 'dt-bbb',
          customName: '机器B',
        ),
      ],
    );
    expect(ctrl.hasCollabCandidate, isFalse);
  });

  testWidgets('CollabPage matches LAN discovery by desktopId and updates address in place', (tester) async {
    final calls = <MethodCall>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ch, (call) async {
      calls.add(call);
      switch (call.method) {
        case 'discoverDesktops':
          return jsonEncode({
            'ok': true,
            'desktops': [
              {
                'desktopId': 'dt-office-01',
                'name': 'WIN-DESKTOP',
                'host': '192.168.1.99',
                'proxyPort': 9000,
                'uiPort': 9001,
                'capturing': true,
              },
            ],
          });
        case 'pingDesktop':
          return jsonEncode({
            'ok': true,
            'info': {
              'qing': true,
              'desktopId': 'dt-office-01',
              'name': 'WIN-DESKTOP',
              'proxyAddr': '192.168.1.99:9000',
              'controlAddr': '192.168.1.99:9001',
              'uiPort': 9001,
              'capturing': true,
              'caSha256': 'SHAREDCERT',
            },
          });
        case 'upsertDesktop':
          final args = Map<String, dynamic>.from(call.arguments as Map);
          return {
            'ok': true,
            'desktop': {
              'id': args['id'] ?? 'desk-1',
              'proxyAddr': args['proxyAddr'],
              'controlAddr': args['controlAddr'],
              'defaultName': args['defaultName'],
              'customName': args['customName'] ?? '公司主力机',
              'desktopId': args['desktopId'],
              'kind': 'qing',
            },
            'prefs': {
              'mode': 'collaborative',
              'activeDesktopId': args['id'] ?? 'desk-1',
              'collabAddr': args['proxyAddr'],
              'collabApiAddr': args['controlAddr'],
              'desktops': [
                {
                  'id': args['id'] ?? 'desk-1',
                  'proxyAddr': args['proxyAddr'],
                  'controlAddr': args['controlAddr'],
                  'defaultName': args['defaultName'],
                  'customName': args['customName'] ?? '公司主力机',
                  'desktopId': args['desktopId'],
                  'kind': 'qing',
                },
              ],
            },
          };
        case 'installDesktopCert':
          return {'ok': true};
        case 'syncAppInfo':
          return jsonEncode({'ok': true, 'alreadySynced': true, 'count': 0});
        case 'getStatus':
          return {'capturing': false, 'mode': 'collaborative'};
        default:
          return {'ok': true};
      }
    });

    final ctrl = CaptureController();
    addTearDown(ctrl.dispose);
    ctrl.prefs = const CapturePrefs(
      mode: 'collaborative',
      activeDesktopId: 'desk-1',
      collabAddr: '192.168.1.10:9000',
      desktops: [
        DesktopProfile(
          id: 'desk-1',
          proxyAddr: '192.168.1.10:9000',
          controlAddr: '192.168.1.10:9001',
          defaultName: 'WIN-DESKTOP',
          customName: '公司主力机',
          desktopId: 'dt-office-01',
          caSha256: 'SHAREDCERT',
        ),
      ],
    );

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: CollabPage(ctrl: ctrl),
      ),
    );
    await tester.pumpAndSettle();

    await tester.drag(find.byType(ListView), const Offset(0, -320));
    await tester.pumpAndSettle();
    expect(find.text('地址已变更'), findsOneWidget);
    expect(find.text('更新并切换'), findsOneWidget);

    await tester.tap(find.text('更新并切换'));
    await tester.pumpAndSettle();

    final upsertCall = calls.firstWhere((c) => c.method == 'upsertDesktop');
    final upsertArgs = Map<String, dynamic>.from(upsertCall.arguments as Map);
    expect(upsertArgs['id'], 'desk-1');
    expect(upsertArgs['desktopId'], 'dt-office-01');
    expect(upsertArgs['proxyAddr'], '192.168.1.99:9000');
  });

  testWidgets('Unified form auto-detects external HTTP proxy when Qing ping misses', (tester) async {
    final calls = <MethodCall>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ch, (call) async {
      calls.add(call);
      switch (call.method) {
        case 'discoverDesktops':
          return jsonEncode({'ok': true, 'desktops': []});
        case 'pingDesktop':
          return jsonEncode({'ok': false, 'error': 'port 8888 is not qing proxy'});
        case 'probeExternalProxy':
          return jsonEncode({'ok': true, 'latencyMs': 14});
        case 'upsertDesktop':
          final args = Map<String, dynamic>.from(call.arguments as Map);
          return {
            'ok': true,
            'desktop': {
              'id': 'ext-8888',
              'proxyAddr': args['proxyAddr'],
              'controlAddr': '',
              'defaultName': args['defaultName'],
              'customName': args['customName'] ?? '',
              'kind': 'generic',
              'proxyType': args['proxyType'] ?? 'http',
            },
            'prefs': {
              'mode': 'collaborative',
              'activeDesktopId': 'ext-8888',
              'collabAddr': args['proxyAddr'],
              'collabApiAddr': '',
              'desktops': [
                {
                  'id': 'ext-8888',
                  'proxyAddr': args['proxyAddr'],
                  'controlAddr': '',
                  'defaultName': args['defaultName'],
                  'customName': args['customName'] ?? '',
                  'kind': 'generic',
                  'proxyType': args['proxyType'] ?? 'http',
                },
              ],
            },
          };
        case 'getStatus':
          return {'capturing': false, 'mode': 'collaborative'};
        default:
          return {'ok': true};
      }
    });

    final ctrl = CaptureController();
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: CollabPage(ctrl: ctrl),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).first, '192.168.1.88:8888');
    await tester.tap(find.text('连接并保存'));
    await tester.pumpAndSettle();

    expect(calls.any((c) => c.method == 'pingDesktop'), isTrue);
    expect(calls.any((c) => c.method == 'probeExternalProxy'), isTrue);
    final upsert = calls.firstWhere((c) => c.method == 'upsertDesktop');
    final uArgs = Map<String, dynamic>.from(upsert.arguments as Map);
    expect(uArgs['kind'], 'generic');
    expect(uArgs['proxyType'], 'http');
    expect(uArgs['proxyAddr'], '192.168.1.88:8888');
    expect(find.textContaining('外部代理握手正常'), findsOneWidget);
  });

  testWidgets('More options SOCKS5 with auth skips pingDesktop and allows save anyway', (tester) async {
    final calls = <MethodCall>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ch, (call) async {
      calls.add(call);
      switch (call.method) {
        case 'discoverDesktops':
          return jsonEncode({'ok': true, 'desktops': []});
        case 'probeExternalProxy':
          return jsonEncode({'ok': false, 'error': 'connection refused'});
        case 'upsertDesktop':
          final args = Map<String, dynamic>.from(call.arguments as Map);
          return {
            'ok': true,
            'desktop': {
              'id': 'ext-1',
              'proxyAddr': args['proxyAddr'],
              'controlAddr': '',
              'defaultName': args['defaultName'],
              'customName': args['customName'] ?? '',
              'kind': 'generic',
              'proxyType': args['proxyType'] ?? 'http',
              'username': args['username'] ?? '',
              'hasPassword': (args['password'] as String?)?.isNotEmpty == true,
            },
            'prefs': {
              'mode': 'collaborative',
              'activeDesktopId': 'ext-1',
              'collabAddr': args['proxyAddr'],
              'collabApiAddr': '',
              'desktops': [
                {
                  'id': 'ext-1',
                  'proxyAddr': args['proxyAddr'],
                  'controlAddr': '',
                  'defaultName': args['defaultName'],
                  'customName': args['customName'] ?? '',
                  'kind': 'generic',
                  'proxyType': args['proxyType'] ?? 'http',
                  'username': args['username'] ?? '',
                  'hasPassword': (args['password'] as String?)?.isNotEmpty == true,
                },
              ],
            },
          };
        case 'getStatus':
          return {'capturing': false, 'mode': 'collaborative'};
        default:
          return {'ok': true};
      }
    });

    final ctrl = CaptureController();
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: CollabPage(ctrl: ctrl),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('更多选项（协议 / 账号密码 / 备注）'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('SOCKS5'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).at(0), '192.168.1.10:1080');
    await tester.enterText(find.byType(TextField).at(1), 'alice');
    await tester.enterText(find.byType(TextField).at(2), 'secret123');
    await tester.enterText(find.byType(TextField).at(3), '测试 SOCKS5');
    await tester.tap(find.text('连接并保存'));
    await tester.pumpAndSettle();

    // SOCKS5/带认证直接跳过 pingDesktop，探测失败后弹出「暂未连通目标」
    expect(calls.any((c) => c.method == 'pingDesktop'), isFalse);
    expect(calls.any((c) => c.method == 'probeExternalProxy'), isTrue);
    expect(find.text('暂未连通目标'), findsOneWidget);

    await tester.tap(find.text('仍要保存'));
    await tester.pumpAndSettle();

    final upsert = calls.firstWhere((c) => c.method == 'upsertDesktop');
    final uArgs = Map<String, dynamic>.from(upsert.arguments as Map);
    expect(uArgs['kind'], 'generic');
    expect(uArgs['proxyType'], 'socks5');
    expect(uArgs['proxyAddr'], '192.168.1.10:1080');
    expect(uArgs['username'], 'alice');
    expect(uArgs['password'], 'secret123');
    expect(uArgs['customName'], '测试 SOCKS5');
    expect(find.text('已认证'), findsOneWidget);
  });

  test('Preflight adapts dynamically between Qing desktop and external proxy on same host:port', () async {
    var modeOnPort = 'external'; // 先跑外部代理，再切回 Qing 桌面端
    final calls = <MethodCall>[];

    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ch, (call) async {
      calls.add(call);
      switch (call.method) {
        case 'pingDesktop':
          if (modeOnPort == 'qing') {
            return jsonEncode({
              'ok': true,
              'info': {
                'qing': true,
                'desktopId': 'dt-new-id-9999',
                'name': 'company-pc',
                'proxyAddr': '10.10.0.88:8888',
                'controlAddr': '10.10.0.88:9001',
                'uiPort': 9001,
                'capturing': true,
                'caSha256': '12DA269A',
                'caHashFile': '72981d00.0',
              },
            });
          }
          return jsonEncode({'ok': false, 'error': 'not qing'});
        case 'probeExternalProxy':
          return jsonEncode({'ok': true, 'latencyMs': 9});
        case 'upsertDesktop':
          final args = Map<String, dynamic>.from(call.arguments as Map);
          final kind = args['kind'] ?? 'qing';
          return {
            'ok': true,
            'desktop': {
              'id': args['id'],
              'proxyAddr': args['proxyAddr'],
              'controlAddr': args['controlAddr'] ?? '',
              'defaultName': args['defaultName'],
              'customName': '公司电脑',
              'desktopId': args['desktopId'] ?? '',
              'caSha256': args['caSha256'] ?? '',
              'caHashFile': args['caHashFile'] ?? '',
              'kind': kind,
              'proxyType': args['proxyType'] ?? 'http',
            },
            'prefs': {
              'mode': 'collaborative',
              'activeDesktopId': args['id'],
              'collabAddr': args['proxyAddr'],
              'collabApiAddr': kind == 'qing' ? (args['controlAddr'] ?? '') : '',
              'desktops': [
                {
                  'id': args['id'],
                  'proxyAddr': args['proxyAddr'],
                  'controlAddr': args['controlAddr'] ?? '',
                  'defaultName': args['defaultName'],
                  'customName': '公司电脑',
                  'desktopId': args['desktopId'] ?? '',
                  'caSha256': args['caSha256'] ?? '',
                  'caHashFile': args['caHashFile'] ?? '',
                  'kind': kind,
                  'proxyType': args['proxyType'] ?? 'http',
                },
              ],
            },
          };
        case 'getStatus':
          return {'capturing': false, 'mode': 'collaborative'};
        default:
          return {'ok': true};
      }
    });

    final ctrl = CaptureController();
    addTearDown(ctrl.dispose);
    ctrl.prefs = const CapturePrefs(
      mode: 'collaborative',
      activeDesktopId: 'desk-1',
      collabAddr: '10.10.0.88:8888',
      collabApiAddr: '10.10.0.88:9001',
      desktops: [
        DesktopProfile(
          id: 'desk-1',
          proxyAddr: '10.10.0.88:8888',
          controlAddr: '10.10.0.88:9001',
          defaultName: 'company-pc',
          customName: '公司电脑',
          desktopId: 'dt-old-1111',
          kind: 'qing',
        ),
      ],
    );

    // 1. 同端口从 Qing 换成外部抓包软件：自动切为 generic 且绿灯就绪，保留备注名
    await ctrl.runCollabPreflight(force: true);
    expect(ctrl.collabPreflightState, CollabPreflightState.ready);
    expect(ctrl.collabPreflightLatencyMs, 9);
    expect(ctrl.prefs.activeDesktop?.isQingDesktop, isFalse);
    expect(ctrl.prefs.activeDesktop?.customName, '公司电脑');

    // 2. 同端口重新切回 Qing 桌面端：自动升回 qing 并更新 desktopId，保留备注名
    modeOnPort = 'qing';
    await ctrl.runCollabPreflight(force: true);
    expect(ctrl.collabPreflightState, CollabPreflightState.ready);
    expect(ctrl.prefs.activeDesktop?.isQingDesktop, isTrue);
    expect(ctrl.prefs.activeDesktop?.desktopId, 'dt-new-id-9999');
    expect(ctrl.prefs.activeDesktop?.customName, '公司电脑');
  });
}
