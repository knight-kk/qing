import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../core/native_bridge.dart';
import '../l10n/generated/app_localizations.dart';
import '../state/capture_controller.dart';
import '../theme/qing_motion.dart';

/// Tailwind / Radix 语义色板（浅色保对比、深色提亮防刺眼）。
class TargetPresencePalette {
  const TargetPresencePalette._();

  static Color colorOf(TargetPresenceState state, Brightness brightness) {
    final dark = brightness == Brightness.dark;
    return switch (state) {
      TargetPresenceState.onlineCapturing =>
        dark ? const Color(0xFF4ADE80) : const Color(0xFF16A34A),
      TargetPresenceState.onlineStandby =>
        dark ? const Color(0xFFFBBF24) : const Color(0xFFD97706),
      TargetPresenceState.checking =>
        dark ? const Color(0xFF38BDF8) : const Color(0xFF0284C7),
      TargetPresenceState.offline || TargetPresenceState.unknown =>
        dark ? const Color(0xFF94A3B8) : const Color(0xFF64748B),
      TargetPresenceState.fault =>
        dark ? const Color(0xFFF87171) : const Color(0xFFDC2626),
    };
  }
}

/// 协同目标在线状态微型标志（形色双编码）：
/// - 在线抓包中 / 可达：实心翠绿圆点
/// - 在线未抓包（待机）：琥珀色半实心圆环
/// - 检测中 / 重连中：天空蓝微型旋转环
/// - 离线 / 未检测：冷灰空心圆环
/// - 抓包中故障断连：警示红实心圆点
class TargetPresenceIndicator extends StatelessWidget {
  final TargetPresenceState state;
  final double size;
  final Color? cutoutColor;

  const TargetPresenceIndicator({
    super.key,
    required this.state,
    this.size = 9,
    this.cutoutColor,
  });

  @override
  Widget build(BuildContext context) {
    final brightness = Theme.of(context).brightness;
    final color = TargetPresencePalette.colorOf(state, brightness);

    Widget glyph;
    switch (state) {
      case TargetPresenceState.checking:
        glyph = SizedBox(
          width: size,
          height: size,
          child: CircularProgressIndicator(
            strokeWidth: size <= 9 ? 1.5 : 1.7,
            color: color,
          ),
        );
      case TargetPresenceState.onlineStandby:
        glyph = CustomPaint(
          size: Size.square(size),
          painter: _StandbyHalfCirclePainter(color: color),
        );
      case TargetPresenceState.offline:
      case TargetPresenceState.unknown:
        glyph = Container(
          width: size,
          height: size,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: cutoutColor,
            border: Border.all(
              color: color,
              width: size <= 8 ? 1.4 : 1.6,
            ),
          ),
        );
      case TargetPresenceState.onlineCapturing:
      case TargetPresenceState.fault:
        glyph = AnimatedContainer(
          duration: QingMotion.durationOf(context, QingMotion.fast),
          curve: QingMotion.emphasizedDecel,
          width: size,
          height: size,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: color,
          ),
        );
    }

    if (cutoutColor == null) return glyph;
    return Container(
      padding: const EdgeInsets.all(1.5),
      decoration: BoxDecoration(
        color: cutoutColor,
        shape: BoxShape.circle,
      ),
      child: glyph,
    );
  }
}

class _StandbyHalfCirclePainter extends CustomPainter {
  final Color color;

  const _StandbyHalfCirclePainter({required this.color});

  @override
  void paint(Canvas canvas, Size size) {
    final strokeWidth = size.width <= 8 ? 1.3 : 1.5;
    final center = Offset(size.width / 2, size.height / 2);
    final radius = (size.shortestSide - strokeWidth) / 2;

    final fillPaint = Paint()
      ..color = color
      ..style = PaintingStyle.fill
      ..isAntiAlias = true;

    final rect = Rect.fromCircle(center: center, radius: radius);
    canvas.drawArc(rect, math.pi / 2, math.pi, true, fillPaint);

    final strokePaint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth
      ..isAntiAlias = true;
    canvas.drawCircle(center, radius, strokePaint);
  }

  @override
  bool shouldRepaint(_StandbyHalfCirclePainter oldDelegate) =>
      oldDelegate.color != color;
}

/// 左侧设备/代理图标，右下角叠加微型在线状态标志。
class TargetAvatarWithPresence extends StatelessWidget {
  final DesktopProfile target;
  final TargetPresenceState state;
  final bool isSelected;
  final Color? surfaceColor;

  const TargetAvatarWithPresence({
    super.key,
    required this.target,
    required this.state,
    this.isSelected = false,
    this.surfaceColor,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final accent = theme.colorScheme.primary;
    final cutout = surfaceColor ?? theme.colorScheme.surface;
    final iconBg = isSelected
        ? accent.withValues(alpha: 0.16)
        : theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.72);
    final iconColor =
        isSelected ? accent : theme.colorScheme.onSurfaceVariant;

    return SizedBox(
      width: 38,
      height: 38,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Positioned.fill(
            child: Container(
              decoration: BoxDecoration(
                color: iconBg,
                borderRadius: BorderRadius.circular(11),
              ),
              child: Icon(
                target.isQingDesktop
                    ? Icons.desktop_windows_rounded
                    : Icons.lan_outlined,
                size: 20,
                color: iconColor,
              ),
            ),
          ),
          Positioned(
            right: -2,
            bottom: -2,
            child: TargetPresenceIndicator(
              state: state,
              size: 9.5,
              cutoutColor: cutout,
            ),
          ),
        ],
      ),
    );
  }
}

/// 右侧轻底色在线状态胶囊（如「在线」「在线 · 12ms」「待机」「检测中」「离线」）。
class TargetPresencePill extends StatelessWidget {
  final TargetPresenceSnapshot snapshot;

  const TargetPresencePill({
    super.key,
    required this.snapshot,
  });

  String _label(AppLocalizations l10n) {
    return switch (snapshot.state) {
      TargetPresenceState.onlineCapturing =>
        (!snapshot.isQing && snapshot.latencyMs != null)
            ? l10n.collabStatusOnlineLatency('${snapshot.latencyMs}')
            : l10n.collabStatusOnline,
      TargetPresenceState.onlineStandby => l10n.collabStatusStandby,
      TargetPresenceState.checking => l10n.collabStatusChecking,
      TargetPresenceState.offline ||
      TargetPresenceState.unknown ||
      TargetPresenceState.fault =>
        l10n.collabStatusOffline,
    };
  }

  @override
  Widget build(BuildContext context) {
    final brightness = Theme.of(context).brightness;
    final isDark = brightness == Brightness.dark;
    final color = TargetPresencePalette.colorOf(snapshot.state, brightness);
    final l10n = AppLocalizations.of(context)!;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7.5, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: isDark ? 0.18 : 0.12),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(
          color: color.withValues(alpha: isDark ? 0.34 : 0.24),
          width: 0.8,
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          TargetPresenceIndicator(
            state: snapshot.state,
            size: 7.5,
          ),
          const SizedBox(width: 5),
          Text(
            _label(l10n),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w600,
              height: 1.15,
              color: color,
            ),
          ),
        ],
      ),
    );
  }
}
