import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../l10n/generated/app_localizations.dart';
import '../state/locale_controller.dart';

/// Unified error categories shared across desktop and mobile clients.
enum KernelErrorCategory {
  http,
  timeout,
  aborted,
  decode,
  transport,
  unconfigured,
}

/// Structured, sanitized API error carrying exact category, target ownership,
/// compact UI summary, full raw detail, and RFC 9457-style diagnostic JSON.
class KernelApiException implements Exception {
  final KernelErrorCategory category;
  final bool targetIsCollab;
  final String targetAddr;
  final String method;
  final String path;
  final int statusCode;
  final String detail;
  final String rawDetail;
  final Duration? timeout;
  final Object? cause;
  final DateTime timestamp;

  KernelApiException({
    required this.category,
    this.targetIsCollab = false,
    this.targetAddr = '',
    this.method = 'GET',
    this.path = '',
    this.statusCode = 0,
    this.detail = '',
    this.rawDetail = '',
    this.timeout,
    this.cause,
    DateTime? timestamp,
  }) : timestamp = (timestamp ?? DateTime.now()).toUtc();

  static final RegExp _sensitiveKeyRe = RegExp(
    r'^(authorization|proxy-authorization|x-qing-collab-token|cookie|set-cookie|token|access_?token|refresh_?token|api_?key|secret|password|passwd)$',
    caseSensitive: false,
  );

  static String sanitizePath(String raw) {
    return raw.replaceAllMapped(
      RegExp(
        r'([?&](?:token|access_token|refresh_token|api_?key|key|secret|password)=)[^&#]*',
        caseSensitive: false,
      ),
      (m) => '${m.group(1)}***',
    );
  }

  static String sanitizeText(String raw) {
    return raw
        .replaceAllMapped(
          RegExp(r'(Bearer\s+)[A-Za-z0-9._~+/=-]+', caseSensitive: false),
          (m) => '${m.group(1)}***',
        )
        .replaceAllMapped(
          RegExp(
            r'((?:token|api_?key|secret|password)\s*[=:]\s*["\x27]?)[^\s"\x27,;\}]+',
            caseSensitive: false,
          ),
          (m) => '${m.group(1)}***',
        );
  }

  static Object? _sanitizeValue(Object? val, [int depth = 0]) {
    if (depth > 4) return '[depth-limit]';
    if (val == null) return null;
    if (val is String) return sanitizeText(val);
    if (val is List) {
      return val.map((e) => _sanitizeValue(e, depth + 1)).toList();
    }
    if (val is Map) {
      final out = <String, Object?>{};
      val.forEach((k, v) {
        final key = k.toString();
        out[key] = _sensitiveKeyRe.hasMatch(key)
            ? '***'
            : _sanitizeValue(v, depth + 1);
      });
      return out;
    }
    return val;
  }

  static String compactDetail(String text, {int maxLen = 150}) {
    final normalized = text.replaceAll(RegExp(r'\s+'), ' ').trim();
    if (normalized.isEmpty) return '';
    if (normalized.length <= maxLen) return normalized;
    return '${normalized.substring(0, maxLen)}…';
  }

  static String _extractAddr(String baseUrl) {
    final trimmed = baseUrl.trim();
    if (trimmed.isEmpty) return '';
    final uri = Uri.tryParse(trimmed);
    if (uri != null && uri.host.isNotEmpty) {
      return uri.hasPort ? '${uri.host}:${uri.port}' : uri.host;
    }
    return trimmed.replaceFirst(RegExp(r'^https?://', caseSensitive: false), '');
  }

  /// Build from a non-2xx HTTP response while preserving full body text.
  factory KernelApiException.fromHttpResponse({
    required int statusCode,
    required String body,
    required String method,
    required String path,
    required bool targetIsCollab,
    String baseUrl = '',
  }) {
    final trimmed = body.trim();
    var detail = '';
    if (trimmed.isNotEmpty) {
      try {
        final decoded = jsonDecode(trimmed);
        if (decoded is Map) {
          final cand = decoded['error'] ??
              decoded['message'] ??
              decoded['msg'] ??
              decoded['detail'];
          if (cand is String && cand.trim().isNotEmpty) {
            detail = cand.trim();
          }
        }
      } catch (_) {
        // Non-JSON body (e.g. text/plain from http.Error) falls through as-is.
      }
      if (detail.isEmpty) {
        detail = trimmed.split('\n').first.trim();
      }
    }
    return KernelApiException(
      category: KernelErrorCategory.http,
      targetIsCollab: targetIsCollab,
      targetAddr: _extractAddr(baseUrl),
      method: method.toUpperCase(),
      path: sanitizePath(path),
      statusCode: statusCode,
      detail: compactDetail(detail),
      rawDetail: sanitizeText(trimmed.isEmpty ? detail : trimmed),
    );
  }

  /// Build from a caught runtime/network/decode exception preserving raw OS text.
  factory KernelApiException.fromCatch(
    Object error, {
    required String method,
    required String path,
    required bool targetIsCollab,
    String baseUrl = '',
    Duration? timeout,
    KernelErrorCategory? overrideCategory,
  }) {
    if (error is KernelApiException) return error;
    final cleanPath = sanitizePath(path);
    final addr = _extractAddr(baseUrl);
    final m = method.toUpperCase();
    final raw = sanitizeText(error.toString().trim());
    KernelErrorCategory cat;
    if (overrideCategory != null) {
      cat = overrideCategory;
    } else if (error is TimeoutException) {
      cat = KernelErrorCategory.timeout;
    } else if (error is FormatException) {
      cat = KernelErrorCategory.decode;
    } else if (error is SocketException ||
        error is HandshakeException ||
        error is HttpException ||
        error is TlsException) {
      cat = KernelErrorCategory.transport;
    } else {
      cat = KernelErrorCategory.transport;
    }
    final detail = cat == KernelErrorCategory.transport
        ? compactDetail('$raw [$m $cleanPath]')
        : compactDetail(raw);
    return KernelApiException(
      category: cat,
      targetIsCollab: targetIsCollab,
      targetAddr: addr,
      method: m,
      path: cleanPath,
      detail: detail,
      rawDetail: raw,
      timeout: timeout,
      cause: error,
    );
  }

  String targetLabel(AppLocalizations l10n) {
    if (!targetIsCollab) return l10n.errTargetLocalCore;
    if (targetAddr.isEmpty) return l10n.errTargetCollabUnset;
    return l10n.errTargetCollabDesktop(targetAddr);
  }

  String categoryLabel(AppLocalizations l10n) {
    switch (category) {
      case KernelErrorCategory.http:
        return l10n.errCatHttp('$statusCode');
      case KernelErrorCategory.timeout:
        final sec = timeout != null
            ? (timeout!.inMilliseconds / 1000).ceil().clamp(1, 3600)
            : 0;
        return sec > 0 ? l10n.errCatTimeoutSec('$sec') : l10n.errCatTimeout;
      case KernelErrorCategory.aborted:
        return l10n.errCatAborted;
      case KernelErrorCategory.decode:
        return l10n.errCatDecode;
      case KernelErrorCategory.unconfigured:
        return l10n.errCatUnconfigured;
      case KernelErrorCategory.transport:
        return l10n.errCatTransport;
    }
  }

  /// Concise two-layer display message: `"<target/action> (<category>: <detail>)"`.
  String toDisplayMessage({
    String? actionPrefix,
    AppLocalizations? l10n,
  }) {
    final loc = l10n ?? LocaleController.currentL10n;
    final cat = categoryLabel(loc);
    final reason = detail.isNotEmpty
        ? loc.errSummaryWithDetail(cat, detail)
        : (path.isNotEmpty
            ? loc.errSummaryWithDetail(cat, '$method $path')
            : cat);
    final prefix = (actionPrefix != null && actionPrefix.trim().isNotEmpty)
        ? actionPrefix.trim()
        : targetLabel(loc);
    return loc.errActionFailedWithReason(prefix, reason);
  }

  /// Sanitized RFC 9457-style pretty JSON for clipboard copy.
  String toDiagnosticJson({
    AppLocalizations? l10n,
    String appVersion = '',
  }) {
    final loc = l10n ?? LocaleController.currentL10n;
    final payload = <String, Object?>{
      'category': category.name,
      'target': targetLabel(loc),
      'method': method,
      'path': path,
      if (statusCode > 0) 'status': statusCode,
      if (timeout != null) 'timeoutMs': timeout!.inMilliseconds,
      if (rawDetail.isNotEmpty || detail.isNotEmpty)
        'detail': rawDetail.isNotEmpty ? rawDetail : detail,
      if (cause != null) 'cause': sanitizeText(cause.toString()),
      'timestamp': timestamp.toIso8601String(),
      if (appVersion.isNotEmpty) 'appVersion': appVersion,
    };
    return const JsonEncoder.withIndent('  ')
        .convert(_sanitizeValue(payload));
  }

  @override
  String toString() => toDisplayMessage();
}
