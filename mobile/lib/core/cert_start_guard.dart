import 'native_bridge.dart';

/// 开启抓包前的证书检查结论类型。
enum CertStartPromptKind {
  none,
  missingBoth,
  expired,
  pendingReboot,
  inactiveMount,
}

/// 开启抓包前的证书环境评估结果。
class CertStartEvaluation {
  final bool shouldPrompt;
  final CertStartPromptKind kind;
  final bool isCollabDesktop;
  final DesktopCertStatus? targetDesktop;
  final bool systemInstalled;
  final bool userInstalled;
  final bool caExpired;
  final bool hasRoot;
  final String rootFramework;
  final bool moduleInstalled;
  final bool moduleNeedsUpgrade;
  final bool targetInModule;
  final String moduleState;
  final int sdkInt;
  final String release;

  const CertStartEvaluation({
    required this.shouldPrompt,
    required this.kind,
    this.isCollabDesktop = false,
    this.targetDesktop,
    this.systemInstalled = false,
    this.userInstalled = false,
    this.caExpired = false,
    this.hasRoot = false,
    this.rootFramework = '',
    this.moduleInstalled = false,
    this.moduleNeedsUpgrade = false,
    this.targetInModule = false,
    this.moduleState = 'not_installed',
    this.sdkInt = 0,
    this.release = '',
  });

  const CertStartEvaluation.pass({
    this.isCollabDesktop = false,
    this.targetDesktop,
    this.systemInstalled = false,
    this.userInstalled = false,
  })  : shouldPrompt = false,
        kind = CertStartPromptKind.none,
        caExpired = false,
        hasRoot = false,
        rootFramework = '',
        moduleInstalled = false,
        moduleNeedsUpgrade = false,
        targetInModule = false,
        moduleState = 'not_installed',
        sdkInt = 0,
        release = '';
}

String _normSha256(String raw) =>
    raw.replaceAll(':', '').trim().toUpperCase();

/// 判定当前模式下开启抓包前是否需要弹出证书缺失引导：
/// - 关闭提醒开关时直接放行；
/// - 独立模式核验本机 CA，Qing 协同模式核验当前配对桌面端 CA，通用外部代理跳过；
/// - 系统证书或用户证书任意一种已生效（且未过期）即直接放行，仅双证均未安装或已过期时弹窗。
CertStartEvaluation evaluateCertBeforeCapture({
  required CapturePrefs prefs,
  required CertStatus certStatus,
  required bool warnEnabled,
}) {
  if (!warnEnabled) {
    return const CertStartEvaluation.pass();
  }

  if (prefs.mode == 'collaborative') {
    final active = prefs.activeDesktop;
    if (active == null || !active.isQingDesktop) {
      return const CertStartEvaluation.pass(isCollabDesktop: true);
    }

    DesktopCertStatus? matched;
    for (final d in certStatus.desktopCerts) {
      if (d.desktopId == active.id) {
        matched = d;
        break;
      }
    }
    if (matched == null && active.caSha256.trim().isNotEmpty) {
      final targetSha = _normSha256(active.caSha256);
      for (final d in certStatus.desktopCerts) {
        if (_normSha256(d.caSha256) == targetSha) {
          matched = d;
          break;
        }
      }
    }

    // 未能获取到桌面端 CA 指纹时无法做 SHA-256 信任库比对，避免误报。
    if (matched == null || matched.caSha256.trim().isEmpty) {
      return CertStartEvaluation.pass(
        isCollabDesktop: true,
        targetDesktop: matched,
      );
    }

    if (matched.systemInstalled || matched.userInstalled) {
      return CertStartEvaluation.pass(
        isCollabDesktop: true,
        targetDesktop: matched,
        systemInstalled: matched.systemInstalled,
        userInstalled: matched.userInstalled,
      );
    }

    final kind = switch (certStatus.moduleState) {
      'pending_reboot' when matched.inModule =>
        CertStartPromptKind.pendingReboot,
      'inactive_mount' when matched.inModule =>
        CertStartPromptKind.inactiveMount,
      _ => CertStartPromptKind.missingBoth,
    };

    return CertStartEvaluation(
      shouldPrompt: true,
      kind: kind,
      isCollabDesktop: true,
      targetDesktop: matched,
      systemInstalled: false,
      userInstalled: false,
      caExpired: false,
      hasRoot: certStatus.hasRoot,
      rootFramework: certStatus.rootFramework,
      moduleInstalled: certStatus.moduleInstalled,
      moduleNeedsUpgrade: certStatus.moduleNeedsUpgrade,
      targetInModule: matched.inModule,
      moduleState: certStatus.moduleState,
      sdkInt: certStatus.sdkInt,
      release: certStatus.release,
    );
  }

  // 本机 CA 尚未生成时放行交由启动流程返回真实内核初始化错误，不误报证书缺失。
  if (!certStatus.caExists && certStatus.sha256.trim().isEmpty) {
    return const CertStartEvaluation.pass();
  }

  if (certStatus.caExpired) {
    return CertStartEvaluation(
      shouldPrompt: true,
      kind: CertStartPromptKind.expired,
      isCollabDesktop: false,
      systemInstalled: certStatus.systemInstalled,
      userInstalled: certStatus.userInstalled,
      caExpired: true,
      hasRoot: certStatus.hasRoot,
      rootFramework: certStatus.rootFramework,
      moduleInstalled: certStatus.moduleInstalled,
      moduleNeedsUpgrade: certStatus.moduleNeedsUpgrade,
      targetInModule: certStatus.currentCAInModule,
      moduleState: certStatus.moduleState,
      sdkInt: certStatus.sdkInt,
      release: certStatus.release,
    );
  }

  if (certStatus.systemInstalled || certStatus.userInstalled) {
    return CertStartEvaluation.pass(
      isCollabDesktop: false,
      systemInstalled: certStatus.systemInstalled,
      userInstalled: certStatus.userInstalled,
    );
  }

  final kind = switch (certStatus.moduleState) {
    'pending_reboot' when certStatus.currentCAInModule =>
      CertStartPromptKind.pendingReboot,
    'inactive_mount' when certStatus.currentCAInModule =>
      CertStartPromptKind.inactiveMount,
    _ => CertStartPromptKind.missingBoth,
  };

  return CertStartEvaluation(
    shouldPrompt: true,
    kind: kind,
    isCollabDesktop: false,
    systemInstalled: false,
    userInstalled: false,
    caExpired: false,
    hasRoot: certStatus.hasRoot,
    rootFramework: certStatus.rootFramework,
    moduleInstalled: certStatus.moduleInstalled,
    moduleNeedsUpgrade: certStatus.moduleNeedsUpgrade,
    targetInModule: certStatus.currentCAInModule,
    moduleState: certStatus.moduleState,
    sdkInt: certStatus.sdkInt,
    release: certStatus.release,
  );
}
