import 'dart:async';
import 'package:flutter/material.dart';
import '../core/cert_error_presenter.dart';
import '../core/desktop_grouping.dart';
import '../core/native_bridge.dart';
import '../l10n/generated/app_localizations.dart';
import '../state/capture_controller.dart';
import '../state/locale_controller.dart';
import '../theme/qing_motion.dart';
import '../theme/qing_theme.dart';
import '../widgets/cert_progress_overlay.dart';
import '../widgets/confirm_dialog.dart';
import '../widgets/glass_nav_bar.dart';
import '../widgets/qing_ui_kit.dart';
import 'qr_scan_page.dart';

class CollabPage extends StatefulWidget {
  final CaptureController ctrl;

  const CollabPage({super.key, required this.ctrl});

  @override
  State<CollabPage> createState() => _CollabPageState();
}

class _CollabPageState extends State<CollabPage> with WidgetsBindingObserver {
  static const Duration _autoRescanInterval = Duration(seconds: 12);
  static const int _autoMissThreshold = 2;

  late final TextEditingController _addrCtrl;
  late final TextEditingController _nameCtrl;
  late final TextEditingController _userCtrl;
  late final TextEditingController _passCtrl;
  final FocusNode _addrFocus = FocusNode();

  String _proto = 'http'; // http | socks5
  bool _showMoreOptions = false;
  bool _passObscure = true;
  bool _discovering = false;
  bool _testing = false;
  bool _syncing = false;
  String? _testMessage;
  bool _testOk = false;

  List<DiscoveredDesktop> _discovered = const [];
  final Map<String, int> _missedCounts = {};
  final Map<String, String> _selectedDiscAddr = {};
  Timer? _autoScanTimer;
  Timer? _netDebounceTimer;
  String _lastNetworkLabel = '';
  bool _isForeground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _addrCtrl = TextEditingController(text: widget.ctrl.prefs.collabAddr);
    _nameCtrl = TextEditingController();
    _userCtrl = TextEditingController();
    _passCtrl = TextEditingController();
    _lastNetworkLabel = widget.ctrl.status.underlyingNetwork;
    widget.ctrl.statusVersion.addListener(_onStatusChanged);
    _discover(isAuto: false);
    _startAutoScanTimer();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.ctrl.statusVersion.removeListener(_onStatusChanged);
    _stopAutoScanTimer();
    _netDebounceTimer?.cancel();
    _addrFocus.dispose();
    _addrCtrl.dispose();
    _nameCtrl.dispose();
    _userCtrl.dispose();
    _passCtrl.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _isForeground = true;
      _startAutoScanTimer();
      _discover(isAuto: false);
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive ||
        state == AppLifecycleState.detached) {
      _isForeground = false;
      _stopAutoScanTimer();
    }
  }

  void _startAutoScanTimer() {
    _autoScanTimer?.cancel();
    if (!_isForeground) return;
    _autoScanTimer = Timer.periodic(_autoRescanInterval, (_) {
      if (!mounted || !_isForeground || _discovering || _testing) return;
      _discover(isAuto: true);
    });
  }

  void _stopAutoScanTimer() {
    _autoScanTimer?.cancel();
    _autoScanTimer = null;
  }

  void _onStatusChanged() {
    final nextNet = widget.ctrl.status.underlyingNetwork;
    if (nextNet != _lastNetworkLabel) {
      _lastNetworkLabel = nextNet;
      if (!_isForeground) return;
      _netDebounceTimer?.cancel();
      _netDebounceTimer = Timer(const Duration(milliseconds: 600), () {
        if (!mounted || !_isForeground || _testing) return;
        _discover(isAuto: false);
      });
    }
  }

  String _discKey(DiscoveredDesktop d) => normalizeProxyAddrKey(d.address);

  Future<void> _discover({bool isAuto = false}) async {
    if (_discovering) return;
    if (!isAuto) {
      setState(() => _discovering = true);
    } else {
      _discovering = true;
    }
    try {
      final list = await NativeBridge.discoverDesktops(timeoutMs: 1400);
      if (!mounted) return;
      setState(() {
        if (!isAuto) {
          _discovered = list;
          _missedCounts.clear();
          for (final d in list) {
            _missedCounts[_discKey(d)] = 0;
          }
        } else {
          final freshByKey = <String, DiscoveredDesktop>{};
          for (final d in list) {
            freshByKey[_discKey(d)] = d;
          }
          final merged = <DiscoveredDesktop>[...list];
          for (final old in _discovered) {
            final k = _discKey(old);
            if (freshByKey.containsKey(k)) {
              _missedCounts[k] = 0;
              continue;
            }
            // 自动重扫连续 2 次未响应才移除，抵御 Wi-Fi 偶发广播丢包造成的闪烁。
            final misses = (_missedCounts[k] ?? 0) + 1;
            _missedCounts[k] = misses;
            if (misses < _autoMissThreshold) {
              merged.add(old);
            } else {
              _missedCounts.remove(k);
            }
          }
          for (final k in freshByKey.keys) {
            _missedCounts[k] = 0;
          }
          _discovered = merged;
        }
      });
    } catch (_) {
      // 局域网广播异常时保持当前列表，不抛出未捕获异步错误
    } finally {
      if (mounted) {
        if (!isAuto) {
          setState(() => _discovering = false);
        } else {
          _discovering = false;
        }
      }
    }
  }

  void _removeDiscoveredEndpoint(String proxyAddr) {
    final targetKey = normalizeProxyAddrKey(proxyAddr);
    if (targetKey.isEmpty) return;
    setState(() {
      _discovered = _discovered
          .where((d) => _discKey(d) != targetKey)
          .toList(growable: false);
      _missedCounts.remove(targetKey);
      _selectedDiscAddr.removeWhere(
        (_, v) => normalizeProxyAddrKey(v) == targetKey,
      );
    });
  }

  bool _hasExplicitPort(String addr) {
    final p = int.tryParse(splitHostPort(normalizeProxyAddrKey(addr)).port) ?? 0;
    return p > 0 && p <= 65535;
  }

  Future<bool> _confirmSaveDespiteProbeFailure(String addr, String err) async {
    final res = await showQingDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(AppLocalizations.of(ctx)!.collabProbeAnyFailTitle),
        content: Text(AppLocalizations.of(ctx)!.collabProbeAnyFailMsg(addr, err)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(AppLocalizations.of(ctx)!.commonCancel),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(AppLocalizations.of(ctx)!.collabSaveAnywayBtn),
          ),
        ],
      ),
    );
    return res == true;
  }

  /// 统一连接并保存入口：
  /// - 自动识别 Qing 桌面端与标准 HTTP/SOCKS5 外部代理；
  /// - 同 IP/域名 + 端口静默覆盖（新备注为空时保留原备注）；
  /// - 同一台 Qing 桌面端（同 desktopId）换 IP 时原地更新地址；
  /// - 探测失败时询问是否仍强制保存。
  Future<void> _connectAndSave(
    String rawInput, {
    String fallbackName = '',
    bool fromDiscovery = false,
    bool fromQr = false,
    String? targetProfileId,
  }) async {
    _addrFocus.unfocus();
    final l10n = LocaleController.currentL10n;
    final trimmed = rawInput.trim();
    if (trimmed.isEmpty) {
      _toast(l10n.collabErrInvalidAddr, isError: true);
      return;
    }

    var proto = (fromDiscovery || fromQr) ? 'http' : _proto;
    final lower = trimmed.toLowerCase();
    if (lower.startsWith('socks5://') || lower.startsWith('socks5h://')) {
      proto = 'socks5';
      if (_proto != 'socks5') {
        setState(() {
          _proto = 'socks5';
          _showMoreOptions = true;
        });
      }
    }

    final normAddr = normalizeProxyAddrKey(trimmed);
    final customAlias = (fromDiscovery || fromQr) ? '' : _nameCtrl.text.trim();
    final username = (fromDiscovery || fromQr) ? '' : _userCtrl.text.trim();
    final password = (fromDiscovery || fromQr) ? '' : _passCtrl.text;
    final hasExplicitAuth = username.isNotEmpty || password.isNotEmpty;
    final hasPort = _hasExplicitPort(normAddr);

    if ((proto == 'socks5' || hasExplicitAuth) && !hasPort) {
      setState(() {
        _testOk = false;
        _testMessage = l10n.collabErrNeedPort;
      });
      return;
    }

    setState(() {
      _testing = true;
      _testMessage = null;
    });

    try {
      final probe = await widget.ctrl.probeTarget(
        rawAddr: trimmed,
        proxyType: proto,
        username: username,
        password: password,
        timeoutMs: 2400,
      );
      if (!mounted) return;

      if (probe.ok && probe.isQing) {
        final proxyAddr =
            probe.proxyAddr.isNotEmpty ? probe.proxyAddr : normAddr;
        final controlAddr = probe.controlAddr;
        final defaultName = probe.defaultName.isNotEmpty
            ? probe.defaultName
            : (fallbackName.trim().isNotEmpty
                ? fallbackName.trim()
                : proxyAddr);

        _addrCtrl.text = proxyAddr;
        final saved = await widget.ctrl.upsertDesktop(
          id: targetProfileId,
          proxyAddr: proxyAddr,
          controlAddr: controlAddr,
          defaultName: defaultName,
          customName: customAlias.isNotEmpty ? customAlias : null,
          desktopId: probe.desktopId,
          caSha256: probe.caSha256,
          caHashFile: probe.caHashFile,
          kind: 'qing',
          setActive: true,
          switchMode: true,
        );
        if (!mounted) return;

        widget.ctrl.setCollabPreflightSnapshot(
          state: probe.capturing
              ? CollabPreflightState.ready
              : CollabPreflightState.desktopStopped,
        );
        _clearOptionalInputs();

        var certNote = '';
        if (controlAddr.isNotEmpty) {
          final trackAutoCert = !CertProgressController.instance.isRunning;
          if (trackAutoCert) {
            // 仅在原生真正进入模块热写入阶段（收到事件流）或写入失败时才显现浮窗；
            // 无 Root、未装模块或证书已存在时保持静默。
            CertProgressController.instance.start(
              opType: 'hot_update',
              stage: 'check_root',
              progress: 0.08,
              waitForReveal: true,
              listenProgressStream: true,
            );
          }
          try {
            final certRes = await NativeBridge.installDesktopCert(
              desktopId: saved?.id ?? '',
              controlAddr: controlAddr,
              desktopName: saved?.displayName ?? defaultName,
              method: 'auto_module',
            );
            final errCode = ((certRes['errorCode'] as String?) ?? '').trim();
            final errMsg = ((certRes['error'] as String?) ?? '').trim();
            if (certRes['autoInstalled'] == true) {
              final already = certRes['alreadyInstalled'] == true;
              certNote = already
                  ? l10n.collabCaActiveNote
                  : l10n.collabCaAutoAddedNote;
              if (trackAutoCert) {
                if (already) {
                  CertProgressController.instance.dismiss();
                } else {
                  CertProgressController.instance.finish(
                    ok: true,
                    message: (certRes['message'] as String?) ??
                        l10n.collabCaAutoAddedNote,
                  );
                }
              }
            } else if (errCode.isNotEmpty || errMsg.isNotEmpty) {
              certNote = l10n.collabCaNeedInstallNote;
              if (trackAutoCert) {
                CertProgressController.instance.finish(
                  ok: false,
                  error: resolveCertError(
                    l10n,
                    certRes,
                    fallbackOpType: 'hot_update',
                  ),
                );
              }
            } else {
              if (certRes['needsManualInstall'] == true) {
                certNote = l10n.collabCaNeedInstallNote;
              }
              if (trackAutoCert) {
                CertProgressController.instance.dismiss();
              }
            }
          } catch (e) {
            if (trackAutoCert) {
              CertProgressController.instance.finish(
                ok: false,
                error: resolveCertError(
                  l10n,
                  {'error': '$e'},
                  fallbackOpType: 'hot_update',
                ),
              );
            }
          }
          await _syncAppsNow(controlAddr, silent: true);
        }
        if (!mounted) return;

        final displayName = saved?.displayName ?? defaultName;
        final capHint = probe.capturing
            ? l10n.collabDeskCapturing
            : l10n.collabDeskStoppedHint;
        setState(() {
          _testOk = true;
          _testMessage =
              l10n.collabConnectedDeskMsg(displayName, capHint, certNote);
        });
        _toast(l10n.collabSavedSwitchToast(displayName));
        return;
      }

      if (probe.ok && !probe.isQing) {
        final proxyAddr =
            probe.proxyAddr.isNotEmpty ? probe.proxyAddr : normAddr;
        final saved = await widget.ctrl.upsertDesktop(
          proxyAddr: proxyAddr,
          controlAddr: '',
          defaultName: proxyAddr,
          customName: customAlias.isNotEmpty ? customAlias : null,
          kind: 'generic',
          proxyType: proto,
          username: username,
          password: password.isNotEmpty ? password : null,
          clearPassword: password.isEmpty,
          setActive: true,
          switchMode: true,
        );
        if (!mounted) return;

        widget.ctrl.setCollabPreflightSnapshot(
          state: CollabPreflightState.ready,
          latencyMs: probe.latencyMs,
        );
        _addrCtrl.text = proxyAddr;
        _clearOptionalInputs();

        final displayName = saved?.displayName ?? proxyAddr;
        final protoLabel = proto.toUpperCase();
        setState(() {
          _testOk = true;
          _testMessage = l10n.collabSavedExtProbeOk(
            '${probe.latencyMs ?? 0}',
            displayName,
            protoLabel,
            proxyAddr,
          );
        });
        _toast(l10n.collabSavedSwitchToast(displayName));
        return;
      }

      // 探测失败
      final errText =
          probe.error.isNotEmpty ? probe.error : l10n.commonNoResponse;
      if (fromDiscovery) {
        _removeDiscoveredEndpoint(normAddr);
        final labelName =
            fallbackName.trim().isNotEmpty ? fallbackName.trim() : normAddr;
        final msg = l10n.collabDiscOfflineRemoved(labelName, normAddr);
        setState(() {
          _testOk = false;
          _testMessage = msg;
        });
        _toast(msg, isError: true);
        return;
      }

      if (!hasPort) {
        setState(() {
          _testOk = false;
          _testMessage = l10n.collabErrNeedPort;
        });
        return;
      }

      setState(() => _testing = false);
      final forceSave = await _confirmSaveDespiteProbeFailure(normAddr, errText);
      if (!mounted) return;
      if (!forceSave) {
        setState(() {
          _testOk = false;
          _testMessage = errText;
        });
        return;
      }
      setState(() => _testing = true);

      final saved = await widget.ctrl.upsertDesktop(
        proxyAddr: normAddr,
        controlAddr: '',
        defaultName: normAddr,
        customName: customAlias.isNotEmpty ? customAlias : null,
        kind: 'generic',
        proxyType: proto,
        username: username,
        password: password.isNotEmpty ? password : null,
        clearPassword: password.isEmpty,
        setActive: true,
        switchMode: true,
      );
      if (!mounted) return;

      widget.ctrl.setCollabPreflightSnapshot(
        state: CollabPreflightState.unreachable,
        message: errText,
      );
      _addrCtrl.text = normAddr;
      _clearOptionalInputs();

      final displayName = saved?.displayName ?? normAddr;
      setState(() {
        _testOk = true;
        _testMessage = l10n.collabSavedExtOffline(
          displayName,
          proto.toUpperCase(),
          normAddr,
        );
      });
      _toast(l10n.collabSavedSwitchToast(displayName));
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _testOk = false;
        _testMessage = '${l10n.commonSaveFailedPlain}: $e';
      });
    } finally {
      if (mounted) setState(() => _testing = false);
    }
  }

  void _clearOptionalInputs() {
    _nameCtrl.clear();
    _userCtrl.clear();
    _passCtrl.clear();
  }

  /// 统一编辑弹窗：修改地址、备注、协议或账号密码；保存时自动识别 Qing / 外部代理并按地址去重覆盖。
  Future<void> _editTargetDialog(DesktopProfile target) async {
    final aliasCtrl = TextEditingController(text: target.customName);
    final addrCtrl = TextEditingController(text: target.proxyAddr);
    final userCtrl = TextEditingController(text: target.username);
    final passCtrl = TextEditingController();
    var proto = target.normalizedProxyType;
    var clearPass = false;
    var obscure = true;
    String? addrErr;

    final form = await showQingDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlgState) {
          final l10n = AppLocalizations.of(ctx)!;
          return AlertDialog(
            title: Text(l10n.collabEditTargetTitle),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  TextField(
                    controller: addrCtrl,
                    decoration: InputDecoration(
                      labelText: l10n.collabAddrLabel,
                      hintText: l10n.collabAddrHint,
                      errorText: addrErr,
                      isDense: true,
                      border: const OutlineInputBorder(),
                    ),
                    onChanged: (_) {
                      if (addrErr != null) setDlgState(() => addrErr = null);
                    },
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: aliasCtrl,
                    decoration: InputDecoration(
                      labelText: l10n.collabCustomNameLabel,
                      hintText: l10n.collabCustomNameHint,
                      isDense: true,
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  QingSegmentedTabs<String>(
                    items: const [
                      ('http', 'HTTP'),
                      ('socks5', 'SOCKS5'),
                    ],
                    selected: proto,
                    onChanged: (v) => setDlgState(() => proto = v),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: userCtrl,
                    decoration: InputDecoration(
                      labelText: l10n.collabUsernameLabel,
                      hintText: l10n.collabUsernameHint,
                      isDense: true,
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: passCtrl,
                    obscureText: obscure,
                    enabled: !clearPass,
                    decoration: InputDecoration(
                      labelText: l10n.collabPasswordLabel,
                      hintText: target.hasPassword
                          ? l10n.collabPasswordKeepHint
                          : l10n.collabPasswordHint,
                      isDense: true,
                      border: const OutlineInputBorder(),
                      suffixIcon: IconButton(
                        icon: Icon(
                          obscure
                              ? Icons.visibility_outlined
                              : Icons.visibility_off_outlined,
                          size: 18,
                        ),
                        onPressed: () =>
                            setDlgState(() => obscure = !obscure),
                      ),
                    ),
                  ),
                  if (target.hasPassword) ...[
                    const SizedBox(height: 4),
                    CheckboxListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      controlAffinity: ListTileControlAffinity.leading,
                      title: Text(
                        l10n.collabClearPassword,
                        style: const TextStyle(fontSize: 13),
                      ),
                      value: clearPass,
                      onChanged: (v) => setDlgState(() {
                        clearPass = v == true;
                        if (clearPass) passCtrl.clear();
                      }),
                    ),
                  ],
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: Text(l10n.commonCancel),
              ),
              FilledButton(
                onPressed: () {
                  final norm = normalizeProxyAddrKey(addrCtrl.text);
                  if (!_hasExplicitPort(norm)) {
                    setDlgState(() => addrErr = l10n.collabErrNeedPort);
                    return;
                  }
                  Navigator.pop(ctx, {
                    'proxyAddr': norm,
                    'proxyType': proto,
                    'customName': aliasCtrl.text.trim(),
                    'username': userCtrl.text.trim(),
                    'password': passCtrl.text,
                    'clearPassword': clearPass,
                  });
                },
                child: Text(l10n.commonSave),
              ),
            ],
          );
        },
      ),
    );
    aliasCtrl.dispose();
    addrCtrl.dispose();
    userCtrl.dispose();
    passCtrl.dispose();
    if (form == null || !mounted) return;

    final nextAddr = form['proxyAddr'] as String;
    final nextProto = form['proxyType'] as String;
    final nextCustom = form['customName'] as String;
    final nextUser = form['username'] as String;
    final nextPass = form['password'] as String;
    final nextClearPass = form['clearPassword'] == true;
    final isActive = widget.ctrl.prefs.activeDesktopId == target.id;
    final l10n = LocaleController.currentL10n;

    setState(() => _testing = true);
    try {
      final probe = await widget.ctrl.probeTarget(
        rawAddr: nextAddr,
        proxyType: nextProto,
        username: nextUser,
        password: nextPass,
        profileId: target.id,
        hasStoredPassword: target.hasPassword,
        clearPassword: nextClearPass,
        timeoutMs: 2400,
      );
      if (!mounted) return;

      if (!probe.ok) {
        final err =
            probe.error.isNotEmpty ? probe.error : l10n.commonNoResponse;
        setState(() => _testing = false);
        final forceSave = await _confirmSaveDespiteProbeFailure(nextAddr, err);
        if (!mounted || !forceSave) return;
        setState(() => _testing = true);
      }

      final isQing = probe.ok && probe.isQing;
      final saved = await widget.ctrl.upsertDesktop(
        id: target.id,
        proxyAddr: isQing && probe.proxyAddr.isNotEmpty
            ? probe.proxyAddr
            : nextAddr,
        controlAddr: isQing ? probe.controlAddr : '',
        defaultName: isQing && probe.defaultName.isNotEmpty
            ? probe.defaultName
            : (target.defaultName.isNotEmpty &&
                    normalizeProxyAddrKey(target.proxyAddr) == nextAddr
                ? target.defaultName
                : nextAddr),
        customName: nextCustom,
        desktopId: isQing ? probe.desktopId : '',
        caSha256: isQing ? probe.caSha256 : '',
        caHashFile: isQing ? probe.caHashFile : '',
        kind: isQing ? 'qing' : 'generic',
        proxyType: isQing ? 'http' : nextProto,
        username: isQing ? '' : nextUser,
        password: (!isQing && nextPass.isNotEmpty) ? nextPass : null,
        clearPassword: isQing || nextClearPass,
        setActive: isActive,
        switchMode: widget.ctrl.prefs.mode == 'collaborative',
      );
      if (!mounted) return;

      if (isActive) {
        _addrCtrl.text = saved?.proxyAddr ?? nextAddr;
        widget.ctrl.setCollabPreflightSnapshot(
          state: !probe.ok
              ? CollabPreflightState.unreachable
              : (probe.isQing
                  ? (probe.capturing
                      ? CollabPreflightState.ready
                      : CollabPreflightState.desktopStopped)
                  : CollabPreflightState.ready),
          message: probe.ok ? '' : probe.error,
          latencyMs: probe.latencyMs,
        );
      }
      _toast(l10n.collabTargetUpdatedToast(saved?.displayName ?? nextAddr));
    } finally {
      if (mounted) setState(() => _testing = false);
    }
  }

  Future<void> _switchTarget(DesktopProfile target) async {
    setState(() => _testing = true);
    try {
      final err = await widget.ctrl.selectDesktop(target.id, switchMode: true);
      if (!mounted) return;
      if (err != null) {
        _toast(err, isError: true);
      } else {
        _addrCtrl.text = target.proxyAddr;
        _toast(
          LocaleController.currentL10n.collabSwitchedTarget(target.displayName),
        );
        if (target.isQingDesktop && target.effectiveControlAddr.isNotEmpty) {
          unawaited(_syncAppsNow(target.effectiveControlAddr, silent: true));
        }
      }
    } finally {
      if (mounted) setState(() => _testing = false);
    }
  }

  Future<void> _deleteTargetConfirm(DesktopProfile target) async {
    final l10n = AppLocalizations.of(context)!;
    final ok = await showDangerConfirmDialog(
      context,
      title: l10n.collabRemoveTitle,
      message: l10n.collabRemoveMsg(target.displayName, target.proxyAddr),
      confirmLabel: l10n.collabRemoveBtn,
    );
    if (!ok || !mounted) return;
    try {
      final deleted = await widget.ctrl.deleteDesktop(target.id);
      if (!mounted) return;
      _addrCtrl.text = widget.ctrl.prefs.collabAddr;
      _toast(
        deleted
            ? LocaleController.currentL10n.collabRemovedOk(target.displayName)
            : LocaleController.currentL10n
                .collabRemovedFail(target.displayName),
      );
    } catch (e) {
      if (!mounted) return;
      _toast(LocaleController.currentL10n.collabRemoveErr('$e'), isError: true);
    }
  }

  Future<void> _syncAppsNow(
    String addr, {
    bool silent = false,
    bool force = false,
  }) async {
    if (addr.trim().isEmpty) return;
    setState(() => _syncing = true);
    try {
      final res = await NativeBridge.syncAppInfo(addr: addr, force: force);
      if (!mounted) return;
      if (!silent) {
        if (res['ok'] == true) {
          final already = res['alreadySynced'] == true;
          final pushed = res['pushed'] ?? res['count'] ?? 0;
          final icons = res['icons'] ?? 0;
          _toast(
            already
                ? LocaleController.currentL10n
                    .collabAppsUpToDate('${res['count'] ?? 0}')
                : LocaleController.currentL10n
                    .collabAppsSynced('$pushed', '$icons'),
          );
        } else {
          _toast(
            LocaleController.currentL10n
                .collabPushFail('${res['error'] ?? ""}'),
            isError: true,
          );
        }
      }
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  Future<void> _scanQr() async {
    _addrFocus.unfocus();
    final scanned = await Navigator.of(context).push<String>(
      qingPageRoute(const QrScanPage()),
    );
    if (scanned == null || scanned.trim().isEmpty) return;
    await _connectAndSave(scanned, fromQr: true);
  }

  void _toast(String msg, {bool isError = false}) {
    if (!mounted) return;
    showQingToast(context, msg, isError: isError);
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.ctrl.statusVersion,
      builder: (context, _) {
        final theme = Theme.of(context);
        final accent = theme.colorScheme.primary;
        final l10n = AppLocalizations.of(context)!;
        final prefs = widget.ctrl.prefs;
        final targets = widget.ctrl.savedTargets;
        final activeId = prefs.activeDesktopId;
        final isCollabMode = prefs.mode == 'collaborative';
        final paired = prefs.collabAddr.isNotEmpty;
        final groupedDiscovered = groupDiscoveredDesktops(_discovered, targets);

        return Scaffold(
          appBar: AppBar(
            title: Text(l10n.collabTitle),
            actions: [
              IconButton(
                tooltip: l10n.collabRefreshLanTip,
                onPressed: _discovering ? null : () => _discover(isAuto: false),
                icon: _discovering
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.refresh_rounded),
              ),
            ],
          ),
          body: ListView(
            padding: const EdgeInsets.fromLTRB(14, 12, 14, 108),
            children: [
              // 1. 统一添加 / 连接入口（扫码 + 单一地址框 + 可折叠高级项）
              _buildUnifiedAddCard(theme: theme, accent: accent, l10n: l10n),

              // 2. 平铺单层「已保存目标」列表
              if (targets.isNotEmpty) ...[
                const SizedBox(height: 14),
                Text(
                  l10n.collabSavedTargetsCount(targets.length),
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 8),
                ...targets.map(
                  (t) => Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _buildTargetCard(
                      theme: theme,
                      accent: accent,
                      l10n: l10n,
                      target: t,
                      isActive: t.id == activeId,
                      isCollabMode: isCollabMode,
                    ),
                  ),
                ),
              ],

              // 3. 局域网自动发现
              const SizedBox(height: 14),
              Row(
                children: [
                  Text(
                    l10n.collabLanDiscoveryTitle,
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const Spacer(),
                  TextButton(
                    onPressed:
                        _discovering ? null : () => _discover(isAuto: false),
                    child: Text(
                      _discovering ? l10n.collabSearching : l10n.collabRescan,
                    ),
                  ),
                ],
              ),
              if (groupedDiscovered.isEmpty)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Text(
                      _discovering
                          ? l10n.collabBroadcastingHint
                          : l10n.collabNoLanFound,
                      style: TextStyle(
                        fontSize: 12.5,
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ),
                )
              else
                ...groupedDiscovered.map(
                  (g) => Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _buildDiscoveredCard(
                      theme: theme,
                      accent: accent,
                      l10n: l10n,
                      g: g,
                    ),
                  ),
                ),

              // 4. 当前协同操作
              if (paired) ...[
                const SizedBox(height: 14),
                Text(
                  l10n.collabCurrentActionsSec,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 8),
                Card(
                  child: Column(
                    children: [
                      if (prefs.activeDesktop?.isQingDesktop ?? false) ...[
                        ListTile(
                          leading: const Icon(Icons.sync_rounded),
                          title: Text(
                            l10n.collabResyncAppsTitle(
                              prefs.activeDesktopDisplayName,
                            ),
                          ),
                          subtitle: Text(l10n.collabResyncAppsSub),
                          trailing: _syncing
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child:
                                      CircularProgressIndicator(strokeWidth: 2),
                                )
                              : const Icon(Icons.chevron_right_rounded),
                          onTap: _syncing
                              ? null
                              : () => _syncAppsNow(
                                    prefs.effectiveCollabControlAddr,
                                    force: true,
                                  ),
                        ),
                        const Divider(height: 1),
                      ],
                      ListTile(
                        leading: const Icon(Icons.swap_horiz_rounded),
                        title: Text(
                          isCollabMode
                              ? l10n.collabToggleCollabOn
                              : l10n.collabToggleCollabOff,
                        ),
                        subtitle: Text(l10n.collabToggleCollabSub),
                        onTap: () async {
                          final next = isCollabMode
                              ? 'standalone'
                              : 'collaborative';
                          await widget.ctrl.updatePrefs({'mode': next});
                          if (!mounted) return;
                          _toast(
                            next == 'collaborative'
                                ? LocaleController.currentL10n
                                    .collabSwitchedCollab
                                : LocaleController.currentL10n
                                    .collabSwitchedStandalone,
                          );
                        },
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        );
      },
    );
  }

  Widget _buildUnifiedAddCard({
    required ThemeData theme,
    required Color accent,
    required AppLocalizations l10n,
  }) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              l10n.collabAddTargetTitle,
              style: const TextStyle(
                fontSize: 15.5,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              l10n.collabUnifiedDesc,
              style: TextStyle(
                fontSize: 12.5,
                height: 1.45,
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                style: FilledButton.styleFrom(
                  backgroundColor: accent,
                  foregroundColor: inkOnAccent(accent),
                  padding: const EdgeInsets.symmetric(vertical: 12),
                ),
                onPressed: _testing ? null : _scanQr,
                icon: const Icon(Icons.qr_code_scanner_rounded),
                label: Text(
                  l10n.collabScanQrBtn,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _addrCtrl,
                    focusNode: _addrFocus,
                    textInputAction: TextInputAction.go,
                    onSubmitted: (_) {
                      if (!_testing) _connectAndSave(_addrCtrl.text);
                    },
                    decoration: InputDecoration(
                      labelText: l10n.collabAddrLabel,
                      hintText: l10n.collabAddrHint,
                      isDense: true,
                      border: const OutlineInputBorder(),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton.tonal(
                  onPressed:
                      _testing ? null : () => _connectAndSave(_addrCtrl.text),
                  child: _testing
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Text(l10n.collabConnectSaveBtn),
                ),
              ],
            ),
            const SizedBox(height: 8),
            InkWell(
              borderRadius: BorderRadius.circular(8),
              onTap: () => setState(() => _showMoreOptions = !_showMoreOptions),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      _showMoreOptions
                          ? Icons.expand_less_rounded
                          : Icons.expand_more_rounded,
                      size: 18,
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      l10n.collabMoreOptions,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (_showMoreOptions) ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  Text(
                    l10n.collabProtoLabel,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: QingSegmentedTabs<String>(
                      items: const [
                        ('http', 'HTTP'),
                        ('socks5', 'SOCKS5'),
                      ],
                      selected: _proto,
                      onChanged: _testing
                          ? (_) {}
                          : (v) => setState(() => _proto = v),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _userCtrl,
                      decoration: InputDecoration(
                        labelText: l10n.collabUsernameLabel,
                        hintText: l10n.collabUsernameHint,
                        isDense: true,
                        border: const OutlineInputBorder(),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: TextField(
                      controller: _passCtrl,
                      obscureText: _passObscure,
                      decoration: InputDecoration(
                        labelText: l10n.collabPasswordLabel,
                        hintText: l10n.collabPasswordHint,
                        isDense: true,
                        border: const OutlineInputBorder(),
                        suffixIcon: IconButton(
                          icon: Icon(
                            _passObscure
                                ? Icons.visibility_outlined
                                : Icons.visibility_off_outlined,
                            size: 18,
                          ),
                          onPressed: () =>
                              setState(() => _passObscure = !_passObscure),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _nameCtrl,
                decoration: InputDecoration(
                  labelText: l10n.collabNoteNameLabel,
                  hintText: l10n.collabNoteNameHint,
                  isDense: true,
                  border: const OutlineInputBorder(),
                ),
              ),
            ],
            if (_testMessage != null) ...[
              const SizedBox(height: 10),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: (_testOk
                          ? const Color(0xFF16A34A)
                          : const Color(0xFFDC2626))
                      .withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  _testMessage!,
                  style: TextStyle(
                    fontSize: 12.5,
                    height: 1.4,
                    color: _testOk
                        ? const Color(0xFF16A34A)
                        : const Color(0xFFDC2626),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildTargetCard({
    required ThemeData theme,
    required Color accent,
    required AppLocalizations l10n,
    required DesktopProfile target,
    required bool isActive,
    required bool isCollabMode,
  }) {
    final highlighted = isActive && isCollabMode;
    final subParts = <String>[
      target.proxyAddr,
      if (target.customName.isNotEmpty &&
          target.defaultName.isNotEmpty &&
          target.customName != target.defaultName &&
          normalizeProxyAddrKey(target.defaultName) !=
              normalizeProxyAddrKey(target.proxyAddr))
        l10n.collabOrigName(target.defaultName),
      if (!target.isQingDesktop && target.username.isNotEmpty) target.username,
    ];

    return Card(
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: highlighted
            ? BorderSide(color: accent.withValues(alpha: 0.78), width: 1.35)
            : BorderSide(
                color: theme.colorScheme.outlineVariant.withValues(alpha: 0.5),
              ),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: _testing ? null : () => _switchTarget(target),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
          child: Row(
            children: [
              Icon(
                highlighted
                    ? Icons.check_circle_rounded
                    : (target.isQingDesktop
                        ? Icons.desktop_windows_rounded
                        : Icons.lan_outlined),
                size: 20,
                color: highlighted
                    ? accent
                    : theme.colorScheme.onSurfaceVariant,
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
                          target.displayName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 14.5,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        _TargetBadge(
                          text: target.isQingDesktop
                              ? l10n.collabTagQingDesktop
                              : '${l10n.collabTagExtProxy} · ${target.normalizedProxyType.toUpperCase()}',
                          color: target.isQingDesktop
                              ? readableAccentText(accent, theme.brightness)
                              : const Color(0xFF0284C7),
                        ),
                        if (target.hasAuth)
                          _TargetBadge(
                            text: l10n.collabAuthTag,
                            color: const Color(0xFF16A34A),
                          ),
                        if (highlighted)
                          _TargetBadge(
                            text: l10n.collabActiveTag,
                            color: readableAccentText(accent, theme.brightness),
                          ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      subParts.join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12,
                        fontFamily: 'monospace',
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: l10n.collabEditTargetTitle,
                visualDensity: VisualDensity.compact,
                constraints: const BoxConstraints(minWidth: 34, minHeight: 34),
                padding: EdgeInsets.zero,
                icon: const Icon(Icons.edit_outlined, size: 19),
                onPressed: _testing ? null : () => _editTargetDialog(target),
              ),
              IconButton(
                tooltip: l10n.collabRemoveDesktopTip,
                visualDensity: VisualDensity.compact,
                constraints: const BoxConstraints(minWidth: 34, minHeight: 34),
                padding: EdgeInsets.zero,
                icon: const Icon(Icons.delete_outline_rounded, size: 19),
                onPressed: _testing ? null : () => _deleteTargetConfirm(target),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildDiscoveredCard({
    required ThemeData theme,
    required Color accent,
    required AppLocalizations l10n,
    required GroupedDiscoveredDesktop g,
  }) {
    final preferred = g.endpoints.firstWhere(
      (e) =>
          normalizeProxyAddrKey(e.raw.address) ==
          normalizeProxyAddrKey(_selectedDiscAddr[g.groupKey] ?? ''),
      orElse: () => g.endpoints.firstWhere(
        (e) => e.state == DiscoveredEndpointState.newIp,
        orElse: () => g.endpoints.firstWhere(
          (e) => e.state == DiscoveredEndpointState.newPort,
          orElse: () => g.endpoints.first,
        ),
      ),
    );
    final isCurrentSel = preferred.state == DiscoveredEndpointState.current;
    final hasNewAddr = g.hasNewIp || g.hasNewPort;
    final badgeColor =
        hasNewAddr ? const Color(0xFFD97706) : const Color(0xFF16A34A);
    final actionLabel = !g.isPaired
        ? l10n.collabConnectBtn
        : (isCurrentSel
            ? l10n.collabEpReprobeBtn
            : l10n.collabEpUpdateSwitchBtn);

    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.computer_rounded, color: accent, size: 20),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    g.displayName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 14.5,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                if (g.isPaired) ...[
                  const SizedBox(width: 6),
                  _TargetBadge(
                    text: hasNewAddr
                        ? l10n.collabDiscTagIpChanged
                        : l10n.collabDiscTagSaved,
                    color: badgeColor,
                  ),
                ],
              ],
            ),
            const SizedBox(height: 4),
            Text(
              [
                if (g.matchedTarget != null &&
                    g.name.isNotEmpty &&
                    g.name != g.displayName)
                  l10n.collabOrigName(g.name),
                g.capturing ? l10n.collabDiscStateRun : l10n.collabDiscStateIdle,
                if (g.endpoints.length == 1) preferred.raw.address,
              ].join(' · '),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12,
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
            if (g.endpoints.length > 1) ...[
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: g.endpoints.map((item) {
                  final isSel = normalizeProxyAddrKey(item.raw.address) ==
                      normalizeProxyAddrKey(preferred.raw.address);
                  return ChoiceChip(
                    label: Text(
                      item.raw.address,
                      style: const TextStyle(
                        fontSize: 11.5,
                        fontFamily: 'monospace',
                      ),
                    ),
                    selected: isSel,
                    visualDensity: VisualDensity.compact,
                    onSelected: _testing
                        ? null
                        : (_) => setState(() {
                              _selectedDiscAddr[g.groupKey] = item.raw.address;
                            }),
                  );
                }).toList(),
              ),
            ],
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerRight,
              child: FilledButton.tonal(
                onPressed: _testing
                    ? null
                    : () => _connectAndSave(
                          'http://${preferred.raw.address}/?ui=${preferred.raw.uiPort}',
                          fallbackName: g.displayName,
                          fromDiscovery: true,
                          targetProfileId: g.matchedTarget?.id,
                        ),
                child: Text(actionLabel),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _TargetBadge extends StatelessWidget {
  final String text;
  final Color color;

  const _TargetBadge({required this.text, required this.color});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w700,
          color: color,
        ),
      ),
    );
  }
}
