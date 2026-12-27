import 'package:flutter_test/flutter_test.dart';
import 'package:qing_mobile/core/desktop_grouping.dart';
import 'package:qing_mobile/core/native_bridge.dart';

void main() {
  test('deduplicates same IP:port across Qing, HTTP, SOCKS5, and auth targets', () {
    const qing = DesktopProfile(
      id: 'q1',
      desktopId: 'dt-home',
      proxyAddr: '192.168.31.103:8888',
      controlAddr: '192.168.31.103:9001',
      defaultName: 'DESKTOP-HOME',
      customName: '家里电脑',
      kind: 'qing',
      lastUsedAt: 100,
    );
    const extSocks = DesktopProfile(
      id: 'e1',
      proxyAddr: 'http://192.168.31.103:8888/',
      defaultName: '192.168.31.103:8888',
      kind: 'generic',
      proxyType: 'socks5',
      username: 'alice',
      lastUsedAt: 300,
    );
    const mappedV6 = DesktopProfile(
      id: 'e2',
      proxyAddr: '[::ffff:192.168.31.103]:8888',
      defaultName: '192.168.31.103:8888',
      kind: 'generic',
      proxyType: 'http',
      lastUsedAt: 200,
    );

    // 最新覆盖生效，并继承旧条目的自定义备注名。
    final list = deduplicateDesktops([qing, extSocks, mappedV6], activeDesktopId: 'e1');
    expect(list.length, 1);
    expect(list.first.id, 'e1');
    expect(list.first.isQingDesktop, isFalse);
    expect(list.first.normalizedProxyType, 'socks5');
    expect(list.first.customName, '家里电脑');
  });

  test('keeps different ports on same host separate (e.g. Qing :9000 and Charles :8888)', () {
    const qing = DesktopProfile(
      id: 'q1',
      desktopId: 'dt-office',
      proxyAddr: '10.10.0.88:9000',
      defaultName: 'Office-PC',
      kind: 'qing',
      lastUsedAt: 200,
    );
    const charles = DesktopProfile(
      id: 'e1',
      proxyAddr: '10.10.0.88:8888',
      defaultName: 'Charles',
      kind: 'generic',
      proxyType: 'http',
      lastUsedAt: 100,
    );

    final list = deduplicateDesktops([charles, qing], activeDesktopId: 'e1');
    expect(list.length, 2);
    // 当前激活项置顶
    expect(list.first.id, 'e1');
    expect(list.last.id, 'q1');
  });

  test('merges same desktopId Qing profiles across IP changes keeping latest address and alias', () {
    const oldIp = DesktopProfile(
      id: 'p1',
      desktopId: 'dt-abc',
      proxyAddr: '192.168.1.10:9000',
      controlAddr: '192.168.1.10:9001',
      defaultName: 'Office-PC',
      customName: '公司电脑',
      lastUsedAt: 100,
    );
    const newIp = DesktopProfile(
      id: 'p2',
      desktopId: 'dt-abc',
      proxyAddr: '192.168.31.5:9000',
      controlAddr: '192.168.31.5:9001',
      defaultName: 'Office-PC',
      lastUsedAt: 200,
    );

    final list = deduplicateDesktops([oldIp, newIp], activeDesktopId: 'p2');
    expect(list.length, 1);
    expect(list.first.proxyAddr, '192.168.31.5:9000');
    expect(list.first.customName, '公司电脑');
  });

  test('groups discovered endpoints and distinguishes current, newIp, and newPort', () {
    const saved = [
      DesktopProfile(
        id: 'p1',
        desktopId: 'dt-abc',
        proxyAddr: '192.168.1.10:9000',
        defaultName: 'Office-PC',
      ),
    ];

    const discovered = [
      DiscoveredDesktop(
        host: '192.168.1.10',
        proxyPort: 9000,
        uiPort: 9001,
        name: 'Office-PC',
        desktopId: 'dt-abc',
        capturing: true,
      ),
      DiscoveredDesktop(
        host: '192.168.1.10',
        proxyPort: 9002,
        uiPort: 9001,
        name: 'Office-PC',
        desktopId: 'dt-abc',
        capturing: false,
      ),
      DiscoveredDesktop(
        host: '192.168.31.8',
        proxyPort: 9000,
        uiPort: 9001,
        name: 'Office-PC',
        desktopId: 'dt-abc',
        capturing: true,
      ),
    ];

    final grouped = groupDiscoveredDesktops(discovered, saved);
    expect(grouped.length, 1);
    final eps = grouped.first.endpoints;
    expect(eps.length, 3);
    expect(
      eps.firstWhere((e) => e.raw.address == '192.168.1.10:9000').state,
      DiscoveredEndpointState.current,
    );
    expect(
      eps.firstWhere((e) => e.raw.address == '192.168.1.10:9002').state,
      DiscoveredEndpointState.newPort,
    );
    expect(
      eps.firstWhere((e) => e.raw.address == '192.168.31.8:9000').state,
      DiscoveredEndpointState.newIp,
    );
  });

  test('deduplicates desktop certs sharing same desktopId or CA fingerprint', () {
    const certs = [
      DesktopCertStatus(
        desktopId: 'dt-abc',
        displayName: 'Office-PC',
        proxyAddr: '192.168.1.10:9000',
        caSha256: 'sha111',
        inModule: true,
        effectiveInstalled: true,
        effectiveVia: 'module',
      ),
      DesktopCertStatus(
        desktopId: 'dt-abc',
        displayName: 'Office-PC',
        proxyAddr: '192.168.31.5:9000',
        caSha256: 'sha111',
        inModule: true,
        effectiveInstalled: true,
        effectiveVia: 'module',
      ),
    ];
    final grouped = groupDesktopCerts(certs, const []);
    expect(grouped.length, 1);
    expect(grouped.first.activeProxyAddr, '192.168.1.10:9000');
  });

  test('normalizes proxy addresses and preserves legacy Qing defaults', () {
    expect(
      normalizeProxyAddrKey('HTTP://192.168.31.103:8888/path?a=1'),
      '192.168.31.103:8888',
    );
    expect(
      normalizeProxyAddrKey('user:pass@192.168.31.103:8888'),
      '192.168.31.103:8888',
    );
    expect(
      normalizeProxyAddrKey('[::ffff:192.168.31.103]:8888'),
      '192.168.31.103:8888',
    );

    final legacyQing = DesktopProfile.fromMap({
      'id': 'legacy-1',
      'proxyAddr': '192.168.31.103:8888',
      'defaultName': '家里电脑',
    });
    expect(legacyQing.isQingDesktop, isTrue);

    final legacySocks = DesktopProfile.fromMap({
      'id': 'legacy-2',
      'proxyAddr': '127.0.0.1:1080',
      'proxyType': 'socks5',
    });
    expect(legacySocks.isQingDesktop, isFalse);

    final legacyAuth = DesktopProfile.fromMap({
      'id': 'legacy-3',
      'proxyAddr': '10.0.0.2:8080',
      'username': 'bob',
    });
    expect(legacyAuth.isQingDesktop, isFalse);
  });
}
