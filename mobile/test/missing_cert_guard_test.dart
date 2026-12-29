import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:qing_mobile/core/cert_start_guard.dart';
import 'package:qing_mobile/core/native_bridge.dart';
import 'package:qing_mobile/l10n/generated/app_localizations.dart';
import 'package:qing_mobile/pages/capture_list_page.dart';
import 'package:qing_mobile/pages/settings/capture_settings_page.dart';
import 'package:qing_mobile/state/capture_controller.dart';
import 'package:qing_mobile/theme/qing_theme.dart';
import 'package:qing_mobile/widgets/missing_cert_dialog.dart';

const _nativeChannel = MethodChannel('com.qing.proxy/native');

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('evaluateCertBeforeCapture', () {
    const standalonePrefs = CapturePrefs(mode: 'standalone');

    test('skips when warning switch is disabled', () {
      const status = CertStatus(
        caExists: true,
        sha256: 'AA:BB',
        userInstalled: false,
        systemInstalled: false,
      );
      final res = evaluateCertBeforeCapture(
        prefs: standalonePrefs,
        certStatus: status,
        warnEnabled: false,
      );
      expect(res.shouldPrompt, isFalse);
      expect(res.kind, CertStartPromptKind.none);
    });

    test('standalone: prompts when neither user nor system cert is installed',
        () {
      const status = CertStatus(
        caExists: true,
        sha256: 'AA:BB',
        userInstalled: false,
        systemInstalled: false,
        hasRoot: false,
        release: '14',
      );
      final res = evaluateCertBeforeCapture(
        prefs: standalonePrefs,
        certStatus: status,
        warnEnabled: true,
      );
      expect(res.shouldPrompt, isTrue);
      expect(res.kind, CertStartPromptKind.missingBoth);
      expect(res.isCollabDesktop, isFalse);
    });

    test('standalone: passes when either user or system cert is installed', () {
      const userOnly = CertStatus(
        caExists: true,
        sha256: 'AA:BB',
        userInstalled: true,
        systemInstalled: false,
      );
      const systemOnly = CertStatus(
        caExists: true,
        sha256: 'AA:BB',
        userInstalled: false,
        systemInstalled: true,
      );
      expect(
        evaluateCertBeforeCapture(
          prefs: standalonePrefs,
          certStatus: userOnly,
          warnEnabled: true,
        ).shouldPrompt,
        isFalse,
      );
      expect(
        evaluateCertBeforeCapture(
          prefs: standalonePrefs,
          certStatus: systemOnly,
          warnEnabled: true,
        ).shouldPrompt,
        isFalse,
      );
    });

    test('standalone: prompts expired even if cert was previously installed',
        () {
      const expired = CertStatus(
        caExists: true,
        sha256: 'AA:BB',
        caExpired: true,
        userInstalled: true,
        systemInstalled: true,
      );
      final res = evaluateCertBeforeCapture(
        prefs: standalonePrefs,
        certStatus: expired,
        warnEnabled: true,
      );
      expect(res.shouldPrompt, isTrue);
      expect(res.kind, CertStartPromptKind.expired);
    });

    test('standalone: detects pending_reboot and inactive_mount module states',
        () {
      const pending = CertStatus(
        caExists: true,
        sha256: 'AA:BB',
        hasRoot: true,
        moduleInstalled: true,
        moduleState: 'pending_reboot',
        currentCAInModule: true,
      );
      const inactive = CertStatus(
        caExists: true,
        sha256: 'AA:BB',
        hasRoot: true,
        moduleInstalled: true,
        moduleState: 'inactive_mount',
        currentCAInModule: true,
      );
      expect(
        evaluateCertBeforeCapture(
          prefs: standalonePrefs,
          certStatus: pending,
          warnEnabled: true,
        ).kind,
        CertStartPromptKind.pendingReboot,
      );
      expect(
        evaluateCertBeforeCapture(
          prefs: standalonePrefs,
          certStatus: inactive,
          warnEnabled: true,
        ).kind,
        CertStartPromptKind.inactiveMount,
      );
    });

    test('standalone: fails open when CA file does not exist yet', () {
      const empty = CertStatus(caExists: false, sha256: '');
      expect(
        evaluateCertBeforeCapture(
          prefs: standalonePrefs,
          certStatus: empty,
          warnEnabled: true,
        ).shouldPrompt,
        isFalse,
      );
    });

    test('collaborative: prompts for Qing desktop missing both certs', () {
      const desktop = DesktopProfile(
        id: 'desk-1',
        proxyAddr: '192.168.1.10:9000',
        controlAddr: '192.168.1.10:9001',
        defaultName: 'Work PC',
        caSha256: 'AABBCC',
        kind: 'qing',
      );
      const collabPrefs = CapturePrefs(
        mode: 'collaborative',
        collabAddr: '192.168.1.10:9000',
        activeDesktopId: 'desk-1',
        desktops: [desktop],
      );
      const status = CertStatus(
        caExists: true,
        sha256: 'LOCAL',
        systemInstalled: true,
        hasRoot: true,
        moduleInstalled: true,
        desktopCerts: [
          DesktopCertStatus(
            desktopId: 'desk-1',
            displayName: 'Work PC',
            controlAddr: '192.168.1.10:9001',
            caSha256: 'AABBCC',
            systemInstalled: false,
            userInstalled: false,
          ),
        ],
      );
      final res = evaluateCertBeforeCapture(
        prefs: collabPrefs,
        certStatus: status,
        warnEnabled: true,
      );
      expect(res.shouldPrompt, isTrue);
      expect(res.isCollabDesktop, isTrue);
      expect(res.targetDesktop?.displayName, 'Work PC');
      expect(res.kind, CertStartPromptKind.missingBoth);
    });

    test('collaborative: passes when Qing desktop user cert is installed', () {
      const desktop = DesktopProfile(
        id: 'desk-1',
        proxyAddr: '192.168.1.10:9000',
        controlAddr: '192.168.1.10:9001',
        defaultName: 'Work PC',
        caSha256: 'AABBCC',
        kind: 'qing',
      );
      const collabPrefs = CapturePrefs(
        mode: 'collaborative',
        collabAddr: '192.168.1.10:9000',
        activeDesktopId: 'desk-1',
        desktops: [desktop],
      );
      const status = CertStatus(
        desktopCerts: [
          DesktopCertStatus(
            desktopId: 'desk-1',
            displayName: 'Work PC',
            caSha256: 'AABBCC',
            systemInstalled: false,
            userInstalled: true,
          ),
        ],
      );
      expect(
        evaluateCertBeforeCapture(
          prefs: collabPrefs,
          certStatus: status,
          warnEnabled: true,
        ).shouldPrompt,
        isFalse,
      );
    });

    test('collaborative: skips generic external proxy and unknown fingerprint',
        () {
      const generic = DesktopProfile(
        id: 'ext-1',
        proxyAddr: '192.168.1.20:8888',
        kind: 'generic',
      );
      const genericPrefs = CapturePrefs(
        mode: 'collaborative',
        collabAddr: '192.168.1.20:8888',
        activeDesktopId: 'ext-1',
        desktops: [generic],
      );
      expect(
        evaluateCertBeforeCapture(
          prefs: genericPrefs,
          certStatus: const CertStatus(),
          warnEnabled: true,
        ).shouldPrompt,
        isFalse,
      );

      const unknownShaDesktop = DesktopProfile(
        id: 'desk-2',
        proxyAddr: '192.168.1.12:9000',
        kind: 'qing',
        caSha256: '',
      );
      const unknownPrefs = CapturePrefs(
        mode: 'collaborative',
        collabAddr: '192.168.1.12:9000',
        activeDesktopId: 'desk-2',
        desktops: [unknownShaDesktop],
      );
      const unknownStatus = CertStatus(
        desktopCerts: [
          DesktopCertStatus(
            desktopId: 'desk-2',
            displayName: 'Offline PC',
            caSha256: '',
          ),
        ],
      );
      expect(
        evaluateCertBeforeCapture(
          prefs: unknownPrefs,
          certStatus: unknownStatus,
          warnEnabled: true,
        ).shouldPrompt,
        isFalse,
      );
    });
  });

  group('showMissingCertGuideDialog widget behavior', () {
    Future<MissingCertDialogResult?> openDialogHarness(
      WidgetTester tester, {
      required CertStartEvaluation eval,
      CapturePrefs prefs = const CapturePrefs(mode: 'standalone'),
      MissingCertDialogBridge bridge = const MissingCertDialogBridge(),
      Brightness brightness = Brightness.light,
      Future<void> Function(WidgetTester tester)? interact,
    }) async {
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      MissingCertDialogResult? result;
      await tester.pumpWidget(
        MaterialApp(
          locale: const Locale('zh'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          theme: buildQingTheme(kDefaultAccentColor, brightness),
          home: Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: ElevatedButton(
                  onPressed: () async {
                    result = await showMissingCertGuideDialog(
                      context: context,
                      prefs: prefs,
                      initialEvaluation: eval,
                      bridge: bridge,
                      useProgressOverlay: false,
                    );
                  },
                  child: const Text('OPEN'),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('OPEN'));
      await tester.pumpAndSettle();
      if (interact != null) {
        await interact(tester);
      }
      return result;
    }

    testWidgets(
        'non-root: shows user cert + security settings, auto-starts after resume when installed',
        (tester) async {
      var userInstallCalled = false;
      var statusCallCount = 0;

      const initialEval = CertStartEvaluation(
        shouldPrompt: true,
        kind: CertStartPromptKind.missingBoth,
        hasRoot: false,
        release: '14',
      );

      final result = await openDialogHarness(
        tester,
        eval: initialEval,
        bridge: MissingCertDialogBridge(
          installUserCert: () async {
            userInstallCalled = true;
            return {
              'ok': true,
              'savedPath': 'Download/qing-mobile-ca.crt',
              'launchedInstaller': true,
            };
          },
          getCertStatus: () async {
            statusCallCount++;
            return const CertStatus(
              caExists: true,
              sha256: 'AA:BB',
              userInstalled: true,
              systemInstalled: false,
            );
          },
        ),
        interact: (tester) async {
          expect(find.text('未安装用户/系统证书'), findsOneWidget);
          expect(find.text('安装用户证书'), findsOneWidget);
          expect(find.text('打开系统安全设置'), findsOneWidget);
          expect(find.text('前往证书管理页（查看全部方案）'), findsOneWidget);

          await tester.tap(find.text('安装用户证书'));
          await tester.pumpAndSettle();
          expect(userInstallCalled, isTrue);
          expect(find.textContaining('Download/qing-mobile-ca.crt'),
              findsOneWidget);

          // 模拟用户从系统安装器返回 App：自动复检成功并关闭弹窗直接起抓
          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.resumed,
          );
          await tester.pumpAndSettle();
        },
      );

      expect(statusCallCount, 1);
      expect(result?.action, MissingCertDialogAction.installedAutoStart);
      expect(result?.dontRemindAgain, isFalse);
    });

    testWidgets(
        'non-root: stays open and shows hint if still missing after resume',
        (tester) async {
      var securityOpened = false;
      const initialEval = CertStartEvaluation(
        shouldPrompt: true,
        kind: CertStartPromptKind.missingBoth,
        hasRoot: false,
        release: '14',
      );

      final result = await openDialogHarness(
        tester,
        eval: initialEval,
        brightness: Brightness.dark,
        bridge: MissingCertDialogBridge(
          openSecuritySettings: () async {
            securityOpened = true;
            return true;
          },
          getCertStatus: () async => const CertStatus(
            caExists: true,
            sha256: 'AA:BB',
            userInstalled: false,
            systemInstalled: false,
          ),
        ),
        interact: (tester) async {
          await tester.tap(find.text('打开系统安全设置'));
          await tester.pumpAndSettle();
          expect(securityOpened, isTrue);

          tester.binding.handleAppLifecycleStateChanged(
            AppLifecycleState.resumed,
          );
          await tester.pumpAndSettle();
          expect(find.textContaining('仍未检测到已生效的证书'), findsOneWidget);

          // 勾选不再提醒后点取消，绝不提交 dontRemindAgain
          await tester.tap(find.byType(Checkbox));
          await tester.pumpAndSettle();
          await tester.tap(find.text('取消'));
          await tester.pumpAndSettle();
        },
      );

      expect(result?.action, MissingCertDialogAction.cancel);
      expect(result?.dontRemindAgain, isFalse);
    });

    testWidgets(
        'root without module: shows flash module + direct system install and auto-starts on direct install',
        (tester) async {
      var directCalled = false;
      const initialEval = CertStartEvaluation(
        shouldPrompt: true,
        kind: CertStartPromptKind.missingBoth,
        hasRoot: true,
        rootFramework: 'magisk',
        moduleInstalled: false,
        release: '15',
      );

      final result = await openDialogHarness(
        tester,
        eval: initialEval,
        bridge: MissingCertDialogBridge(
          installSystemCertRoot: () async {
            directCalled = true;
            return {'ok': true, 'message': '已写入系统证书库'};
          },
          getCertStatus: () async => const CertStatus(
            caExists: true,
            sha256: 'AA:BB',
            hasRoot: true,
            systemInstalled: true,
          ),
        ),
        interact: (tester) async {
          expect(find.text('刷入永久证书模块'), findsOneWidget);
          expect(find.text('Root 免重启直装系统证书'), findsOneWidget);

          await tester.tap(find.text('Root 免重启直装系统证书'));
          await tester.pumpAndSettle();
        },
      );

      expect(directCalled, isTrue);
      expect(result?.action, MissingCertDialogAction.installedAutoStart);
    });

    testWidgets(
        'root with module installed: shows hot-add + user cert; checkbox only commits on proceed',
        (tester) async {
      const initialEval = CertStartEvaluation(
        shouldPrompt: true,
        kind: CertStartPromptKind.missingBoth,
        hasRoot: true,
        rootFramework: 'ksu',
        moduleInstalled: true,
        moduleNeedsUpgrade: false,
        release: '15',
      );

      // 分支 1：勾选不再提醒后点「前往证书管理页」不保存
      final openTabRes = await openDialogHarness(
        tester,
        eval: initialEval,
        interact: (tester) async {
          expect(find.text('热追加系统证书到模块'), findsOneWidget);
          expect(find.text('安装用户证书'), findsOneWidget);

          await tester.tap(find.byType(Checkbox));
          await tester.pumpAndSettle();
          await tester.tap(find.text('前往证书管理页（查看全部方案）'));
          await tester.pumpAndSettle();
        },
      );
      expect(openTabRes?.action, MissingCertDialogAction.openCertTab);
      expect(openTabRes?.dontRemindAgain, isFalse);

      // 分支 2：勾选不再提醒后点「仍要抓包」提交 dontRemindAgain=true
      final proceedRes = await openDialogHarness(
        tester,
        eval: initialEval,
        interact: (tester) async {
          await tester.tap(find.byType(Checkbox));
          await tester.pumpAndSettle();
          await tester.tap(find.text('仍要抓包'));
          await tester.pumpAndSettle();
        },
      );
      expect(proceedRes?.action, MissingCertDialogAction.proceed);
      expect(proceedRes?.dontRemindAgain, isTrue);
    });

    testWidgets(
        'expired & pending_reboot states render tailored guidance and actions',
        (tester) async {
      const expiredEval = CertStartEvaluation(
        shouldPrompt: true,
        kind: CertStartPromptKind.expired,
        caExpired: true,
        release: '14',
      );
      final expRes = await openDialogHarness(
        tester,
        eval: expiredEval,
        interact: (tester) async {
          expect(find.text('本机根证书已过期'), findsOneWidget);
          expect(find.text('前往证书管理页（查看全部方案）'), findsOneWidget);
          await tester.tap(find.text('前往证书管理页（查看全部方案）'));
          await tester.pumpAndSettle();
        },
      );
      expect(expRes?.action, MissingCertDialogAction.openCertTab);

      const pendingEval = CertStartEvaluation(
        shouldPrompt: true,
        kind: CertStartPromptKind.pendingReboot,
        hasRoot: true,
        rootFramework: 'magisk',
        moduleInstalled: true,
        targetInModule: true,
        moduleState: 'pending_reboot',
        release: '15',
      );
      final pendRes = await openDialogHarness(
        tester,
        eval: pendingEval,
        interact: (tester) async {
          expect(find.text('证书模块待重启生效'), findsOneWidget);
          expect(find.text('重启设备使模块生效'), findsOneWidget);
          expect(find.text('Root 免重启直装系统证书'), findsOneWidget);
          await tester.tap(find.text('取消'));
          await tester.pumpAndSettle();
        },
      );
      expect(pendRes?.action, MissingCertDialogAction.cancel);

      var reapplyAction = '';
      const inactiveEval = CertStartEvaluation(
        shouldPrompt: true,
        kind: CertStartPromptKind.inactiveMount,
        hasRoot: true,
        rootFramework: 'ksu',
        moduleInstalled: true,
        targetInModule: true,
        moduleState: 'inactive_mount',
        release: '15',
      );
      final inactiveRes = await openDialogHarness(
        tester,
        eval: inactiveEval,
        bridge: MissingCertDialogBridge(
          certModuleAction: ({required action, forceReinstall = false}) async {
            reapplyAction = action;
            return {'ok': true, 'message': '已重新热应用证书模块并挂载生效'};
          },
          getCertStatus: () async => const CertStatus(
            caExists: true,
            sha256: 'AA:BB',
            hasRoot: true,
            moduleInstalled: true,
            moduleState: 'active',
            currentCAInModule: true,
            systemInstalled: true,
            effectiveInstalled: true,
            effectiveVia: 'module',
          ),
        ),
        interact: (tester) async {
          expect(find.text('证书模块尚未挂载生效'), findsOneWidget);
          expect(find.text('重新热应用证书模块'), findsOneWidget);
          expect(find.text('重启设备使模块生效'), findsOneWidget);
          expect(find.text('热追加系统证书到模块'), findsNothing);
          await tester.tap(find.text('重新热应用证书模块'));
          await tester.pumpAndSettle();
        },
      );
      expect(reapplyAction, 'reapply');
      expect(inactiveRes?.action, MissingCertDialogAction.installedAutoStart);
    });
  });

  group('CaptureController & CaptureSettingsPage & CaptureListPage integration',
      () {
    late int getCertStatusCalls;
    late int startCaptureCalls;
    late int stopCaptureCalls;
    late bool mockUserInstalled;
    late bool mockCapturing;

    setUp(() {
      getCertStatusCalls = 0;
      startCaptureCalls = 0;
      stopCaptureCalls = 0;
      mockUserInstalled = false;
      mockCapturing = false;
      SharedPreferences.setMockInitialValues({});
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(_nativeChannel, (call) async {
        switch (call.method) {
          case 'getStatus':
            return <String, dynamic>{
              'coreRunning': false,
              'capturing': mockCapturing,
              'tunRunning': mockCapturing,
              'apiAddr': '127.0.0.1:9001',
              'proxyAddr': '127.0.0.1:8888',
            };
          case 'getPrefs':
            return <String, dynamic>{'mode': 'standalone'};
          case 'getCertStatus':
            getCertStatusCalls++;
            return <String, dynamic>{
              'caExists': true,
              'sha256': 'AA:BB',
              'userInstalled': mockUserInstalled,
              'systemInstalled': false,
              'hasRoot': false,
              'release': '14',
            };
          case 'startCapture':
            startCaptureCalls++;
            mockCapturing = true;
            return <String, dynamic>{'ok': true, 'started': true};
          case 'stopCapture':
            stopCaptureCalls++;
            mockCapturing = false;
            return <String, dynamic>{'ok': true};
          default:
            return <String, dynamic>{'ok': true};
        }
      });
    });

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(_nativeChannel, null);
    });

    testWidgets(
        'CaptureSettingsPage toggles warnMissingCertOnStart and persists across restart',
        (tester) async {
      final ctrl = CaptureController();
      await tester.runAsync(() => ctrl.init());
      expect(ctrl.warnMissingCertOnStart, isTrue);

      await tester.pumpWidget(
        MaterialApp(
          locale: const Locale('zh'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          theme: buildQingTheme(kDefaultAccentColor, Brightness.light),
          home: CaptureSettingsPage(ctrl: ctrl),
        ),
      );
      await tester.pump(const Duration(milliseconds: 200));

      final tileFinder = find.widgetWithText(
        SwitchListTile,
        '开启抓包前检测证书',
      );
      expect(tileFinder, findsOneWidget);
      await tester.tap(tileFinder);
      await tester.pump(const Duration(milliseconds: 200));
      expect(ctrl.warnMissingCertOnStart, isFalse);

      // 先卸载组件并释放控制器内部轮询定时器
      await tester.pumpWidget(const SizedBox.shrink());
      ctrl.dispose();

      // 模拟重启后新建控制器重新加载偏好
      final reloaded = CaptureController();
      await tester.runAsync(() => reloaded.init());
      expect(reloaded.warnMissingCertOnStart, isFalse);
      reloaded.dispose();
    });

    testWidgets(
        'CaptureListPage FAB prompts when cert missing, respects dont-remind on proceed',
        (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final ctrl = CaptureController();
      var openedCertTab = 0;

      await tester.pumpWidget(
        MaterialApp(
          locale: const Locale('zh'),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          theme: buildQingTheme(kDefaultAccentColor, Brightness.light),
          home: CaptureListPage(
            ctrl: ctrl,
            onOpenCollabTab: () {},
            onOpenCertTab: () => openedCertTab++,
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 250));

      // 第一次点击开启抓包：弹出证书缺失提示，未立即调用 startCapture
      await tester.tap(find.byIcon(Icons.play_arrow_rounded));
      await tester.pumpAndSettle();
      expect(getCertStatusCalls, 1);
      expect(startCaptureCalls, 0);
      expect(find.text('未安装用户/系统证书'), findsOneWidget);

      // 点「前往证书管理页」触发切 Tab 且不关闭提醒开关
      await tester.tap(find.text('前往证书管理页（查看全部方案）'));
      await tester.pumpAndSettle();
      expect(openedCertTab, 1);
      expect(ctrl.warnMissingCertOnStart, isTrue);
      expect(startCaptureCalls, 0);

      // 第二次点击开启抓包：勾选不再提醒 + 点「仍要抓包」→ 落盘关闭提醒并启动抓包
      await tester.tap(find.byIcon(Icons.play_arrow_rounded));
      await tester.pumpAndSettle();
      expect(getCertStatusCalls, 2);
      await tester.tap(find.byType(Checkbox));
      await tester.pumpAndSettle();
      await tester.tap(find.text('仍要抓包'));
      await tester.pump(const Duration(seconds: 7));
      expect(ctrl.warnMissingCertOnStart, isFalse);
      expect(startCaptureCalls, 1);

      // 停止抓包后再次点击开启：已勾选不再提醒，不再检测证书也不再弹窗
      await tester.tap(find.byIcon(Icons.stop_rounded));
      await tester.pump(const Duration(milliseconds: 300));
      expect(stopCaptureCalls, 1);

      await tester.tap(find.byIcon(Icons.play_arrow_rounded));
      await tester.pump(const Duration(seconds: 7));
      expect(getCertStatusCalls, 2);
      expect(startCaptureCalls, 2);

      await tester.pumpWidget(const SizedBox.shrink());
      ctrl.dispose();
    });
  });
}
