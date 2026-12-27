import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:qing_mobile/core/native_bridge.dart';
import 'package:qing_mobile/l10n/generated/app_localizations.dart';
import 'package:qing_mobile/pages/capture_list_page.dart';
import 'package:qing_mobile/state/capture_controller.dart';
import 'package:qing_mobile/state/locale_controller.dart';
import 'package:qing_mobile/widgets/collab_target_sheet.dart';
import 'package:qing_mobile/widgets/target_presence_widgets.dart';

Widget _wrapApp(Widget home, {Brightness brightness = Brightness.light}) {
  return MaterialApp(
    locale: const Locale('zh'),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    theme: ThemeData(brightness: brightness, useMaterial3: true),
    home: home,
  );
}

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

  test('TargetPresencePalette returns Tailwind/Radix light and dark tokens', () {
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.onlineCapturing,
        Brightness.light,
      ),
      const Color(0xFF16A34A),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.onlineCapturing,
        Brightness.dark,
      ),
      const Color(0xFF4ADE80),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.onlineStandby,
        Brightness.light,
      ),
      const Color(0xFFD97706),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.onlineStandby,
        Brightness.dark,
      ),
      const Color(0xFFFBBF24),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.checking,
        Brightness.light,
      ),
      const Color(0xFF0284C7),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.checking,
        Brightness.dark,
      ),
      const Color(0xFF38BDF8),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.offline,
        Brightness.light,
      ),
      const Color(0xFF64748B),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.offline,
        Brightness.dark,
      ),
      const Color(0xFF94A3B8),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.fault,
        Brightness.light,
      ),
      const Color(0xFFDC2626),
    );
    expect(
      TargetPresencePalette.colorOf(
        TargetPresenceState.fault,
        Brightness.dark,
      ),
      const Color(0xFFF87171),
    );
  });

  test('topCapsulePresenceState maps idle offline to gray and runtime error to fault', () {
    final ctrl = CaptureController();
    addTearDown(ctrl.dispose);

    // 未配置目标 -> offline
    ctrl.prefs = const CapturePrefs(mode: 'collaborative');
    ctrl.status = const CaptureStatus(capturing: false, mode: 'collaborative');
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.offline);

    // 已配置但未抓包：覆盖 checking / ready / desktopStopped / unreachable
    ctrl.prefs = const CapturePrefs(
      mode: 'collaborative',
      activeDesktopId: 'd1',
      collabAddr: '192.168.1.10:9000',
    );
    ctrl.collabPreflightState = CollabPreflightState.checking;
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.checking);

    ctrl.collabPreflightState = CollabPreflightState.ready;
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.onlineCapturing);

    ctrl.collabPreflightState = CollabPreflightState.desktopStopped;
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.onlineStandby);

    // 未抓包离线保持常态 offline，不亮故障红
    ctrl.collabPreflightState = CollabPreflightState.unreachable;
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.offline);

    // 抓包中：正常 -> onlineCapturing；重连 -> checking；暂停/换IP -> onlineStandby；断连 -> fault
    ctrl.status = const CaptureStatus(
      capturing: true,
      mode: 'collaborative',
      collabState: 'connected',
    );
    ctrl.collabAlertKind = '';
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.onlineCapturing);

    ctrl.collabAlertKind = 'reconnecting';
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.checking);

    ctrl.collabAlertKind = 'desktop_stopped';
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.onlineStandby);

    ctrl.collabAlertKind = 'ip_changed';
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.onlineStandby);

    ctrl.collabAlertKind = 'unreachable';
    expect(ctrl.topCapsulePresenceState, TargetPresenceState.fault);
  });

  test('probeSavedTargets enforces 15s TTL cache and selectDesktop reuses fresh snapshot', () async {
    var pingCalls = 0;
    var extCalls = 0;
    var now = DateTime(2026, 12, 26, 12, 0, 0);

    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ch, (call) async {
      switch (call.method) {
        case 'pingDesktop':
          pingCalls++;
          final addr = (call.arguments as Map)['addr'] as String;
          if (addr.contains('192.168.1.10')) {
            return jsonEncode({
              'ok': true,
              'info': {
                'qing': true,
                'desktopId': 'dt-online',
                'name': 'Home-PC',
                'proxyAddr': '192.168.1.10:9000',
                'controlAddr': '192.168.1.10:9001',
                'uiPort': 9001,
                'capturing': true,
              },
            });
          }
          if (addr.contains('192.168.1.11')) {
            return jsonEncode({
              'ok': true,
              'info': {
                'qing': true,
                'desktopId': 'dt-standby',
                'name': 'Office-PC',
                'proxyAddr': '192.168.1.11:9000',
                'controlAddr': '192.168.1.11:9001',
                'uiPort': 9001,
                'capturing': false,
              },
            });
          }
          return jsonEncode({'ok': false, 'error': 'connection refused'});
        case 'probeExternalProxy':
          extCalls++;
          final addr = (call.arguments as Map)['proxyAddr'] as String;
          if (addr == '192.168.1.20:7890') {
            return jsonEncode({'ok': true, 'latencyMs': 12});
          }
          return jsonEncode({'ok': false, 'error': 'timeout'});
        case 'selectDesktop':
          final id = (call.arguments as Map)['id'] as String;
          return {
            'ok': true,
            'prefs': {
              'mode': 'collaborative',
              'activeDesktopId': id,
              'collabAddr': id == 'd2'
                  ? '192.168.1.11:9000'
                  : '192.168.1.12:9000',
              'collabApiAddr': id == 'd2'
                  ? '192.168.1.11:9001'
                  : '192.168.1.12:9001',
              'desktops': [
                {
                  'id': 'd1',
                  'proxyAddr': '192.168.1.10:9000',
                  'controlAddr': '192.168.1.10:9001',
                  'defaultName': 'Home-PC',
                  'desktopId': 'dt-online',
                  'kind': 'qing',
                },
                {
                  'id': 'd2',
                  'proxyAddr': '192.168.1.11:9000',
                  'controlAddr': '192.168.1.11:9001',
                  'defaultName': 'Office-PC',
                  'desktopId': 'dt-standby',
                  'kind': 'qing',
                },
                {
                  'id': 'd3',
                  'proxyAddr': '192.168.1.12:9000',
                  'controlAddr': '192.168.1.12:9001',
                  'defaultName': 'Offline-PC',
                  'desktopId': 'dt-off',
                  'kind': 'qing',
                },
                {
                  'id': 'e1',
                  'proxyAddr': '192.168.1.20:7890',
                  'defaultName': 'Clash',
                  'kind': 'generic',
                  'proxyType': 'socks5',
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
    ctrl.presenceClock = () => now;
    ctrl.prefs = const CapturePrefs(
      mode: 'standalone',
      desktops: [
        DesktopProfile(
          id: 'd1',
          proxyAddr: '192.168.1.10:9000',
          controlAddr: '192.168.1.10:9001',
          defaultName: 'Home-PC',
          desktopId: 'dt-online',
          kind: 'qing',
        ),
        DesktopProfile(
          id: 'd2',
          proxyAddr: '192.168.1.11:9000',
          controlAddr: '192.168.1.11:9001',
          defaultName: 'Office-PC',
          desktopId: 'dt-standby',
          kind: 'qing',
        ),
        DesktopProfile(
          id: 'd3',
          proxyAddr: '192.168.1.12:9000',
          controlAddr: '192.168.1.12:9001',
          defaultName: 'Offline-PC',
          desktopId: 'dt-off',
          kind: 'qing',
        ),
        DesktopProfile(
          id: 'e1',
          proxyAddr: '192.168.1.20:7890',
          defaultName: 'Clash',
          kind: 'generic',
          proxyType: 'socks5',
        ),
      ],
    );

    await ctrl.probeSavedTargets();
    expect(pingCalls, 3);
    expect(extCalls, 2); // d3 fallback probeExternalProxy + e1 socks5 probe

    final d1 = ctrl.savedTargets.firstWhere((e) => e.id == 'd1');
    final d2 = ctrl.savedTargets.firstWhere((e) => e.id == 'd2');
    final d3 = ctrl.savedTargets.firstWhere((e) => e.id == 'd3');
    final e1 = ctrl.savedTargets.firstWhere((e) => e.id == 'e1');

    expect(ctrl.presenceForTarget(d1).state, TargetPresenceState.onlineCapturing);
    expect(ctrl.presenceForTarget(d2).state, TargetPresenceState.onlineStandby);
    expect(ctrl.presenceForTarget(d3).state, TargetPresenceState.offline);
    expect(ctrl.presenceForTarget(e1).state, TargetPresenceState.onlineCapturing);
    expect(ctrl.presenceForTarget(e1).latencyMs, 12);

    // 10s 内重复调用：命中短缓存，零新探测
    now = now.add(const Duration(seconds: 10));
    await ctrl.probeSavedTargets();
    expect(pingCalls, 3);
    expect(extCalls, 2);

    // 切换到刚刚探测过的「待机」目标：直接复用缓存，不闪 checking 且不重复探测
    final err = await ctrl.selectDesktop('d2', switchMode: true);
    expect(err, isNull);
    expect(ctrl.collabPreflightState, CollabPreflightState.desktopStopped);
    expect(pingCalls, 3);

    // 超过 15s 后再次调用：缓存过期，重新并发探测
    now = now.add(const Duration(seconds: 6));
    await ctrl.probeSavedTargets();
    expect(pingCalls, 6);
    expect(extCalls, 4);

    // force: true 即使刚测过也强制重测
    await ctrl.probeSavedTargets(force: true);
    expect(pingCalls, 9);
    expect(extCalls, 6);
  });

  testWidgets('Mode switcher sheet & target picker show status pills, refresh, and allow offline tap', (tester) async {
    var d3Online = false;
    var selectCount = 0;

    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ch, (call) async {
      switch (call.method) {
        case 'pingDesktop':
          final addr = (call.arguments as Map)['addr'] as String;
          if (addr.contains('192.168.1.10')) {
            return jsonEncode({
              'ok': true,
              'info': {
                'qing': true,
                'desktopId': 'dt-1',
                'name': '家里电脑',
                'proxyAddr': '192.168.1.10:9000',
                'controlAddr': '192.168.1.10:9001',
                'uiPort': 9001,
                'capturing': true,
              },
            });
          }
          if (addr.contains('192.168.1.11')) {
            return jsonEncode({
              'ok': true,
              'info': {
                'qing': true,
                'desktopId': 'dt-2',
                'name': '公司电脑',
                'proxyAddr': '192.168.1.11:9000',
                'controlAddr': '192.168.1.11:9001',
                'uiPort': 9001,
                'capturing': false,
              },
            });
          }
          if (addr.contains('192.168.1.12') && d3Online) {
            return jsonEncode({
              'ok': true,
              'info': {
                'qing': true,
                'desktopId': 'dt-3',
                'name': '备用机',
                'proxyAddr': '192.168.1.12:9000',
                'controlAddr': '192.168.1.12:9001',
                'uiPort': 9001,
                'capturing': true,
              },
            });
          }
          return jsonEncode({'ok': false, 'error': 'offline'});
        case 'probeExternalProxy':
          final addr = (call.arguments as Map)['proxyAddr'] as String;
          if (addr == '192.168.1.20:7890') {
            return jsonEncode({'ok': true, 'latencyMs': 15});
          }
          return jsonEncode({'ok': false, 'error': 'offline'});
        case 'selectDesktop':
          selectCount++;
          final id = (call.arguments as Map)['id'] as String;
          return {
            'ok': true,
            'prefs': {
              'mode': 'collaborative',
              'activeDesktopId': id,
              'collabAddr': '192.168.1.12:9000',
              'collabApiAddr': '192.168.1.12:9001',
              'desktops': [
                {
                  'id': 'd1',
                  'proxyAddr': '192.168.1.10:9000',
                  'controlAddr': '192.168.1.10:9001',
                  'defaultName': '家里电脑',
                  'desktopId': 'dt-1',
                  'kind': 'qing',
                },
                {
                  'id': 'd2',
                  'proxyAddr': '192.168.1.11:9000',
                  'controlAddr': '192.168.1.11:9001',
                  'defaultName': '公司电脑',
                  'desktopId': 'dt-2',
                  'kind': 'qing',
                },
                {
                  'id': 'd3',
                  'proxyAddr': '192.168.1.12:9000',
                  'controlAddr': '192.168.1.12:9001',
                  'defaultName': '备用机',
                  'desktopId': 'dt-3',
                  'kind': 'qing',
                },
                {
                  'id': 'e1',
                  'proxyAddr': '192.168.1.20:7890',
                  'defaultName': 'Clash代理',
                  'kind': 'generic',
                  'proxyType': 'socks5',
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
      activeDesktopId: 'd1',
      collabAddr: '192.168.1.10:9000',
      collabApiAddr: '192.168.1.10:9001',
      desktops: [
        DesktopProfile(
          id: 'd1',
          proxyAddr: '192.168.1.10:9000',
          controlAddr: '192.168.1.10:9001',
          defaultName: '家里电脑',
          desktopId: 'dt-1',
          kind: 'qing',
        ),
        DesktopProfile(
          id: 'd2',
          proxyAddr: '192.168.1.11:9000',
          controlAddr: '192.168.1.11:9001',
          defaultName: '公司电脑',
          desktopId: 'dt-2',
          kind: 'qing',
        ),
        DesktopProfile(
          id: 'd3',
          proxyAddr: '192.168.1.12:9000',
          controlAddr: '192.168.1.12:9001',
          defaultName: '备用机',
          desktopId: 'dt-3',
          kind: 'qing',
        ),
        DesktopProfile(
          id: 'e1',
          proxyAddr: '192.168.1.20:7890',
          defaultName: 'Clash代理',
          kind: 'generic',
          proxyType: 'socks5',
        ),
      ],
    );

    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      _wrapApp(
        CaptureListPage(
          ctrl: ctrl,
          onOpenCollabTab: () {},
          onOpenCertTab: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 左上角胶囊展示协同模式状态指示器
    expect(
      find.byKey(const ValueKey('mode_capsule_presence_indicator')),
      findsOneWidget,
    );

    // 点击左上角模式胶囊打开模式切换面板
    await tester.tap(find.byKey(const ValueKey('mode_capsule_button')));
    await tester.pumpAndSettle();

    expect(find.text('在线'), findsOneWidget);
    expect(find.text('待机'), findsOneWidget);
    expect(find.text('离线'), findsOneWidget);
    expect(find.text('在线 · 15ms'), findsOneWidget);

    // 离线目标允许直接点击切换
    await tester.tap(find.text('备用机'));
    await tester.pumpAndSettle();
    expect(selectCount, 1);
    expect(ctrl.prefs.activeDesktopId, 'd3');
    expect(ctrl.collabPreflightState, CollabPreflightState.unreachable);

    // 打开「切换目标」弹窗，先看到离线，再点刷新按钮使 d3 变为在线
    d3Online = true;
    final ctx = tester.element(find.byType(CaptureListPage));
    showCollabTargetPickerSheet(ctx, ctrl);
    await tester.pumpAndSettle();
    expect(find.text('离线'), findsOneWidget);

    await tester.tap(find.byTooltip('刷新在线状态'));
    await tester.pumpAndSettle();
    expect(find.text('离线'), findsNothing);
    expect(find.text('在线'), findsNWidgets(2));
  });
}
