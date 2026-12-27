import 'native_bridge.dart';

/// 拆分地址为 `(host, port)`，兼容 IPv4、域名与 `[IPv6]:port`。
({String host, String port}) splitHostPort(String rawAddr) {
  final s = rawAddr.trim();
  if (s.isEmpty) return (host: '', port: '');
  if (s.startsWith('[')) {
    final end = s.indexOf(']');
    if (end > 0) {
      final host = s.substring(1, end);
      final rest = end + 1 < s.length ? s.substring(end + 1) : '';
      if (rest.startsWith(':')) {
        return (host: host, port: rest.substring(1));
      }
      return (host: host, port: '');
    }
  }
  final colon = s.lastIndexOf(':');
  if (colon > 0 && colon < s.length - 1) {
    final maybePort = s.substring(colon + 1);
    if (int.tryParse(maybePort) != null) {
      return (host: s.substring(0, colon), port: maybePort);
    }
  }
  return (host: s, port: '');
}

/// 生成证书状态聚合主键，按 `desktopId` / `caSha256` 去重。
String desktopCertGroupKey(DesktopCertStatus d) {
  final did = d.desktopId.trim().toLowerCase();
  if (did.isNotEmpty) return 'did:$did';
  final sha = d.caSha256.trim().toLowerCase();
  if (sha.isNotEmpty) return 'ca:$sha';
  return 'addr:${normalizeProxyAddrKey(d.proxyAddr)}';
}

/// 对已保存的连接目标执行与 Android 原生层一致的扁平去重与排序：
/// 1. 同一归一化 `IP/域名 + 端口` 全局仅保留 1 条（不区分 Qing/外部代理、HTTP/SOCKS5 或是否带认证）；
/// 2. 同非空 `desktopId` 的 Qing 桌面端合并为 1 条（同机换 IP 仅保留最新地址）；
/// 3. 当前激活项置顶，其余按最近使用时间降序排列。
List<DesktopProfile> deduplicateDesktops(
  List<DesktopProfile> profiles, {
  required String activeDesktopId,
}) {
  if (profiles.isEmpty) return const [];

  bool shouldMerge(DesktopProfile a, DesktopProfile b) {
    final aAddr = normalizeProxyAddrKey(a.proxyAddr);
    final bAddr = normalizeProxyAddrKey(b.proxyAddr);
    if (aAddr.isNotEmpty && aAddr == bAddr) return true;
    if (a.isQingDesktop && b.isQingDesktop) {
      final aDid = a.desktopId.trim().toLowerCase();
      final bDid = b.desktopId.trim().toLowerCase();
      if (aDid.isNotEmpty && bDid.isNotEmpty && aDid == bDid) return true;
    }
    return false;
  }

  DesktopProfile mergePair(DesktopProfile a, DesktopProfile b) {
    final aActive = a.id == activeDesktopId;
    final bActive = b.id == activeDesktopId;
    final bool aWins;
    if (aActive != bActive) {
      aWins = aActive;
    } else if (a.lastUsedAt != b.lastUsedAt) {
      aWins = a.lastUsedAt > b.lastUsedAt;
    } else if (a.isQingDesktop != b.isQingDesktop) {
      aWins = a.isQingDesktop;
    } else {
      aWins = a.desktopId.isNotEmpty || b.desktopId.isEmpty;
    }
    final winner = aWins ? a : b;
    final loser = aWins ? b : a;
    final customName = winner.customName.trim().isNotEmpty
        ? winner.customName
        : loser.customName;
    final defaultName = winner.defaultName.trim().isNotEmpty
        ? winner.defaultName
        : loser.defaultName;
    return DesktopProfile(
      id: winner.id,
      proxyAddr: winner.proxyAddr.trim().isNotEmpty
          ? winner.proxyAddr
          : loser.proxyAddr,
      controlAddr: winner.isQingDesktop
          ? (winner.controlAddr.trim().isNotEmpty
              ? winner.controlAddr
              : (loser.isQingDesktop ? loser.controlAddr : ''))
          : '',
      token: '',
      defaultName: defaultName,
      customName: customName,
      desktopId: winner.isQingDesktop
          ? (winner.desktopId.trim().isNotEmpty
              ? winner.desktopId
              : (loser.isQingDesktop ? loser.desktopId : ''))
          : '',
      caSha256: winner.isQingDesktop
          ? (winner.caSha256.trim().isNotEmpty
              ? winner.caSha256
              : (loser.isQingDesktop ? loser.caSha256 : ''))
          : '',
      caHashFile: winner.isQingDesktop
          ? (winner.caHashFile.trim().isNotEmpty
              ? winner.caHashFile
              : (loser.isQingDesktop ? loser.caHashFile : ''))
          : '',
      lastUsedAt:
          winner.lastUsedAt >= loser.lastUsedAt ? winner.lastUsedAt : loser.lastUsedAt,
      kind: winner.kind,
      proxyType: winner.normalizedProxyType,
      username: winner.isQingDesktop ? '' : winner.username,
      hasPassword: !winner.isQingDesktop && winner.hasPassword,
    );
  }

  final out = <DesktopProfile>[];
  for (final item in profiles) {
    if (item.proxyAddr.trim().isEmpty) continue;
    final idx = out.indexWhere((e) => shouldMerge(e, item));
    if (idx < 0) {
      out.add(item);
    } else {
      out[idx] = mergePair(out[idx], item);
    }
  }

  out.sort((a, b) {
    final aAct = a.id == activeDesktopId;
    final bAct = b.id == activeDesktopId;
    if (aAct != bAct) return aAct ? -1 : 1;
    return b.lastUsedAt.compareTo(a.lastUsedAt);
  });
  return out;
}

/// 局域网发现端点状态。
enum DiscoveredEndpointState {
  current,
  newIp,
  newPort,
  unpaired,
}

class DiscoveredEndpointItem {
  final DiscoveredDesktop raw;
  final DiscoveredEndpointState state;

  const DiscoveredEndpointItem({
    required this.raw,
    required this.state,
  });
}

/// 按 `desktopId` 折叠多网卡后的局域网发现桌面端。
class GroupedDiscoveredDesktop {
  final String groupKey;
  final String name;
  final String desktopId;
  final bool capturing;
  final DesktopProfile? matchedTarget;
  final List<DiscoveredEndpointItem> endpoints;

  const GroupedDiscoveredDesktop({
    required this.groupKey,
    required this.name,
    required this.desktopId,
    required this.capturing,
    required this.matchedTarget,
    required this.endpoints,
  });

  String get displayName => matchedTarget?.displayName ?? name;
  bool get hasNewIp =>
      endpoints.any((e) => e.state == DiscoveredEndpointState.newIp);
  bool get hasNewPort =>
      endpoints.any((e) => e.state == DiscoveredEndpointState.newPort);
  bool get isPaired => matchedTarget != null;
}

/// 证书页去重后的桌面端根 CA 条目。
class GroupedDesktopCert {
  final String groupKey;
  final DesktopCertStatus primary;
  final String activeProxyAddr;

  const GroupedDesktopCert({
    required this.groupKey,
    required this.primary,
    required this.activeProxyAddr,
  });
}

/// 按 `desktopId` 折叠局域网发现的多网卡回复，并标记「当前 / 新 IP / 新端口 / 未配对」。
List<GroupedDiscoveredDesktop> groupDiscoveredDesktops(
  List<DiscoveredDesktop> discovered,
  List<DesktopProfile> savedTargets,
) {
  final order = <String>[];
  final buckets = <String, List<DiscoveredDesktop>>{};

  for (final d in discovered) {
    final did = d.desktopId.trim().toLowerCase();
    final gk = did.isNotEmpty
        ? 'did:$did'
        : 'addr:${splitHostPort(d.address).host.toLowerCase()}|${d.name.trim().toLowerCase()}';
    if (!buckets.containsKey(gk)) {
      order.add(gk);
      buckets[gk] = [];
    }
    buckets[gk]!.add(d);
  }

  final result = <GroupedDiscoveredDesktop>[];
  for (final gk in order) {
    final rawList = buckets[gk]!;
    final dedup = <String, DiscoveredDesktop>{};
    for (final d in rawList) {
      final k = normalizeProxyAddrKey(d.address);
      if (k.isEmpty) continue;
      final prev = dedup[k];
      if (prev == null || (d.capturing && !prev.capturing)) {
        dedup[k] = d;
      }
    }
    final uniq = dedup.values.toList();
    if (uniq.isEmpty) continue;
    final rep = uniq.first;

    DesktopProfile? matched;
    if (rep.desktopId.trim().isNotEmpty) {
      final targetDid = rep.desktopId.trim().toLowerCase();
      for (final t in savedTargets) {
        if (t.isQingDesktop && t.desktopId.trim().toLowerCase() == targetDid) {
          matched = t;
          break;
        }
      }
    }
    if (matched == null) {
      final addrs = uniq.map((e) => normalizeProxyAddrKey(e.address)).toSet();
      for (final t in savedTargets) {
        if (addrs.contains(normalizeProxyAddrKey(t.proxyAddr))) {
          matched = t;
          break;
        }
      }
    }

    final savedAddr =
        matched != null ? normalizeProxyAddrKey(matched.proxyAddr) : '';
    final savedHost =
        splitHostPort(matched?.proxyAddr ?? '').host.toLowerCase();

    final items = uniq.map((d) {
      DiscoveredEndpointState st;
      if (matched == null) {
        st = DiscoveredEndpointState.unpaired;
      } else {
        final k = normalizeProxyAddrKey(d.address);
        final host = splitHostPort(d.address).host.toLowerCase();
        if (k == savedAddr) {
          st = DiscoveredEndpointState.current;
        } else if (savedHost.isNotEmpty && host == savedHost) {
          st = DiscoveredEndpointState.newPort;
        } else {
          st = DiscoveredEndpointState.newIp;
        }
      }
      return DiscoveredEndpointItem(raw: d, state: st);
    }).toList()
      ..sort((a, b) {
        int rank(DiscoveredEndpointState s) => switch (s) {
              DiscoveredEndpointState.current => 0,
              DiscoveredEndpointState.newIp => 1,
              DiscoveredEndpointState.newPort => 2,
              DiscoveredEndpointState.unpaired => 3,
            };
        final r = rank(a.state).compareTo(rank(b.state));
        if (r != 0) return r;
        return a.raw.address.compareTo(b.raw.address);
      });

    result.add(GroupedDiscoveredDesktop(
      groupKey: gk,
      name: rep.name,
      desktopId: rep.desktopId,
      capturing: uniq.any((e) => e.capturing),
      matchedTarget: matched,
      endpoints: items,
    ));
  }
  return result;
}

/// 按 `desktopId` / `caSha256` 合并去重证书页的桌面端根 CA 列表。
List<GroupedDesktopCert> groupDesktopCerts(
  List<DesktopCertStatus> certs,
  List<DesktopProfile> savedTargets,
) {
  final targetByDid = <String, DesktopProfile>{};
  final targetBySha = <String, DesktopProfile>{};
  for (final t in savedTargets) {
    if (!t.isQingDesktop) continue;
    final did = t.desktopId.trim().toLowerCase();
    if (did.isNotEmpty) targetByDid[did] = t;
    final sha = t.caSha256.trim().toLowerCase();
    if (sha.isNotEmpty) targetBySha[sha] = t;
  }

  final order = <String>[];
  final buckets = <String, List<DesktopCertStatus>>{};
  for (final c in certs) {
    final gk = desktopCertGroupKey(c);
    if (!buckets.containsKey(gk)) {
      order.add(gk);
      buckets[gk] = [];
    }
    buckets[gk]!.add(c);
  }

  final out = <GroupedDesktopCert>[];
  for (final gk in order) {
    final list = buckets[gk]!;
    final primary = list.firstWhere(
      (c) => c.effectiveInstalled,
      orElse: () => list.first,
    );
    final matched = targetByDid[primary.desktopId.trim().toLowerCase()] ??
        targetBySha[primary.caSha256.trim().toLowerCase()];
    final activeAddr = matched?.proxyAddr.trim().isNotEmpty == true
        ? matched!.proxyAddr.trim()
        : primary.proxyAddr.trim();
    out.add(GroupedDesktopCert(
      groupKey: gk,
      primary: primary,
      activeProxyAddr: activeAddr,
    ));
  }
  return out;
}
