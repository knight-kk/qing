import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qing_mobile/core/cert_error_presenter.dart';
import 'package:qing_mobile/l10n/generated/app_localizations.dart';
import 'package:qing_mobile/state/locale_controller.dart';
import 'package:qing_mobile/widgets/cert_progress_overlay.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    LocaleController.updateEffectiveLocale(const Locale('zh'));
  });

  Widget buildApp(CertProgressController ctrl) {
    return MaterialApp(
      locale: const Locale('zh'),
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      builder: (context, child) => CertProgressOverlayHost(
        controller: ctrl,
        child: child ?? const SizedBox.shrink(),
      ),
      home: const Scaffold(
        body: Center(child: Text('Underlying Page')),
      ),
    );
  }

  test('resolveCertError maps every structured error code to distinct reason and hint', () async {
    final l10n = await AppLocalizations.delegate.load(const Locale('zh'));
    final codes = [
      'root_not_found',
      'root_denied',
      'root_exec_failed',
      'desktop_addr_empty',
      'desktop_timeout',
      'desktop_unreachable',
      'desktop_http_401_403',
      'desktop_http_404',
      'desktop_http_5xx',
      'desktop_http_other',
      'desktop_invalid_pem',
      'module_pack_failed',
      'module_invalid_ca',
      'module_no_space',
      'module_read_only',
      'module_api_unsupported',
      'module_zip_corrupt',
      'module_pending_reboot',
      'module_perm_denied',
      'module_uapi_mismatch',
      'module_flash_failed',
      'module_not_installed',
      'module_bad_action',
      'hot_invalid_hash',
      'hot_src_missing',
      'hot_invalid_pem',
      'hot_write_failed',
      'hot_slot_exhausted',
      'hot_lock_busy',
      'hot_mount_failed',
      'hot_script_error',
      'delete_protected',
      'delete_empty',
      'delete_failed',
      'system_install_failed',
    ];
    for (final code in codes) {
      final info = resolveCertError(l10n, {
        'ok': false,
        'errorCode': code,
        'exitCode': 8,
        'errorDetail': 'sample raw log',
      });
      expect(info.code, code);
      expect(info.title, isNotEmpty, reason: 'missing title for $code');
      expect(info.hint, isNotEmpty, reason: 'missing hint for $code');
      expect(info.detail, contains('sample raw log'));
      expect(info.isManualFallback, isFalse);
      expect(info.isPartial, isFalse);
    }

    final partial = resolveCertError(l10n, {
      'ok': false,
      'partialFailure': true,
      'errorCode': 'delete_partial',
      'removed': 2,
      'failedCount': 1,
      'errorDetail': 'deadbeef.0: read-only file system',
    });
    expect(partial.isPartial, isTrue);
    expect(partial.isWarning, isTrue);
    expect(partial.title, contains('2'));
    expect(partial.title, contains('1'));
    expect(partial.detail, contains('deadbeef.0'));

    final manual = resolveCertError(l10n, {
      'ok': false,
      'manualFallback': true,
      'errorCode': 'module_no_cli',
      'savedPath': 'Download/qing-cert-module.zip',
    });
    expect(manual.isManualFallback, isTrue);
    expect(manual.title, '需手动刷入模块');
    expect(manual.hint, contains('Download/qing-cert-module.zip'));
  });

  testWidgets('collapses on outside tap, drags freely, re-expands, and auto-dismisses on success', (tester) async {
    final ctrl = CertProgressController();
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(buildApp(ctrl));
    expect(find.byKey(const ValueKey('cert_prog_scrim')), findsNothing);

    ctrl.start(
      opType: 'flash',
      stage: 'pack_module',
      progress: 0.44,
      listenProgressStream: false,
    );
    await tester.pumpAndSettle();

    expect(find.text('正在刷入证书模块'), findsOneWidget);
    expect(find.text('正在打包证书模块…'), findsOneWidget);
    expect(find.text('44%'), findsOneWidget);

    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();

    final pillFinder = find.byKey(const ValueKey('cert_prog_floating_pill'));
    expect(pillFinder, findsOneWidget);
    expect(find.text('刷入模块 · 44%'), findsOneWidget);

    ctrl.update(stage: 'flash_module', progress: 0.72, detail: '- Android 14 (API 34)');
    await tester.pump();
    expect(find.text('刷入模块 · 72%'), findsOneWidget);

    final before = tester.getTopLeft(pillFinder);
    await tester.drag(pillFinder, const Offset(-140, -180));
    await tester.pumpAndSettle();
    final after = tester.getTopLeft(pillFinder);
    expect((after.dx - before.dx).abs(), greaterThan(100));
    expect((after.dy - before.dy).abs(), greaterThan(120));

    await tester.tap(pillFinder);
    await tester.pumpAndSettle();
    expect(find.text('正在刷入证书模块'), findsOneWidget);
    expect(find.text('- Android 14 (API 34)'), findsOneWidget);

    ctrl.finish(ok: true, message: '已刷入模块');
    await tester.pump();
    expect(find.text('操作完成'), findsOneWidget);
    expect(find.text('已刷入模块'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 950));
    await tester.pumpAndSettle();
    expect(ctrl.active, isFalse);
    expect(find.byKey(const ValueKey('cert_prog_scrim')), findsNothing);
  });

  testWidgets('failure stays open with hint, collapsible raw details, copy button, and manual close', (tester) async {
    String copiedText = '';
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        final args = Map<String, dynamic>.from(call.arguments as Map);
        copiedText = (args['text'] as String?) ?? '';
      }
      return null;
    });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null);
    });

    final l10n = await AppLocalizations.delegate.load(const Locale('zh'));
    final ctrl = CertProgressController();
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(buildApp(ctrl));

    ctrl.start(
      opType: 'hot_update',
      stage: 'hot_mount',
      progress: 0.75,
      listenProgressStream: false,
    );
    await tester.pumpAndSettle();

    final errInfo = resolveCertError(l10n, {
      'ok': false,
      'errorCode': 'hot_lock_busy',
      'exitCode': 8,
      'errorDetail': 'error=busy',
    });
    ctrl.finish(ok: false, error: errInfo);
    await tester.pumpAndSettle();

    // 等待超过 3 秒，确认失败态不会自动关闭
    await tester.pump(const Duration(seconds: 4));
    expect(ctrl.active, isTrue);
    expect(find.text('证书模块正忙（锁冲突）'), findsOneWidget);
    expect(find.textContaining('残留了旧锁文件'), findsOneWidget);

    // 原始详情默认折叠，点击展开后显示退出码与原始输出
    expect(find.textContaining('error=busy'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('cert_prog_details_toggle')));
    await tester.pumpAndSettle();
    expect(find.textContaining('退出码：8'), findsOneWidget);
    expect(find.textContaining('error=busy'), findsOneWidget);

    // 复制日志
    await tester.tap(find.byKey(const ValueKey('cert_prog_copy_btn')));
    await tester.pump();
    expect(copiedText, contains('证书模块正忙（锁冲突）'));
    expect(copiedText, contains('error=busy'));
    expect(find.text('已复制'), findsOneWidget);

    // 点击空白处收起为持续停留的错误浮窗，再点击展开并手动关闭
    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('cert_prog_floating_pill')), findsOneWidget);
    await tester.pump(const Duration(seconds: 4));
    expect(ctrl.active, isTrue);

    await tester.tap(find.byKey(const ValueKey('cert_prog_floating_pill')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('cert_prog_close_btn')));
    await tester.pumpAndSettle();
    expect(ctrl.active, isFalse);
  });

  testWidgets('manual fallback renders amber guidance with saved zip path', (tester) async {
    final l10n = await AppLocalizations.delegate.load(const Locale('zh'));
    final ctrl = CertProgressController();
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(buildApp(ctrl));

    ctrl.start(opType: 'flash', stage: 'flash_module', progress: 0.9, listenProgressStream: false);
    await tester.pumpAndSettle();

    final info = resolveCertError(l10n, {
      'ok': false,
      'manualFallback': true,
      'errorCode': 'module_no_cli',
      'savedPath': 'Download/qing-cert-module.zip',
    });
    ctrl.finish(ok: false, error: info);
    await tester.pumpAndSettle();

    expect(find.text('需手动刷入模块'), findsOneWidget);
    expect(find.textContaining('Download/qing-cert-module.zip'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    expect(ctrl.active, isTrue);
  });

  testWidgets('delete_cert renders progress, pill label, and amber partial-failure card that stays open', (tester) async {
    final l10n = await AppLocalizations.delegate.load(const Locale('zh'));
    final ctrl = CertProgressController();
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(buildApp(ctrl));

    ctrl.start(
      opType: 'delete_cert',
      stage: 'check_root',
      progress: 0.08,
      listenProgressStream: false,
    );
    await tester.pumpAndSettle();

    expect(find.text('正在移除证书'), findsOneWidget);
    expect(find.text('正在检查 Root 权限与环境…'), findsOneWidget);

    ctrl.update(
      stage: 'delete_cert',
      progress: 0.62,
      detail: '(2/3) 9a5ba575.0 · rm ok',
    );
    await tester.pump();
    expect(find.text('正在移除证书并热撤销…'), findsOneWidget);
    expect(find.text('(2/3) 9a5ba575.0 · rm ok'), findsOneWidget);

    // 收起为浮窗并核对文案
    await tester.tapAt(const Offset(12, 12));
    await tester.pumpAndSettle();
    expect(find.text('移除证书 · 62%'), findsOneWidget);

    // 部分失败：展开检查琥珀色警告图标与可折叠逐张错误日志
    await tester.tap(find.byKey(const ValueKey('cert_prog_floating_pill')));
    await tester.pumpAndSettle();
    final partialErr = resolveCertError(l10n, {
      'ok': false,
      'partialFailure': true,
      'errorCode': 'delete_partial',
      'removed': 2,
      'failedCount': 1,
      'errorDetail': '1234abcd.0: permission denied',
    });
    ctrl.finish(ok: false, error: partialErr);
    await tester.pumpAndSettle();

    await tester.pump(const Duration(seconds: 3));
    expect(ctrl.active, isTrue);
    expect(find.byIcon(Icons.warning_amber_rounded), findsOneWidget);
    expect(find.textContaining('成功 2 / 失败 1'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('cert_prog_details_toggle')));
    await tester.pumpAndSettle();
    expect(find.textContaining('1234abcd.0: permission denied'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('cert_prog_close_btn')));
    await tester.pumpAndSettle();
    expect(ctrl.active, isFalse);
  });

  testWidgets('200ms revealDelay prevents flicker on fast success but reveals on slow op or fast failure', (tester) async {
    final l10n = await AppLocalizations.delegate.load(const Locale('zh'));
    final ctrl = CertProgressController();
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(buildApp(ctrl));

    // 1) 快操作（100ms 内完成）不闪现浮窗
    ctrl.start(
      opType: 'export_data',
      stage: 'fetch_data',
      progress: 0.2,
      listenProgressStream: false,
      revealDelay: const Duration(milliseconds: 200),
      enableSimulatedRamp: true,
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(ctrl.visible, isFalse);
    expect(find.byKey(const ValueKey('cert_prog_scrim')), findsNothing);

    ctrl.finish(ok: true, message: 'done');
    await tester.pump();
    expect(ctrl.active, isFalse);
    expect(find.byKey(const ValueKey('cert_prog_scrim')), findsNothing);

    // 2) 慢操作（超过 200ms）平滑显现，阶段推进且完成后自动收起
    ctrl.start(
      opType: 'export_data',
      stage: 'fetch_data',
      progress: 0.2,
      listenProgressStream: false,
      revealDelay: const Duration(milliseconds: 200),
      enableSimulatedRamp: true,
      rampMax: 0.65,
    );
    await tester.pump(const Duration(milliseconds: 240));
    await tester.pumpAndSettle();
    expect(ctrl.visible, isTrue);
    expect(find.text('正在导出数据'), findsOneWidget);
    expect(ctrl.progress, greaterThan(0.2));

    ctrl.advanceStage(stage: 'write_file', progress: 0.72, detail: 'test.har', rampMax: 0.94);
    await tester.pump();
    expect(find.text('正在写入文件并拉起分享…'), findsOneWidget);
    expect(find.text('test.har'), findsOneWidget);

    ctrl.finish(ok: true, message: '导出成功');
    await tester.pump(const Duration(milliseconds: 950));
    await tester.pumpAndSettle();
    expect(ctrl.active, isFalse);

    // 3) 快速失败（100ms 内失败）必须立即显现并停留
    ctrl.start(
      opType: 'import_data',
      stage: 'parse_file',
      progress: 0.2,
      listenProgressStream: false,
      revealDelay: const Duration(milliseconds: 200),
    );
    await tester.pump(const Duration(milliseconds: 80));
    expect(ctrl.visible, isFalse);
    ctrl.finish(
      ok: false,
      error: buildTaskErrorInfo(
        l10n,
        title: '导入失败',
        detail: 'invalid json',
      ),
    );
    await tester.pumpAndSettle();
    expect(ctrl.visible, isTrue);
    expect(ctrl.active, isTrue);
    expect(find.text('导入失败'), findsOneWidget);
    ctrl.dismiss();
    await tester.pumpAndSettle();
  });

  testWidgets('waitForReveal stays silent until native event arrives and guardBusy enforces global mutex', (tester) async {
    final ctrl = CertProgressController();
    addTearDown(ctrl.dispose);

    BuildContext? capturedCtx;
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        builder: (context, child) => CertProgressOverlayHost(
          controller: ctrl,
          child: child ?? const SizedBox.shrink(),
        ),
        home: Scaffold(
          body: Builder(
            builder: (ctx) {
              capturedCtx = ctx;
              return const Center(child: Text('Underlying Page'));
            },
          ),
        ),
      ),
    );

    // 静默等待触发：无事件时始终隐藏，直接 dismiss 不闪现
    ctrl.start(
      opType: 'hot_update',
      stage: 'check_root',
      progress: 0.08,
      waitForReveal: true,
      listenProgressStream: false,
    );
    await tester.pump(const Duration(milliseconds: 300));
    expect(ctrl.visible, isFalse);
    expect(find.byKey(const ValueKey('cert_prog_scrim')), findsNothing);
    ctrl.dismiss();
    await tester.pump();
    expect(ctrl.active, isFalse);

    // 真实写入事件到达后显现，收起为浮窗后被 guardBusy 拦截并自动展开提示
    ctrl.start(
      opType: 'hot_update',
      stage: 'check_root',
      progress: 0.08,
      waitForReveal: true,
      listenProgressStream: false,
    );
    ctrl.update(stage: 'hot_mount', progress: 0.70, detail: '9a5ba575.0', revealNow: true);
    await tester.pumpAndSettle();
    expect(ctrl.visible, isTrue);
    expect(find.text('正在热更新证书'), findsOneWidget);

    ctrl.collapse();
    await tester.pumpAndSettle();
    expect(ctrl.collapsed, isTrue);

    final allowed = ctrl.guardBusy(capturedCtx);
    await tester.pumpAndSettle();
    expect(allowed, isFalse);
    expect(ctrl.collapsed, isFalse);
    expect(find.text('当前已有任务正在执行，请等待完成后再操作'), findsOneWidget);

    ctrl.dismiss();
    await tester.pumpAndSettle();
    expect(ctrl.guardBusy(capturedCtx), isTrue);
  });

  testWidgets(
      'module_uapi_mismatch renders clear guidance and exports module ZIP only on tap',
      (tester) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    final ctrl = CertProgressController();
    addTearDown(ctrl.dispose);

    var exportCalls = 0;
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('zh'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        builder: (context, child) => CertProgressOverlayHost(
          controller: ctrl,
          onExportModuleZip: () async {
            exportCalls++;
            return {
              'ok': true,
              'savedPath': 'Download/qing-cert-module.zip',
            };
          },
          child: child ?? const SizedBox.shrink(),
        ),
        home: const Scaffold(
          body: Center(child: Text('Underlying Page')),
        ),
      ),
    );

    final l10n = await AppLocalizations.delegate.load(const Locale('zh'));
    final errInfo = resolveCertError(l10n, {
      'ok': false,
      'errorCode': 'module_uapi_mismatch',
      'exitCode': 1,
      'canExportModule': true,
      'errorDetail':
          'Error: UAPI version mismatch: kernel=0, ksud=7. Please update KernelSU!\n[diag] framework=ksu cli=/data/adb/ksu/bin/ksud su=3.2.5:KernelSU',
    });
    expect(errInfo.code, 'module_uapi_mismatch');
    expect(errInfo.canExportModule, isTrue);
    expect(errInfo.isManualFallback, isFalse);

    ctrl.start(opType: 'flash', listenProgressStream: false);
    ctrl.finish(ok: false, error: errInfo);
    await tester.pumpAndSettle();

    expect(exportCalls, 0);
    expect(find.text('KernelSU 版本不匹配（UAPI 冲突）'), findsOneWidget);
    expect(find.textContaining('kernel=0'), findsOneWidget);
    expect(find.byKey(const ValueKey('cert_prog_export_zip_btn')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('cert_prog_export_zip_btn')));
    await tester.pumpAndSettle();

    expect(exportCalls, 1);
    expect(find.byKey(const ValueKey('cert_prog_export_feedback')), findsOneWidget);
    expect(find.textContaining('Download/qing-cert-module.zip'), findsOneWidget);
  });
}
