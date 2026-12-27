import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:qing_mobile/core/kernel_api_error.dart';

void main() {
  group('KernelApiException', () {
    test('extracts JSON error detail and preserves full raw body', () {
      final ex = KernelApiException.fromHttpResponse(
        statusCode: 400,
        body: '{"error":"invalid filter syntax at col 5","extra":"keep"}',
        method: 'POST',
        path: '/api/rules?token=secret123',
        targetIsCollab: true,
        baseUrl: 'http://192.168.1.20:9001',
      );
      expect(ex.category, KernelErrorCategory.http);
      expect(ex.statusCode, 400);
      expect(ex.detail, 'invalid filter syntax at col 5');
      expect(ex.path, '/api/rules?token=***');
      expect(ex.targetAddr, '192.168.1.20:9001');

      final diag = jsonDecode(ex.toDiagnosticJson()) as Map<String, dynamic>;
      expect(diag['category'], 'http');
      expect(diag['status'], 400);
      expect(diag['path'], '/api/rules?token=***');
      expect(diag['detail'], contains('invalid filter syntax'));
    });

    test('falls back to plain text body from Go http.Error', () {
      final ex = KernelApiException.fromHttpResponse(
        statusCode: 415,
        body: 'Content-Type must be application/json\nsecond line',
        method: 'POST',
        path: '/api/rewrite/config',
        targetIsCollab: false,
        baseUrl: 'http://127.0.0.1:19001',
      );
      expect(ex.detail, 'Content-Type must be application/json');
      expect(ex.rawDetail, contains('second line'));
    });

    test('classifies TimeoutException, FormatException, and SocketException', () {
      final t = KernelApiException.fromCatch(
        TimeoutException('after 5s'),
        method: 'GET',
        path: '/api/flows',
        targetIsCollab: false,
        baseUrl: 'http://127.0.0.1:19001',
        timeout: const Duration(seconds: 5),
      );
      expect(t.category, KernelErrorCategory.timeout);

      final d = KernelApiException.fromCatch(
        const FormatException('Unexpected character'),
        method: 'GET',
        path: '/api/flows',
        targetIsCollab: false,
      );
      expect(d.category, KernelErrorCategory.decode);

      final s = KernelApiException.fromCatch(
        const SocketException('Connection refused', address: null, port: 19001),
        method: 'GET',
        path: '/api/health',
        targetIsCollab: false,
      );
      expect(s.category, KernelErrorCategory.transport);
      expect(s.detail, contains('Connection refused'));
      expect(s.detail, contains('GET /api/health'));
    });

    test('redacts tokens and Authorization headers from diagnostic text', () {
      final sanitized = KernelApiException.sanitizeText(
        'Authorization: Bearer abc.def.ghi token=mysecret123',
      );
      expect(sanitized, isNot(contains('abc.def.ghi')));
      expect(sanitized, isNot(contains('mysecret123')));
      expect(sanitized, contains('***'));
    });
  });
}
