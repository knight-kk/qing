import 'dart:async';
import 'package:flutter/material.dart';
import '../core/native_bridge.dart';
import '../l10n/generated/app_localizations.dart';
import '../state/capture_controller.dart';
import '../state/locale_controller.dart';
import '../theme/qing_motion.dart';
import '../theme/qing_theme.dart';
import 'qing_ui_kit.dart';
import 'target_presence_widgets.dart';

/// 弹出扁平的「切换连接目标」BottomSheet（供抓包页协同态快速切换已保存目标）。
Future<void> showCollabTargetPickerSheet(
  BuildContext context,
  CaptureController ctrl, {
  void Function(String msg)? onToast,
}) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => _CollabTargetPickerSheetBody(
      ctrl: ctrl,
      onToast: onToast ??
          (msg) {
            if (!context.mounted) return;
            showQingToast(context, msg);
          },
    ),
  );
}

class _CollabTargetPickerSheetBody extends StatefulWidget {
  final CaptureController ctrl;
  final void Function(String msg) onToast;

  const _CollabTargetPickerSheetBody({
    required this.ctrl,
    required this.onToast,
  });

  @override
  State<_CollabTargetPickerSheetBody> createState() =>
      _CollabTargetPickerSheetBodyState();
}

class _CollabTargetPickerSheetBodyState
    extends State<_CollabTargetPickerSheetBody> {
  late final Listenable _listenable;
  bool _switching = false;
  String? _errorMsg;

  @override
  void initState() {
    super.initState();
    _listenable = Listenable.merge([
      widget.ctrl.statusVersion,
      widget.ctrl.targetPresenceVersion,
    ]);
    unawaited(widget.ctrl.probeSavedTargets(force: false));
  }

  Future<void> _selectTarget(DesktopProfile target) async {
    if (_switching) return;
    setState(() {
      _switching = true;
      _errorMsg = null;
    });
    final err = await widget.ctrl.selectDesktop(
      target.id,
      switchMode: true,
    );
    if (!mounted) return;
    setState(() => _switching = false);
    if (err != null) {
      setState(() => _errorMsg = err);
      return;
    }
    widget.onToast(
      LocaleController.currentL10n.collabSwitchedTarget(target.displayName),
    );
    Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = theme.colorScheme.primary;
    final l10n = AppLocalizations.of(context)!;

    return ListenableBuilder(
      listenable: _listenable,
      builder: (ctx, _) {
        final targets = widget.ctrl.savedTargets;
        final activeId = widget.ctrl.prefs.activeDesktopId;
        final isCollabMode = widget.ctrl.prefs.mode == 'collaborative';
        final probing = widget.ctrl.isProbingAnyTarget;
        final cardBg = theme.cardTheme.color ?? theme.colorScheme.surface;

        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.of(context).size.height * 0.72,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(18, 2, 10, 10),
                  child: Row(
                    children: [
                      Text(
                        l10n.collabPickerTitle,
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        '(${targets.length})',
                        style: TextStyle(
                          fontSize: 13.5,
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                      const Spacer(),
                      if (targets.isNotEmpty)
                        IconButton(
                          tooltip: l10n.collabRefreshStatusTip,
                          visualDensity: VisualDensity.compact,
                          onPressed: probing
                              ? null
                              : () =>
                                  widget.ctrl.probeSavedTargets(force: true),
                          icon: probing
                              ? const SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Icon(Icons.refresh_rounded, size: 20),
                        ),
                    ],
                  ),
                ),
                if (_errorMsg != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                    child: Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 8,
                      ),
                      decoration: BoxDecoration(
                        color: const Color(0xFFDC2626).withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        _errorMsg!,
                        style: const TextStyle(
                          fontSize: 12,
                          color: Color(0xFFDC2626),
                        ),
                      ),
                    ),
                  ),
                Flexible(
                  child: ListView.separated(
                    shrinkWrap: true,
                    padding: const EdgeInsets.fromLTRB(12, 0, 12, 16),
                    itemCount: targets.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 8),
                    itemBuilder: (_, i) {
                      final t = targets[i];
                      final isSelected = t.id == activeId && isCollabMode;
                      final snap = widget.ctrl.presenceForTarget(t);
                      final isOffline =
                          snap.state == TargetPresenceState.offline;
                      final rowOpacity =
                          isOffline ? (isSelected ? 0.88 : 0.68) : 1.0;

                      return Card(
                        margin: EdgeInsets.zero,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                          side: isSelected
                              ? BorderSide(
                                  color: accent.withValues(alpha: 0.72),
                                  width: 1.25,
                                )
                              : BorderSide(
                                  color: theme.colorScheme.outlineVariant
                                      .withValues(alpha: 0.55),
                                ),
                        ),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(14),
                          onTap: _switching ? null : () => _selectTarget(t),
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
                            child: Row(
                              children: [
                                AnimatedOpacity(
                                  duration: QingMotion.durationOf(
                                    ctx,
                                    QingMotion.fast,
                                  ),
                                  opacity: rowOpacity,
                                  child: TargetAvatarWithPresence(
                                    target: t,
                                    state: snap.state,
                                    isSelected: isSelected,
                                    surfaceColor: cardBg,
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: AnimatedOpacity(
                                    duration: QingMotion.durationOf(
                                      ctx,
                                      QingMotion.fast,
                                    ),
                                    opacity: rowOpacity,
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Wrap(
                                          spacing: 6,
                                          runSpacing: 4,
                                          crossAxisAlignment:
                                              WrapCrossAlignment.center,
                                          children: [
                                            Text(
                                              t.displayName,
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: const TextStyle(
                                                fontSize: 14.5,
                                                fontWeight: FontWeight.w700,
                                              ),
                                            ),
                                            _SheetTag(
                                              text: t.isQingDesktop
                                                  ? l10n.collabTagQingDesktop
                                                  : t.normalizedProxyType
                                                      .toUpperCase(),
                                              color: t.isQingDesktop
                                                  ? readableAccentText(
                                                      accent, theme.brightness)
                                                  : const Color(0xFF0284C7),
                                            ),
                                            if (t.hasAuth)
                                              _SheetTag(
                                                text: l10n.collabAuthTag,
                                                color: const Color(0xFF16A34A),
                                              ),
                                            if (isSelected)
                                              _SheetTag(
                                                text: l10n.collabEpActiveBadge,
                                                color: readableAccentText(
                                                    accent, theme.brightness),
                                              ),
                                          ],
                                        ),
                                        const SizedBox(height: 4),
                                        Text(
                                          t.proxyAddr,
                                          style: TextStyle(
                                            fontSize: 12,
                                            fontFamily: 'monospace',
                                            color: theme
                                                .colorScheme.onSurfaceVariant,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Column(
                                  mainAxisSize: MainAxisSize.min,
                                  crossAxisAlignment: CrossAxisAlignment.end,
                                  children: [
                                    TargetPresencePill(snapshot: snap),
                                    if (isSelected) ...[
                                      const SizedBox(height: 4),
                                      Icon(
                                        Icons.check_circle_rounded,
                                        size: 16,
                                        color: accent,
                                      ),
                                    ],
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

class _SheetTag extends StatelessWidget {
  final String text;
  final Color color;

  const _SheetTag({required this.text, required this.color});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          color: color,
        ),
      ),
    );
  }
}
