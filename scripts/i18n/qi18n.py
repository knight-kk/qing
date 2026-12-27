#!/usr/bin/env python3
"""qing unified i18n v2 CLI (stdlib only).

Subcommands:
  gen              Generate all platform catalogs/registries and tighten ratchet baseline.
  check [--strict] Validate source, ICU, drift, hardcoded ratchet, refs, and warnings.
  add              Add a key (only zh-CN + desc required; other locales optional), then run gen.
  set              Update a single message (changing source marks translations stale).
  rm               Remove a key from all locales, meta, and state, then run gen.
  stale            List translations whose source hash changed since last review.
  review           Mark stale translations as reviewed at current source hash.
  todo             Export missing/stale translations into a JSON worklist for batch filling.
  fill             Import a filled worklist back into the catalogs, then run gen.
  scan [--ratchet] Scan hardcoded CJK literals across all platforms.
  stats            Print coverage statistics per locale and platform.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

from i18n.emit import check_collisions, generate_all
from i18n.glossary import check_glossary
from i18n.icu import extract_params, validate_icu
from i18n.model import (
    ALL_PLATFORMS,
    I18N_DIR,
    META_DIR,
    ROOT,
    STATE_DIR,
    domain_relpath_for_key,
    format_json,
    load_project,
    sha12,
    validate_key_name,
    write_json,
)
from i18n.refs import check_refs
from i18n.scan import check_ratchet, scan_all, summary_by_platform


def _save_domain_map(path: Path, data: dict) -> None:
    if not data:
        if path.is_file():
            path.unlink()
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(format_json(data, sort_keys=True), encoding="utf-8", newline="\n")


def _load_json_dict(path: Path) -> dict:
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def _cmd_gen(_args: argparse.Namespace) -> int:
    proj = load_project()
    if proj.load_errors:
        print("\n".join(proj.load_errors), file=sys.stderr)
        return 1
    col_errs = check_collisions(proj)
    if col_errs:
        print("\n".join(col_errs), file=sys.stderr)
        return 1
    outputs = generate_all(proj)
    changed = 0
    for path, content in sorted(outputs.items()):
        old = path.read_text(encoding="utf-8") if path.is_file() else None
        if old != content:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8", newline="\n")
            changed += 1
    _errs, notices = check_ratchet(ratchet=True)
    for n in notices:
        print(n)
    print(f"OK qi18n gen — 写入 {changed}/{len(outputs)} 个生成产物")
    return 0


def _collect_stale(proj, locale_filter: str = "") -> list[tuple[str, str]]:
    stale: list[tuple[str, str]] = []
    src_msgs = proj.messages.get(proj.source, {})
    for entry in proj.locales:
        if entry.pseudo or entry.code == proj.source:
            continue
        if locale_filter and entry.code != locale_filter:
            continue
        st = proj.state.get(entry.code, {})
        # Auto-derived text always follows the source; only hand overrides can go stale.
        cur = proj.overrides.get(entry.code, {}) if entry.derive else proj.messages.get(entry.code, {})
        for k in sorted(src_msgs.keys()):
            if k not in cur:
                continue
            cur_hash = sha12(src_msgs[k])
            if st.get(k) != cur_hash:
                stale.append((entry.code, k))
    return stale


_HAN_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
_KANA_RE = re.compile(r"[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9f]")
_HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]")
_PLACEHOLDER_RE = re.compile(r"\{[^{}]*\}")
# Shared by Japanese and Simplified Chinese, but OpenCC's t2jp table lacks the mapping back.
_JA_SHARED = frozenset("携占")
_NON_JA_HAN_CACHE: dict[str, bool] = {}


def _non_ja_han(ch: str) -> bool:
    """True for Simplified-only or Traditional-only Chinese glyphs not used in modern Japanese."""
    if ch in _NON_JA_HAN_CACHE:
        return _NON_JA_HAN_CACHE[ch]
    res = False
    if ch not in _JA_SHARED:
        try:
            import opencc  # type: ignore
            from i18n.model import _OPENCC_CACHE
            s2t = _OPENCC_CACHE.setdefault("s2t", opencc.OpenCC("s2t")) if "s2t" not in _OPENCC_CACHE else _OPENCC_CACHE["s2t"]
            t2jp = _OPENCC_CACHE.setdefault("t2jp", opencc.OpenCC("t2jp")) if "t2jp" not in _OPENCC_CACHE else _OPENCC_CACHE["t2jp"]
            res = t2jp.convert(s2t.convert(ch)) != ch
        except ImportError:
            res = False
    _NON_JA_HAN_CACHE[ch] = res
    return res


def _quality_issues(proj, keys=None) -> list[str]:
    """Heuristics for text that was left untranslated or written in the wrong language."""
    issues: list[str] = []
    src_msgs = proj.messages.get(proj.source, {})
    for k in sorted(keys if keys is not None else src_msgs.keys()):
        zv = src_msgs.get(k)
        if zv is None or k.startswith("locale."):
            continue
        if proj.meta.get(k, {}).get("qaSkip"):
            continue
        zh_han = len(_HAN_RE.findall(_PLACEHOLDER_RE.sub("", zv)))
        for loc in ("en", "ja", "ko"):
            v = proj.messages.get(loc, {}).get(k)
            if v is None:
                continue
            t = _PLACEHOLDER_RE.sub("", v)
            if (loc != "ja" and zh_han > 0 and v == zv) or (loc == "ja" and zh_han >= 5 and v == zv):
                issues.append(f"[qa] {loc} 键 '{k}' 与 zh-CN 完全相同，疑似未翻译")
            elif loc == "en" and (_HAN_RE.search(t) or _KANA_RE.search(t) or _HANGUL_RE.search(t)):
                issues.append(f"[qa] en 键 '{k}' 含有中日韩文字：{v}")
            elif loc == "ja" and _HANGUL_RE.search(t):
                issues.append(f"[qa] ja 键 '{k}' 含有韩文字母：{v}")
            elif loc == "ja" and any(_non_ja_han(ch) for ch in _HAN_RE.findall(t)):
                issues.append(f"[qa] ja 键 '{k}' 含有中文字形（非日文汉字），疑似未翻译：{v}")
            elif loc == "ja" and zh_han >= 7 and not (_KANA_RE.search(t) or _HAN_RE.search(t)):
                issues.append(f"[qa] ja 键 '{k}' 缺少假名或日文汉字，疑似语种错位：{v}")
            elif loc == "ko" and (_HAN_RE.search(t) or _KANA_RE.search(t)):
                issues.append(f"[qa] ko 键 '{k}' 含有汉字或假名：{v}")
            elif loc == "ko" and zh_han >= 6 and not _HANGUL_RE.search(t):
                issues.append(f"[qa] ko 键 '{k}' 缺少韩文字母，疑似语种错位：{v}")
    return issues


def _cmd_check(args: argparse.Namespace) -> int:
    proj = load_project()
    errors: list[str] = list(proj.load_errors)
    warnings: list[str] = []
    # Release gate: everything a user could see as untranslated must be fixed before shipping.
    release_errors: list[str] = []

    src = proj.source
    src_msgs = proj.messages.get(src, {})
    src_keys = set(src_msgs.keys())

    # 1. Key naming & file placement & desc
    for k in sorted(src_keys):
        errors.extend(validate_key_name(k))
        ns = k.split(".", 1)[0]
        if ns not in proj.config.get("namespaces", {}):
            errors.append(f"[namespace] 未知命名空间 '{ns}'（键 '{k}'）")
        else:
            expected_rel = domain_relpath_for_key(k, proj.config)
            actual_rel = proj.key_files[src].get(k, "")
            if actual_rel != expected_rel:
                errors.append(f"[layout] 键 '{k}' 应位于 {expected_rel}，实际在 {actual_rel}")
        meta = proj.meta.get(k, {})
        if not meta.get("legacy") and not str(meta.get("desc", "")).strip():
            errors.append(f"[meta] 新增键 '{k}' 缺少必填 desc 说明")
        if "platforms" in meta:
            ps = meta["platforms"]
            if not isinstance(ps, list) or not ps or any(not isinstance(p, str) or p not in ALL_PLATFORMS for p in ps):
                errors.append(f"[meta] 键 '{k}' 的 platforms 非法: {ps!r}（仅允许 {list(ALL_PLATFORMS)} 的非空列表）")

    # 2. Coverage & ICU validation
    src_params: dict[str, set[str]] = {}
    for k, v in sorted(src_msgs.items()):
        if not v.strip():
            errors.append(f"[source] {src} 键 '{k}' 值为空")
        icu_errs = validate_icu(v)
        for ie in icu_errs:
            errors.append(f"[icu] {src} {k}: {ie}")
        if not icu_errs:
            src_params[k] = set(extract_params(v).keys())

    for entry in proj.locales:
        if entry.pseudo or entry.code == src:
            continue
        cur = proj.messages.get(entry.code, {})
        cur_keys = set(cur.keys())
        missing = sorted(src_keys - cur_keys)
        extra = sorted(cur_keys - src_keys)
        if missing:
            if entry.status == "stable":
                release_errors.append(
                    f"[coverage] stable 语种 {entry.code} 缺少 {len(missing)} 个键: {', '.join(missing[:10])}"
                    f"（运行 qi18n todo 导出待补清单）"
                )
            else:
                warnings.append(f"[coverage] beta 语种 {entry.code} 缺少 {len(missing)} 个键（按回退链兜底）")
        if extra:
            errors.append(f"[coverage] {entry.code} 多出未知键: {', '.join(extra[:10])}")
        for k in sorted(src_keys & cur_keys):
            v = cur[k]
            if not v.strip():
                errors.append(f"[source] {entry.code} 键 '{k}' 值为空")
            icu_errs = validate_icu(v)
            for ie in icu_errs:
                errors.append(f"[icu] {entry.code} {k}: {ie}")
            if not icu_errs and k in src_params:
                cp = set(extract_params(v).keys())
                if cp != src_params[k]:
                    errors.append(f"[icu] {entry.code} {k} 参数不一致: {sorted(cp)} != {sorted(src_params[k])}")

    # 2b. Derived-locale overrides
    for code, ov in proj.overrides.items():
        orphan = sorted(set(ov) - src_keys)
        if orphan:
            errors.append(f"[derive] {code} 覆盖表含有未知键: {', '.join(orphan[:10])}")
        auto = proj.derived_auto.get(code, {})
        redundant = sorted(k for k, v in ov.items() if auto.get(k) == v)
        if redundant:
            warnings.append(f"[derive] {code} 覆盖表有 {len(redundant)} 条与自动转换结果相同，可删除: {', '.join(redundant[:10])}")

    # 2c. Untranslated / wrong-language heuristics
    release_errors.extend(_quality_issues(proj))

    # 3. Collisions & drift
    errors.extend(check_collisions(proj))
    outputs = generate_all(proj)
    for path, expected in sorted(outputs.items()):
        rel = path.relative_to(ROOT).as_posix()
        if not path.is_file():
            errors.append(f"[drift] 缺少生成产物 {rel}，请运行: python scripts/i18n/qi18n.py gen")
            continue
        actual = path.read_text(encoding="utf-8")
        if actual != expected:
            errors.append(f"[drift] 生成产物已过期 {rel}，请运行: python scripts/i18n/qi18n.py gen")

    # 4. Hardcoded ratchet
    h_errs, h_notices = check_ratchet(ratchet=False)
    errors.extend(h_errs)

    # 5. References & dead keys
    r_errs, r_warns = check_refs(proj)
    errors.extend(r_errs)
    warnings.extend(r_warns)

    # 6. Stale translations
    stale = _collect_stale(proj)
    for loc, k in stale[:50]:
        release_errors.append(f"[stale] {loc} 键 '{k}' 的源文已变更，待复核")
    if len(stale) > 50:
        release_errors.append(f"[stale] 另有 {len(stale) - 50} 条待复核译文（运行 qi18n todo 导出待补清单）")

    # 7. Glossary
    warnings.extend(check_glossary(proj))

    if args.release or args.strict:
        errors.extend(release_errors)
    else:
        warnings = release_errors + warnings
    if args.strict:
        errors.extend(warnings)
        warnings = []

    if warnings:
        print(f"WARN qi18n check — {len(warnings)} 条告警（使用 --strict 升级为错误）：", file=sys.stderr)
        for w in warnings[:40]:
            print("  " + w, file=sys.stderr)
        if len(warnings) > 40:
            print(f"  ... 共 {len(warnings)} 条告警", file=sys.stderr)

    for n in h_notices[:10]:
        print(n)

    if errors:
        print("\n".join(errors), file=sys.stderr)
        print(f"\n[FAIL] qi18n check 失败（共 {len(errors)} 处错误）", file=sys.stderr)
        return 1

    print(
        f"OK check-i18n — 真源 {len(src_keys)} 键 × {len(proj.visible_locales())} 语种；"
        f"无漂移、无回流、引用合法（告警 {len(warnings)} 条）"
    )
    return 0


def _write_single_entry(proj, item: dict) -> list[str]:
    key = item["key"].strip()
    errs = validate_key_name(key)
    if errs:
        return errs
    desc = str(item.get("desc", "")).strip()
    if not desc:
        return [f"键 '{key}' 必须填写 desc"]
    rel = domain_relpath_for_key(key, proj.config)
    zh_val = str(item.get("zh-CN", "")).strip()
    if not zh_val:
        return [f"键 '{key}' 缺少 zh-CN 文案"]
    validated_platforms: list[str] | None = None
    if "platforms" in item and item["platforms"] is not None:
        raw_ps = item["platforms"]
        if not isinstance(raw_ps, list) or not raw_ps or any(not isinstance(p, str) or p not in ALL_PLATFORMS for p in raw_ps):
            return [f"键 '{key}' 的 platforms 非法: {raw_ps!r}（仅允许 {list(ALL_PLATFORMS)} 的非空列表）"]
        validated_platforms = list(raw_ps)
    src_hash = sha12(zh_val)

    for entry in proj.locales:
        if entry.pseudo:
            continue
        val = str(item.get(entry.code, "")).strip()
        if entry.derive:
            _write_override(proj, entry, key, zh_val, val)
            continue
        if not val:
            # Missing translations fall back at runtime; `todo` collects them before release.
            continue
        fp = I18N_DIR / entry.code / rel
        d = _load_json_dict(fp)
        d[key] = val
        _save_domain_map(fp, d)
        if entry.code != proj.source:
            sp = STATE_DIR / f"{entry.code}.json"
            sd = _load_json_dict(sp)
            sd[key] = src_hash
            write_json(sp, sd)

    mp = META_DIR / rel
    md = _load_json_dict(mp)
    meta_entry: dict = {"desc": desc}
    if validated_platforms is not None:
        meta_entry["platforms"] = validated_platforms
    if item.get("types"):
        meta_entry["types"] = dict(item["types"])
    if item.get("args"):
        meta_entry["args"] = list(item["args"])
    if item.get("androidFormat"):
        meta_entry["androidFormat"] = dict(item["androidFormat"])
    if item.get("dynamic"):
        meta_entry["dynamic"] = True
    md[key] = meta_entry
    _save_domain_map(mp, md)
    return []


def _write_override(proj, entry, key: str, src_val: str, val: str) -> None:
    """Store a derived-locale exception; empty or auto-identical text removes it."""
    from i18n.model import derive_paths, make_converter

    _, ov_path = derive_paths(entry)
    ov = _load_json_dict(ov_path)
    sp = STATE_DIR / f"{entry.code}.json"
    sd = _load_json_dict(sp)
    auto = ""
    if val:
        errs: list[str] = []
        conv = make_converter(entry, errs)
        auto = conv(src_val) if conv else ""
    if val and val != auto:
        ov[key] = val
        sd[key] = sha12(src_val)
    else:
        ov.pop(key, None)
        sd.pop(key, None)
    ov_path.write_text(format_json(ov, sort_keys=True), encoding="utf-8", newline="\n")
    write_json(sp, sd)


def _cmd_add(args: argparse.Namespace) -> int:
    proj = load_project()
    if args.batch:
        items = json.loads(Path(args.batch).read_text(encoding="utf-8"))
        for it in items:
            errs = _write_single_entry(proj, it)
            if errs:
                print("\n".join(errs), file=sys.stderr)
                return 1
        print(f"OK qi18n add --batch 写入 {len(items)} 键")
    else:
        item = {
            "key": args.key,
            "desc": args.desc,
            "zh-CN": args.zh,
            "zh-TW": args.zh_TW,
            "en": args.en,
            "ja": args.ja,
            "ko": args.ko,
        }
        if args.platforms:
            item["platforms"] = [p.strip() for p in args.platforms.split(",") if p.strip()]
        errs = _write_single_entry(proj, item)
        if errs:
            print("\n".join(errs), file=sys.stderr)
            return 1
        print(f"OK qi18n add {args.key}")
    return _cmd_gen(args)


def _cmd_set(args: argparse.Namespace) -> int:
    proj = load_project()
    loc = args.locale
    key = args.key
    val = args.text
    if loc not in proj.locale_map():
        print(f"未知语种: {loc}", file=sys.stderr)
        return 1
    entry = proj.locale_map()[loc]
    if entry.derive:
        zh_val = proj.messages.get(proj.source, {}).get(key, "")
        if not zh_val:
            print(f"键 '{key}' 不存在于 {proj.source}", file=sys.stderr)
            return 1
        _write_override(proj, entry, key, zh_val, val.strip())
        print(f"OK qi18n set {loc} {key}（自动转换的例外覆盖；留空则恢复自动转换）")
        return _cmd_gen(args)
    rel = domain_relpath_for_key(key, proj.config)
    fp = I18N_DIR / loc / rel
    if loc != proj.source and not fp.is_file():
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text("{}\n", encoding="utf-8", newline="\n")
    if not fp.is_file():
        print(f"未找到文件 {fp}", file=sys.stderr)
        return 1
    d = _load_json_dict(fp)
    if key not in d and (loc == proj.source or key not in proj.messages.get(proj.source, {})):
        print(f"键 '{key}' 不存在于 {loc}/{rel}", file=sys.stderr)
        return 1
    d[key] = val
    _save_domain_map(fp, d)
    if loc != proj.source:
        zh_val = proj.messages.get(proj.source, {}).get(key, "")
        if zh_val:
            sp = STATE_DIR / f"{loc}.json"
            sd = _load_json_dict(sp)
            sd[key] = sha12(zh_val)
            write_json(sp, sd)
    print(f"OK qi18n set {loc} {key}")
    return _cmd_gen(args)


def _cmd_rm(args: argparse.Namespace) -> int:
    proj = load_project()
    key = args.key
    rel = domain_relpath_for_key(key, proj.config)
    for entry in proj.locales:
        if entry.pseudo:
            continue
        fp = I18N_DIR / entry.code / rel
        if fp.is_file():
            d = _load_json_dict(fp)
            if d.pop(key, None) is not None:
                _save_domain_map(fp, d)
        sp = STATE_DIR / f"{entry.code}.json"
        if sp.is_file():
            sd = _load_json_dict(sp)
            if sd.pop(key, None) is not None:
                write_json(sp, sd)
    mp = META_DIR / rel
    if mp.is_file():
        md = _load_json_dict(mp)
        if md.pop(key, None) is not None:
            _save_domain_map(mp, md)
    from i18n.model import derive_paths

    for entry in proj.locales:
        if entry.derive:
            _, ov_path = derive_paths(entry)
            ov = _load_json_dict(ov_path)
            if ov.pop(key, None) is not None:
                ov_path.write_text(format_json(ov, sort_keys=True), encoding="utf-8", newline="\n")
    print(f"OK qi18n rm {key}")
    return _cmd_gen(args)


def _cmd_stale(args: argparse.Namespace) -> int:
    proj = load_project()
    stale = _collect_stale(proj, args.locale or "")
    for loc, k in stale:
        print(f"{loc}\t{k}")
    print(f"共 {len(stale)} 条待复核译文")
    return 0


def _cmd_review(args: argparse.Namespace) -> int:
    proj = load_project()
    loc = args.locale
    if loc == proj.source or loc not in proj.locale_map():
        print(f"无效的目标语种: {loc}", file=sys.stderr)
        return 1
    src_msgs = proj.messages.get(proj.source, {})
    cur_msgs = proj.overrides.get(loc, {}) if proj.is_derived(loc) else proj.messages.get(loc, {})
    sp = STATE_DIR / f"{loc}.json"
    sd = _load_json_dict(sp)
    keys = sorted(cur_msgs.keys()) if args.all else list(args.keys)
    cnt = 0
    for k in keys:
        if k in src_msgs and k in cur_msgs:
            sd[k] = sha12(src_msgs[k])
            cnt += 1
    write_json(sp, sd)
    print(f"OK qi18n review {loc} — 已复核 {cnt} 条")
    return 0


TODO_DEFAULT = ROOT / ".scratch" / "i18n" / "todo.json"


def _cmd_todo(args: argparse.Namespace) -> int:
    proj = load_project()
    if proj.load_errors:
        print("\n".join(proj.load_errors), file=sys.stderr)
        return 1
    src = proj.source
    src_msgs = proj.messages.get(src, {})
    want = [c.strip() for c in args.locales.split(",") if c.strip()] if args.locales else []
    targets = [
        e for e in proj.locales
        if not e.pseudo and e.code != src and (not want or e.code in want)
    ]
    stale = set(_collect_stale(proj))
    qa_keys: dict[str, set[str]] = {}
    for msg in _quality_issues(proj):
        m = re.match(r"\[qa\] (\S+) 键 '([^']+)'", msg)
        if m:
            qa_keys.setdefault(m.group(2), set()).add(m.group(1))
    items: list[dict] = []
    for k in sorted(src_msgs):
        item: dict = {}
        reasons: dict[str, str] = {}
        for e in targets:
            if e.derive:
                if (e.code, k) in stale:
                    item[e.code] = proj.overrides[e.code][k]
                    item[f"{e.code}@auto"] = proj.derived_auto[e.code].get(k, "")
                    reasons[e.code] = "stale-override"
                continue
            cur = proj.messages.get(e.code, {})
            if k not in cur:
                item[e.code] = ""
                reasons[e.code] = "missing"
            elif (e.code, k) in stale:
                item[e.code] = cur[k]
                reasons[e.code] = "stale"
            elif e.code in qa_keys.get(k, set()):
                item[e.code] = cur[k]
                reasons[e.code] = "qa"
        if not reasons:
            continue
        items.append({
            "key": k,
            "desc": str(proj.meta.get(k, {}).get("desc", "")),
            src: src_msgs[k],
            **item,
            "_reason": reasons,
        })
        if args.limit and len(items) >= args.limit:
            break
    out = Path(args.out) if args.out else TODO_DEFAULT
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(items, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    counts: dict[str, int] = {}
    for it in items:
        for loc, why in it["_reason"].items():
            counts[f"{loc}:{why}"] = counts.get(f"{loc}:{why}", 0) + 1
    print(f"OK qi18n todo — {len(items)} 个键待处理 {counts or ''} → {out}")
    if items:
        print(
            "填写说明：只改各语种字段（en/ja/ko），保留 ICU 占位符与术语表约定；"
            "zh-TW 留空或等于 zh-TW@auto 表示改回自动转换。填完执行: qi18n fill"
        )
    return 0


def _cmd_fill(args: argparse.Namespace) -> int:
    proj = load_project()
    if proj.load_errors:
        print("\n".join(proj.load_errors), file=sys.stderr)
        return 1
    path = Path(args.file) if args.file else TODO_DEFAULT
    items = json.loads(path.read_text(encoding="utf-8"))
    src = proj.source
    src_msgs = proj.messages.get(src, {})
    lm = proj.locale_map()
    written: dict[str, int] = {}
    skipped: list[str] = []
    errors: list[str] = []
    touched: set[str] = set()
    file_cache: dict[Path, dict] = {}
    state_cache: dict[str, dict] = {}
    for it in items:
        k = str(it.get("key", ""))
        if k not in src_msgs:
            skipped.append(f"{k}（源键已不存在）")
            continue
        if it.get(src, src_msgs[k]) != src_msgs[k]:
            # The worklist was exported against older source text; re-export instead of guessing.
            skipped.append(f"{k}（zh-CN 已变更，请重新 todo）")
            continue
        src_params = set(extract_params(src_msgs[k]).keys()) if not validate_icu(src_msgs[k]) else None
        for loc, val in it.items():
            if loc in ("key", "desc", src, "_reason") or loc.endswith("@auto"):
                continue
            entry = lm.get(loc)
            if entry is None or entry.pseudo:
                errors.append(f"{k}: 未知语种字段 '{loc}'")
                continue
            val = str(val).strip()
            if entry.derive:
                _write_override(proj, entry, k, src_msgs[k], val)
                written[loc] = written.get(loc, 0) + 1
                continue
            if not val:
                continue
            icu_errs = validate_icu(val)
            if icu_errs:
                errors.append(f"{loc} {k}: ICU 错误 {icu_errs[0]}")
                continue
            if src_params is not None and set(extract_params(val).keys()) != src_params:
                errors.append(f"{loc} {k}: 占位符与 zh-CN 不一致 {sorted(src_params)}")
                continue
            fp = I18N_DIR / loc / domain_relpath_for_key(k, proj.config)
            d = file_cache.setdefault(fp, _load_json_dict(fp))
            d[k] = val
            sd = state_cache.setdefault(loc, _load_json_dict(STATE_DIR / f"{loc}.json"))
            sd[k] = sha12(src_msgs[k])
            proj.messages.setdefault(loc, {})[k] = val
            touched.add(k)
            written[loc] = written.get(loc, 0) + 1
    for fp, d in file_cache.items():
        _save_domain_map(fp, d)
    for loc, sd in state_cache.items():
        write_json(STATE_DIR / f"{loc}.json", sd)
    for s in skipped:
        print(f"SKIP {s}")
    qa = _quality_issues(proj, touched)
    for q in qa:
        print(f"WARN {q}")
    if errors:
        print("\n".join(errors), file=sys.stderr)
    print(f"OK qi18n fill — 写入 {written or 0}，跳过 {len(skipped)}，错误 {len(errors)}，疑似未翻译 {len(qa)}")
    rc = _cmd_gen(args)
    return 1 if errors else rc


def _cmd_scan(args: argparse.Namespace) -> int:
    counts, details = scan_all(detail=args.detail)
    by_plat = summary_by_platform(counts)
    print("平台汇总（含硬编码 CJK 的文件数 / 行数）：")
    for p, (fc, lc) in by_plat.items():
        print(f"  {p:<12} {fc:4d} 文件 / {lc:5d} 行")
    if args.detail:
        for d in details[:120]:
            print(d)
    errs, notices = check_ratchet(ratchet=args.ratchet)
    for n in notices:
        print(n)
    if errs:
        print("\n".join(errs), file=sys.stderr)
        return 1
    return 0


def _cmd_stats(_args: argparse.Namespace) -> int:
    proj = load_project()
    src_keys = proj.all_source_keys()
    total = len(src_keys)
    print(f"真源总键数（{proj.source}）: {total}")
    plat_counts = {"web": 0, "go": 0, "flutter": 0, "android": 0}
    ns_counts: dict[str, int] = {}
    for k in src_keys:
        ns = k.split(".", 1)[0]
        ns_counts[ns] = ns_counts.get(ns, 0) + 1
        for p in proj.platforms_for_key(k):
            plat_counts[p] += 1
    print("按平台分发键数:", plat_counts)
    print("按命名空间键数:", dict(sorted(ns_counts.items())))
    print("\n各语种覆盖率：")
    for code in proj.visible_locales():
        cur = len(proj.messages.get(code, {}))
        pct = (cur * 100.0 / total) if total else 100.0
        st = proj.effective_status(code)
        extra = ""
        if proj.is_derived(code):
            extra = f"  自动转换 {cur - len(proj.overrides.get(code, {}))} / 例外覆盖 {len(proj.overrides.get(code, {}))}"
        print(f"  {code:<6} {cur:4d}/{total} ({pct:5.1f}%)  status={st}{extra}")
    stale = _collect_stale(proj)
    print(f"\n待复核（stale）: {len(stale)} 条；疑似未翻译: {len(_quality_issues(proj))} 条")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="qi18n", description="qing unified i18n v2 CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("gen").set_defaults(fn=_cmd_gen)

    p_chk = sub.add_parser("check")
    p_chk.add_argument("--strict", action="store_true")
    p_chk.add_argument("--release", action="store_true", help="缺译/过期/疑似未翻译升级为错误（preflight 使用）")
    p_chk.set_defaults(fn=_cmd_check)

    p_add = sub.add_parser("add")
    p_add.add_argument("key", nargs="?")
    p_add.add_argument("--zh", default="")
    p_add.add_argument("--zh-TW", dest="zh_TW", default="")
    p_add.add_argument("--en", default="")
    p_add.add_argument("--ja", default="")
    p_add.add_argument("--ko", default="")
    p_add.add_argument("--desc", default="")
    p_add.add_argument("--platforms", default="")
    p_add.add_argument("--batch", default="")
    p_add.set_defaults(fn=_cmd_add)

    p_set = sub.add_parser("set")
    p_set.add_argument("locale")
    p_set.add_argument("key")
    p_set.add_argument("text")
    p_set.set_defaults(fn=_cmd_set)

    p_rm = sub.add_parser("rm")
    p_rm.add_argument("key")
    p_rm.set_defaults(fn=_cmd_rm)

    p_st = sub.add_parser("stale")
    p_st.add_argument("--locale", default="")
    p_st.set_defaults(fn=_cmd_stale)

    p_rv = sub.add_parser("review")
    p_rv.add_argument("locale")
    p_rv.add_argument("--all", action="store_true")
    p_rv.add_argument("keys", nargs="*")
    p_rv.set_defaults(fn=_cmd_review)

    p_sc = sub.add_parser("scan")
    p_sc.add_argument("--ratchet", action="store_true")
    p_sc.add_argument("--detail", action="store_true")
    p_sc.set_defaults(fn=_cmd_scan)

    sub.add_parser("stats").set_defaults(fn=_cmd_stats)

    p_todo = sub.add_parser("todo")
    p_todo.add_argument("--out", default="")
    p_todo.add_argument("--locales", default="", help="逗号分隔，默认全部目标语种")
    p_todo.add_argument("--limit", type=int, default=0)
    p_todo.set_defaults(fn=_cmd_todo)

    p_fill = sub.add_parser("fill")
    p_fill.add_argument("file", nargs="?", default="")
    p_fill.set_defaults(fn=_cmd_fill)

    args = parser.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
