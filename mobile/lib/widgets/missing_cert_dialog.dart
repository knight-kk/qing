import 'dart:async';
import 'package:flutter/material.dart';
import '../core/cert_error_presenter.dart';
import '../core/cert_start_guard.dart';
import '../core/native_bridge.dart';
import '../l10n/generated/app_localizations.dart';
import '../state/locale_controller.dart';
import '../theme/qing_motion.dart';
import '../theme/qing_theme.dart';
import 'cert_progress_overlay.dart';
import 'confirm_dialog.dart';

/// 开启抓包前证书缺失弹窗的退出结果动作。
enum MissingCertDialogAction {
  cancel,
  proceed,
  openCertTab,
  installedAutoStart,
}

/// 弹窗返回值：仅当 [action] 为 [MissingCertDialogAction.proceed] 时 [dontRemindAgain] 才可能为 true。
class MissingCertDialogResult {
  final MissingCertDialogAction action;
  final bool dontRemindAgain;

  const MissingCertDialogResult({
    required this.action,
    this.dontRemindAgain = false,
  });

  static const cancel = MissingCertDialogResult(
    action: MissingCertDialogAction.cancel,
  );
  static const openCertTab = MissingCertDialogResult(
    action: MissingCertDialogAction.openCertTab,
  );
  static const installedAutoStart = MissingCertDialogResult(
    action: MissingCertDialogAction.installedAutoStart,
  );
}

/// 原生证书检测与快捷安装桥接接口（默认委托 [NativeBridge]，单测可按需注入桩实现）。
class MissingCertDialogBridge {
  final Future<CertStatus> Function() getCertStatus;
  final Future<Map<String, dynamic>> Function({
    required String action,
    bool forceReinstall,
  }) certModuleAction;
  final Future<Map<String, dynamic>> Function() installSystemCertRoot;
  final Future<Map<String, dynamic>> Function() installUserCert;
  final Future<Map<String, dynamic>> Function({
    required String desktopId,
    required String controlAddr,
    required String desktopName,
    required String method,
  }) installDesktopCert;
  final Future<bool> Function() openSecuritySettings;
  final Future<Map<String, dynamic>> Function() rebootDevice;

  const MissingCertDialogBridge({
    this.getCertStatus = NativeBridge.getCertStatus,
    this.certModuleAction = _defaultCertModuleAction,
    this.installSystemCertRoot = _defaultInstallSystemCertRoot,
    this.installUserCert = _defaultInstallUserCert,
    this.installDesktopCert = _defaultInstallDesktopCert,
    this.openSecuritySettings = NativeBridge.openSecuritySettings,
    this.rebootDevice = NativeBridge.rebootDevice,
  });

  static Future<Map<String, dynamic>> _defaultCertModuleAction({
    required String action,
    bool forceReinstall = false,
  }) =>
      NativeBridge.certModuleAction(
        action: action,
        forceReinstall: forceReinstall,
      );

  static Future<Map<String, dynamic>> _defaultInstallSystemCertRoot() =>
      NativeBridge.installSystemCertRoot();

  static Future<Map<String, dynamic>> _defaultInstallUserCert() =>
      NativeBridge.installUserCert();

  static Future<Map<String, dynamic>> _defaultInstallDesktopCert({
    required String desktopId,
    required String controlAddr,
    required String desktopName,
    required String method,
  }) =>
      NativeBridge.installDesktopCert(
        desktopId: desktopId,
        controlAddr: controlAddr,
        desktopName: desktopName,
        method: method,
      );
}

/// 弹出开启抓包前证书缺失引导弹窗，返回用户选择的后续动作。
Future<MissingCertDialogResult> showMissingCertGuideDialog({
  required BuildContext context,
  required CapturePrefs prefs,
  required CertStartEvaluation initialEvaluation,
  MissingCertDialogBridge bridge = const MissingCertDialogBridge(),
  bool useProgressOverlay = true,
}) async {
  final res = await showQingDialog<MissingCertDialogResult>(
    context: context,
    builder: (ctx) => _MissingCertGuideDialog(
      prefs: prefs,
      initialEvaluation: initialEvaluation,
      bridge: bridge,
      useProgressOverlay: useProgressOverlay,
    ),
  );
  return res ?? MissingCertDialogResult.cancel;
}

class _MissingCertGuideDialog extends StatefulWidget {
  final CapturePrefs prefs;
  final CertStartEvaluation initialEvaluation;
  final MissingCertDialogBridge bridge;
  final bool useProgressOverlay;

  const _MissingCertGuideDialog({
    required this.prefs,
    required this.initialEvaluation,
    required this.bridge,
    required this.useProgressOverlay,
  });

  @override
  State<_MissingCertGuideDialog> createState() =>
      _MissingCertGuideDialogState();
}

class _MissingCertGuideDialogState extends State<_MissingCertGuideDialog>
    with WidgetsBindingObserver {
  late CertStartEvaluation _eval;
  bool _dontRemind = false;
  bool _busy = false;
  String? _busyActionId;
  bool _rechecking = false;
  bool _awaitingReturnRecheck = false;
  bool _recheckedStillMissing = false;
  String? _lastExportedPath;
  String? _inlineNotice;
  bool _inlineNoticeIsError = false;

  @override
  void initState() {
    super.initState();
    _eval = widget.initialEvaluation;
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        _awaitingReturnRecheck &&
        !_busy) {
      _awaitingReturnRecheck = false;
      unawaited(_recheckStatus(fromExternalReturn: true));
    }
  }

  Future<void> _recheckStatus({required bool fromExternalReturn}) async {
    if (_rechecking || !mounted) return;
    setState(() => _rechecking = true);
    try {
      final latest = await widget.bridge.getCertStatus();
      if (!mounted) return;
      final nextEval = evaluateCertBeforeCapture(
        prefs: widget.prefs,
        certStatus: latest,
        warnEnabled: true,
      );
      if (!nextEval.shouldPrompt) {
        Navigator.of(context).pop(MissingCertDialogResult.installedAutoStart);
        return;
      }
      setState(() {
        _eval = nextEval;
        if (fromExternalReturn) {
          _recheckedStillMissing = true;
        }
      });
    } catch (_) {
      // 复检异常时维持当前弹窗态，不打断用户手动操作或选择「仍要抓包」。
    } finally {
      if (mounted) {
        setState(() => _rechecking = false);
      }
    }
  }

  Future<void> _runModuleReapply() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context) ?? LocaleController.currentL10n;
    if (widget.useProgressOverlay &&
        !CertProgressController.instance.guardBusy(context)) {
      return;
    }
    if (widget.useProgressOverlay) {
      CertProgressController.instance.start(
        opType: 'hot_update',
        stage: 'check_root',
        progress: 0.08,
      );
    }

    setState(() {
      _busy = true;
      _busyActionId = 'module';
      _inlineNotice = null;
      _inlineNoticeIsError = false;
      _recheckedStillMissing = false;
    });

    try {
      final res = await widget.bridge.certModuleAction(
        action: 'reapply',
        forceReinstall: false,
      );
      final ok = res['ok'] == true;
      if (ok) {
        final msg = (res['message'] as String?) ?? l10n.certModOpOk;
        if (widget.useProgressOverlay) {
          CertProgressController.instance.finish(ok: true, message: msg);
        }
        if (!mounted) return;
        setState(() {
          _inlineNotice = msg;
          _inlineNoticeIsError = false;
        });
      } else {
        final errInfo = resolveCertError(
          l10n,
          res,
          fallbackOpType: 'hot_update',
        );
        if (widget.useProgressOverlay) {
          CertProgressController.instance.finish(ok: false, error: errInfo);
        }
        if (!mounted) return;
        setState(() {
          _inlineNotice = '${errInfo.title}：${errInfo.hint}';
          _inlineNoticeIsError = !errInfo.isWarning;
        });
      }
      await _recheckStatus(fromExternalReturn: false);
    } catch (e) {
      final errInfo = resolveCertError(
        l10n,
        {'error': '$e'},
        fallbackOpType: 'hot_update',
      );
      if (widget.useProgressOverlay) {
        CertProgressController.instance.finish(ok: false, error: errInfo);
      }
      if (mounted) {
        setState(() {
          _inlineNotice = '${errInfo.title}: $e';
          _inlineNoticeIsError = true;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _busyActionId = null;
        });
      }
    }
  }

  Future<void> _runModuleInstall() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context) ?? LocaleController.currentL10n;
    final desk = _eval.targetDesktop;
    final isCollab = _eval.isCollabDesktop && desk != null;
    final standaloneAction = !_eval.moduleInstalled
        ? 'install'
        : (_eval.moduleNeedsUpgrade ? 'overwrite' : 'add');
    final initialOp = (!_eval.moduleInstalled || standaloneAction == 'install')
        ? 'flash'
        : 'hot_update';

    if (widget.useProgressOverlay &&
        !CertProgressController.instance.guardBusy(context)) {
      return;
    }
    if (widget.useProgressOverlay) {
      CertProgressController.instance.start(
        opType: initialOp,
        stage: isCollab ? 'fetch_desktop_ca' : 'check_root',
        progress: 0.08,
      );
    }

    setState(() {
      _busy = true;
      _busyActionId = 'module';
      _inlineNotice = null;
      _inlineNoticeIsError = false;
      _recheckedStillMissing = false;
    });

    try {
      final res = isCollab
          ? await widget.bridge.installDesktopCert(
              desktopId: desk.desktopId,
              controlAddr: desk.controlAddr,
              desktopName: desk.displayName,
              method: 'module',
            )
          : await widget.bridge.certModuleAction(
              action: standaloneAction,
              forceReinstall: false,
            );
      final ok = res['ok'] == true;
      if (ok) {
        final msg = (res['message'] as String?) ??
            (isCollab
                ? l10n.certInstalledDeskOk(desk.displayName)
                : l10n.certModOpOk);
        if (widget.useProgressOverlay) {
          CertProgressController.instance.finish(ok: true, message: msg);
        }
        if (!mounted) return;
        setState(() {
          _inlineNotice = msg;
          _inlineNoticeIsError = false;
        });
      } else {
        final errInfo = resolveCertError(
          l10n,
          res,
          fallbackOpType: initialOp,
        );
        if (widget.useProgressOverlay) {
          CertProgressController.instance.finish(ok: false, error: errInfo);
        }
        if (!mounted) return;
        setState(() {
          _inlineNotice = '${errInfo.title}：${errInfo.hint}';
          _inlineNoticeIsError = !errInfo.isWarning;
        });
      }
      await _recheckStatus(fromExternalReturn: false);
    } catch (e) {
      final errInfo = resolveCertError(
        l10n,
        {'error': '$e'},
        fallbackOpType: initialOp,
      );
      if (widget.useProgressOverlay) {
        CertProgressController.instance.finish(ok: false, error: errInfo);
      }
      if (mounted) {
        setState(() {
          _inlineNotice = '${errInfo.title}: $e';
          _inlineNoticeIsError = true;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _busyActionId = null;
        });
      }
    }
  }

  Future<void> _runSystemDirectInstall() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context) ?? LocaleController.currentL10n;
    final desk = _eval.targetDesktop;
    final isCollab = _eval.isCollabDesktop && desk != null;

    if (widget.useProgressOverlay &&
        !CertProgressController.instance.guardBusy(context)) {
      return;
    }
    if (widget.useProgressOverlay) {
      CertProgressController.instance.start(
        opType: 'system_install',
        stage: isCollab ? 'fetch_desktop_ca' : 'check_root',
        progress: 0.08,
      );
    }

    setState(() {
      _busy = true;
      _busyActionId = 'system';
      _inlineNotice = null;
      _inlineNoticeIsError = false;
      _recheckedStillMissing = false;
    });

    try {
      final res = isCollab
          ? await widget.bridge.installDesktopCert(
              desktopId: desk.desktopId,
              controlAddr: desk.controlAddr,
              desktopName: desk.displayName,
              method: 'system',
            )
          : await widget.bridge.installSystemCertRoot();
      final ok = res['ok'] == true;
      if (ok) {
        final msg = (res['message'] as String?) ??
            (isCollab
                ? l10n.certInstalledDeskOk(desk.displayName)
                : l10n.certSysInstallOk);
        if (widget.useProgressOverlay) {
          CertProgressController.instance.finish(ok: true, message: msg);
        }
        if (!mounted) return;
        setState(() {
          _inlineNotice = msg;
          _inlineNoticeIsError = false;
        });
      } else {
        final errInfo = resolveCertError(
          l10n,
          res,
          fallbackOpType: 'system_install',
        );
        if (widget.useProgressOverlay) {
          CertProgressController.instance.finish(ok: false, error: errInfo);
        }
        if (!mounted) return;
        setState(() {
          _inlineNotice = '${errInfo.title}：${errInfo.hint}';
          _inlineNoticeIsError = true;
        });
      }
      await _recheckStatus(fromExternalReturn: false);
    } catch (e) {
      final errInfo = resolveCertError(
        l10n,
        {'error': '$e'},
        fallbackOpType: 'system_install',
      );
      if (widget.useProgressOverlay) {
        CertProgressController.instance.finish(ok: false, error: errInfo);
      }
      if (mounted) {
        setState(() {
          _inlineNotice = '${errInfo.title}: $e';
          _inlineNoticeIsError = true;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _busyActionId = null;
        });
      }
    }
  }

  Future<void> _runUserCertInstall() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context) ?? LocaleController.currentL10n;
    final desk = _eval.targetDesktop;
    final isCollab = _eval.isCollabDesktop && desk != null;

    setState(() {
      _busy = true;
      _busyActionId = 'user';
      _inlineNotice = null;
      _inlineNoticeIsError = false;
      _recheckedStillMissing = false;
    });

    try {
      final res = isCollab
          ? await widget.bridge.installDesktopCert(
              desktopId: desk.desktopId,
              controlAddr: desk.controlAddr,
              desktopName: desk.displayName,
              method: 'user',
            )
          : await widget.bridge.installUserCert();
      if (!mounted) return;
      if (res['ok'] == true) {
        final savedPath = ((res['savedPath'] as String?) ?? '').trim();
        setState(() {
          _lastExportedPath =
              savedPath.isNotEmpty ? savedPath : 'Download/qing-mobile-ca.crt';
          _awaitingReturnRecheck = true;
        });
      } else {
        final errMsg = ((res['error'] as String?) ?? '').trim();
        setState(() {
          _inlineNotice = l10n.certInstallFailErr(errMsg);
          _inlineNoticeIsError = true;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _inlineNotice = l10n.certInstallFailErr('$e');
          _inlineNoticeIsError = true;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _busyActionId = null;
        });
      }
    }
  }

  Future<void> _runOpenSecuritySettings() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context) ?? LocaleController.currentL10n;
    setState(() {
      _busy = true;
      _busyActionId = 'security';
      _inlineNotice = null;
      _inlineNoticeIsError = false;
      _recheckedStillMissing = false;
    });
    try {
      final opened = await widget.bridge.openSecuritySettings();
      if (!mounted) return;
      if (opened) {
        _awaitingReturnRecheck = true;
      } else {
        setState(() {
          _inlineNotice = l10n.certGuardOpenSettingsFailed;
          _inlineNoticeIsError = true;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _inlineNotice = l10n.certGuardOpenSettingsFailed;
          _inlineNoticeIsError = true;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _busyActionId = null;
        });
      }
    }
  }

  Future<void> _runRebootDevice() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context) ?? LocaleController.currentL10n;
    final ok = await showDangerConfirmDialog(
      context,
      title: l10n.certRebootTitle,
      message: l10n.certRebootMsg,
      confirmLabel: l10n.certRebootBtn,
    );
    if (!ok || !mounted) return;
    setState(() {
      _busy = true;
      _busyActionId = 'reboot';
      _inlineNotice = null;
      _inlineNoticeIsError = false;
    });
    try {
      final res = await widget.bridge.rebootDevice();
      if (!mounted) return;
      if (res['ok'] != true) {
        setState(() {
          _inlineNotice = l10n.certManualRebootHint;
          _inlineNoticeIsError = true;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _inlineNotice = l10n.certManualRebootHint;
          _inlineNoticeIsError = true;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _busyActionId = null;
        });
      }
    }
  }

  String _frameworkLabel(AppLocalizations l10n, String fw) {
    return formatRootFrameworkLabel(
      fw,
      fallbackNoRoot: l10n.certNoRootDetected,
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final cs = theme.colorScheme;
    final accent = cs.primary;
    final l10n = AppLocalizations.of(context)!;

    final (headerIcon, headerColor, titleText, descText) = switch (_eval.kind) {
      CertStartPromptKind.expired => (
          Icons.error_outline_rounded,
          const Color(0xFFDC2626),
          l10n.certGuardTitleExpired,
          l10n.certGuardDescExpired,
        ),
      CertStartPromptKind.pendingReboot => (
          Icons.restart_alt_rounded,
          const Color(0xFF0284C7),
          l10n.certGuardTitlePendingReboot,
          l10n.certGuardDescPendingReboot,
        ),
      CertStartPromptKind.inactiveMount => (
          Icons.warning_amber_rounded,
          const Color(0xFFD97706),
          l10n.certGuardTitleInactiveMount,
          l10n.certGuardDescInactiveMount,
        ),
      _ => (
          Icons.gpp_maybe_rounded,
          const Color(0xFFD97706),
          l10n.certGuardTitleMissing,
          l10n.certGuardDescMissing,
        ),
    };

    final (sysStateText, sysStateColor) = switch (_eval.kind) {
      CertStartPromptKind.expired => (
          l10n.certGuardStateExpired,
          const Color(0xFFDC2626),
        ),
      CertStartPromptKind.pendingReboot => (
          l10n.certGuardStatePendingReboot,
          const Color(0xFF0284C7),
        ),
      CertStartPromptKind.inactiveMount => (
          l10n.certGuardStateInactiveMount,
          const Color(0xFFD97706),
        ),
      _ => (
          l10n.certGuardStateNotInstalled,
          const Color(0xFFDC2626),
        ),
    };

    final (usrStateText, usrStateColor) = _eval.caExpired
        ? (l10n.certGuardStateExpired, const Color(0xFFDC2626))
        : (l10n.certGuardStateNotInstalled, const Color(0xFFDC2626));

    final envParts = <String>[
      if (_eval.release.trim().isNotEmpty) 'Android ${_eval.release.trim()}',
      _frameworkLabel(l10n, _eval.rootFramework),
    ];

    final actionTiles = _buildActionTiles(context, l10n, accent);

    return AlertDialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 20),
      titlePadding: const EdgeInsets.fromLTRB(18, 18, 18, 6),
      contentPadding: const EdgeInsets.fromLTRB(18, 4, 18, 2),
      actionsPadding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
      title: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: headerColor.withValues(alpha: 0.14),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(headerIcon, color: headerColor, size: 22),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              titleText,
              style: const TextStyle(
                fontSize: 16.5,
                fontWeight: FontWeight.w800,
              ),
            ),
          ),
          if (_rechecking)
            const Padding(
              padding: EdgeInsets.only(left: 8),
              child: SizedBox(
                width: 16,
                height: 16,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
        ],
      ),
      content: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 440),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Flexible(
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (_eval.isCollabDesktop &&
                        _eval.targetDesktop != null) ...[
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: accent.withValues(alpha: 0.10),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.desktop_windows_rounded,
                              size: 14,
                              color:
                                  readableAccentText(accent, theme.brightness),
                            ),
                            const SizedBox(width: 6),
                            Flexible(
                              child: Text(
                                l10n.certGuardTargetDesktop(
                                  _eval.targetDesktop!.displayName,
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: readableAccentText(
                                    accent,
                                    theme.brightness,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 6),
                    ],
                    Text(
                      descText,
                      style: TextStyle(
                        fontSize: 12.6,
                        height: 1.44,
                        color: cs.onSurfaceVariant,
                      ),
                    ),
                    const SizedBox(height: 8),

                    // 证书状态摘要卡
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 11,
                        vertical: 8,
                      ),
                      decoration: BoxDecoration(
                        color:
                            cs.surfaceContainerHighest.withValues(alpha: 0.45),
                        borderRadius: BorderRadius.circular(11),
                        border: Border.all(
                          color: cs.outlineVariant.withValues(alpha: 0.55),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Wrap(
                            spacing: 12,
                            runSpacing: 5,
                            children: [
                              _StatusBadgePair(
                                label: l10n.certGuardStatusSystem,
                                stateText: sysStateText,
                                stateColor: sysStateColor,
                              ),
                              _StatusBadgePair(
                                label: l10n.certGuardStatusUser,
                                stateText: usrStateText,
                                stateColor: usrStateColor,
                              ),
                            ],
                          ),
                          if (envParts.isNotEmpty) ...[
                            const SizedBox(height: 4),
                            Text(
                              envParts.join(' · '),
                              style: TextStyle(
                                fontSize: 11.2,
                                color: cs.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),

                    if (_inlineNotice != null && _inlineNotice!.isNotEmpty) ...[
                      const SizedBox(height: 8),
                      _InlineBanner(
                        icon: _inlineNoticeIsError
                            ? Icons.error_outline_rounded
                            : Icons.info_outline_rounded,
                        color: _inlineNoticeIsError
                            ? const Color(0xFFDC2626)
                            : const Color(0xFF0284C7),
                        text: _inlineNotice!,
                      ),
                    ] else if (_recheckedStillMissing) ...[
                      const SizedBox(height: 8),
                      _InlineBanner(
                        icon: Icons.info_outline_rounded,
                        color: const Color(0xFFD97706),
                        text: l10n.certGuardRecheckStillMissing,
                      ),
                    ] else if (_lastExportedPath != null) ...[
                      const SizedBox(height: 8),
                      _InlineBanner(
                        icon: Icons.download_done_rounded,
                        color: const Color(0xFF0284C7),
                        text: l10n.certGuardExportedHint(_lastExportedPath!),
                      ),
                    ],

                    const SizedBox(height: 10),
                    for (var i = 0; i < actionTiles.length; i++) ...[
                      if (i > 0) const SizedBox(height: 7),
                      actionTiles[i],
                    ],

                    if (_eval.kind != CertStartPromptKind.expired) ...[
                      const SizedBox(height: 6),
                      Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                          style: TextButton.styleFrom(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 4,
                              vertical: 2,
                            ),
                            visualDensity: VisualDensity.compact,
                            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          ),
                          onPressed: _busy
                              ? null
                              : () => Navigator.of(context)
                                  .pop(MissingCertDialogResult.openCertTab),
                          icon: const Icon(
                            Icons.verified_user_outlined,
                            size: 16,
                          ),
                          label: Text(
                            l10n.certGuardOpenCertPage,
                            style: const TextStyle(fontSize: 12.5),
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),

            // 固定在滚动区域之外，确保「不再提醒」复选框在任意屏高与字号下都不被滚区裁切。
            const SizedBox(height: 6),
            InkWell(
              borderRadius: BorderRadius.circular(8),
              onTap: _busy
                  ? null
                  : () => setState(() => _dontRemind = !_dontRemind),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    SizedBox(
                      width: 24,
                      height: 24,
                      child: Checkbox(
                        value: _dontRemind,
                        materialTapTargetSize:
                            MaterialTapTargetSize.shrinkWrap,
                        visualDensity: VisualDensity.compact,
                        onChanged: _busy
                            ? null
                            : (v) => setState(() => _dontRemind = v == true),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        l10n.certGuardDontRemind,
                        style: TextStyle(
                          fontSize: 12,
                          height: 1.32,
                          color: cs.onSurfaceVariant,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _busy
              ? null
              : () =>
                  Navigator.of(context).pop(MissingCertDialogResult.cancel),
          child: Text(l10n.commonCancel),
        ),
        FilledButton.tonal(
          onPressed: _busy
              ? null
              : () => Navigator.of(context).pop(
                    MissingCertDialogResult(
                      action: MissingCertDialogAction.proceed,
                      dontRemindAgain: _dontRemind,
                    ),
                  ),
          child: Text(l10n.certGuardBtnProceed),
        ),
      ],
    );
  }

  List<Widget> _buildActionTiles(
    BuildContext context,
    AppLocalizations l10n,
    Color accent,
  ) {
    if (_eval.kind == CertStartPromptKind.expired) {
      return [
        _QuickActionTile(
          icon: Icons.verified_user_rounded,
          title: l10n.certGuardOpenCertPage,
          subtitle: l10n.certGuardOpenCertPageExpiredSub,
          recommendedTag: l10n.certGuardRecommendedTag,
          accent: accent,
          highlighted: true,
          busy: false,
          disabled: _busy,
          onTap: () => Navigator.of(context)
              .pop(MissingCertDialogResult.openCertTab),
        ),
      ];
    }

    if (_eval.kind == CertStartPromptKind.pendingReboot) {
      return [
        _QuickActionTile(
          icon: Icons.restart_alt_rounded,
          title: l10n.certGuardActReboot,
          subtitle: l10n.certGuardActRebootSub,
          recommendedTag: l10n.certGuardRecommendedTag,
          accent: const Color(0xFF0284C7),
          highlighted: true,
          busy: _busyActionId == 'reboot',
          disabled: _busy,
          onTap: _runRebootDevice,
        ),
        if (_eval.hasRoot)
          _QuickActionTile(
            icon: Icons.admin_panel_settings_outlined,
            title: l10n.certGuardActSystemDirect,
            subtitle: l10n.certGuardActSystemDirectSub,
            accent: accent,
            highlighted: false,
            busy: _busyActionId == 'system',
            disabled: _busy,
            onTap: _runSystemDirectInstall,
          )
        else
          _QuickActionTile(
            icon: Icons.download_rounded,
            title: l10n.certGuardActUserCert,
            subtitle: l10n.certGuardActUserCertSub,
            accent: accent,
            highlighted: false,
            busy: _busyActionId == 'user',
            disabled: _busy,
            onTap: _runUserCertInstall,
          ),
      ];
    }

    if (_eval.kind == CertStartPromptKind.inactiveMount) {
      return [
        if (_eval.hasRoot)
          _QuickActionTile(
            icon: Icons.sync_rounded,
            title: l10n.certGuardActModuleReapply,
            subtitle: l10n.certGuardActModuleReapplySub,
            recommendedTag: l10n.certGuardRecommendedTag,
            accent: const Color(0xFFD97706),
            highlighted: true,
            busy: _busyActionId == 'module',
            disabled: _busy,
            onTap: _runModuleReapply,
          ),
        _QuickActionTile(
          icon: Icons.restart_alt_rounded,
          title: l10n.certGuardActReboot,
          subtitle: l10n.certGuardActRebootSub,
          accent: const Color(0xFF0284C7),
          highlighted: !_eval.hasRoot,
          busy: _busyActionId == 'reboot',
          disabled: _busy,
          onTap: _runRebootDevice,
        ),
      ];
    }

    if (_eval.hasRoot) {
      if (_eval.moduleInstalled) {
        return [
          _QuickActionTile(
            icon: Icons.extension_rounded,
            title: _eval.moduleNeedsUpgrade
                ? l10n.certGuardActModuleUpgrade
                : l10n.certGuardActModuleHotAdd,
            subtitle: l10n.certGuardActModuleHotAddSub,
            recommendedTag: l10n.certGuardRecommendedTag,
            accent: accent,
            highlighted: true,
            busy: _busyActionId == 'module',
            disabled: _busy,
            onTap: _runModuleInstall,
          ),
          _QuickActionTile(
            icon: Icons.download_rounded,
            title: l10n.certGuardActUserCert,
            subtitle: l10n.certGuardActUserCertSub,
            accent: accent,
            highlighted: false,
            busy: _busyActionId == 'user',
            disabled: _busy,
            onTap: _runUserCertInstall,
          ),
        ];
      }
      return [
        _QuickActionTile(
          icon: Icons.extension_rounded,
          title: l10n.certGuardActModuleFlash,
          subtitle: l10n.certGuardActModuleFlashSub,
          recommendedTag: l10n.certGuardRecommendedTag,
          accent: accent,
          highlighted: true,
          busy: _busyActionId == 'module',
          disabled: _busy,
          onTap: _runModuleInstall,
        ),
        _QuickActionTile(
          icon: Icons.admin_panel_settings_outlined,
          title: l10n.certGuardActSystemDirect,
          subtitle: l10n.certGuardActSystemDirectSub,
          accent: accent,
          highlighted: false,
          busy: _busyActionId == 'system',
          disabled: _busy,
          onTap: _runSystemDirectInstall,
        ),
      ];
    }

    // 非 Root 设备：用户证书导出/安装 + 系统安全设置快捷入口（适配 Android 11+ 手动导入）
    return [
      _QuickActionTile(
        icon: Icons.download_rounded,
        title: l10n.certGuardActUserCert,
        subtitle: l10n.certGuardActUserCertSub,
        recommendedTag: l10n.certGuardRecommendedTag,
        accent: accent,
        highlighted: true,
        busy: _busyActionId == 'user',
        disabled: _busy,
        onTap: _runUserCertInstall,
      ),
      _QuickActionTile(
        icon: Icons.security_rounded,
        title: l10n.certGuardActSecuritySettings,
        subtitle: l10n.certGuardActSecuritySettingsSub,
        accent: accent,
        highlighted: false,
        busy: _busyActionId == 'security',
        disabled: _busy,
        onTap: _runOpenSecuritySettings,
      ),
    ];
  }
}

class _StatusBadgePair extends StatelessWidget {
  final String label;
  final String stateText;
  final Color stateColor;

  const _StatusBadgePair({
    required this.label,
    required this.stateText,
    required this.stateColor,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          label,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: cs.onSurface,
          ),
        ),
        const SizedBox(width: 5),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
          decoration: BoxDecoration(
            color: stateColor.withValues(alpha: 0.14),
            borderRadius: BorderRadius.circular(6),
          ),
          child: Text(
            stateText,
            style: TextStyle(
              fontSize: 10.8,
              fontWeight: FontWeight.w700,
              color: stateColor,
            ),
          ),
        ),
      ],
    );
  }
}

class _InlineBanner extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String text;

  const _InlineBanner({
    required this.icon,
    required this.color,
    required this.text,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: color.withValues(alpha: 0.30)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 16, color: color),
          const SizedBox(width: 7),
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 11.8,
                height: 1.42,
                color: Theme.of(context).colorScheme.onSurface,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _QuickActionTile extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final String? recommendedTag;
  final Color accent;
  final bool highlighted;
  final bool busy;
  final bool disabled;
  final VoidCallback onTap;

  const _QuickActionTile({
    required this.icon,
    required this.title,
    required this.subtitle,
    this.recommendedTag,
    required this.accent,
    required this.highlighted,
    required this.busy,
    required this.disabled,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final cs = theme.colorScheme;
    final accentFg = readableAccentText(accent, theme.brightness);
    final bgColor = highlighted
        ? accent.withValues(alpha: theme.brightness == Brightness.dark ? 0.16 : 0.09)
        : cs.surfaceContainerLow;
    final borderColor = highlighted
        ? accent.withValues(alpha: 0.48)
        : cs.outlineVariant.withValues(alpha: 0.65);

    return Material(
      color: bgColor,
      borderRadius: BorderRadius.circular(12),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: disabled ? null : onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: borderColor),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 32,
                height: 32,
                margin: const EdgeInsets.only(top: 1),
                decoration: BoxDecoration(
                  color: (highlighted ? accent : cs.onSurfaceVariant)
                      .withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(9),
                ),
                child: Icon(
                  icon,
                  size: 18,
                  color: highlighted ? accentFg : cs.onSurfaceVariant,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          title,
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                            color: disabled
                                ? cs.onSurface.withValues(alpha: 0.45)
                                : cs.onSurface,
                          ),
                        ),
                        if (recommendedTag != null &&
                            recommendedTag!.isNotEmpty)
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 1,
                            ),
                            decoration: BoxDecoration(
                              color: accent.withValues(alpha: 0.18),
                              borderRadius: BorderRadius.circular(5),
                            ),
                            child: Text(
                              recommendedTag!,
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.w700,
                                color: accentFg,
                              ),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      subtitle,
                      style: TextStyle(
                        fontSize: 11.5,
                        height: 1.38,
                        color: cs.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: busy
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Icon(
                        Icons.chevron_right_rounded,
                        size: 18,
                        color: cs.onSurfaceVariant,
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
