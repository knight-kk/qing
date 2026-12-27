"""i18n v2 data model: registry, config, sources, metadata, state, naming, fallback."""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import json
from pathlib import Path
import re
from typing import Any

from .pseudo import pseudolocalize

ROOT = Path(__file__).resolve().parent.parent.parent
I18N_DIR = ROOT / "i18n"
META_DIR = I18N_DIR / "meta"
STATE_DIR = I18N_DIR / ".state"
LOCALES_JSON = I18N_DIR / "locales.json"
CONFIG_JSON = I18N_DIR / "config.json"

SEGMENT_RE = re.compile(r"^[a-z][a-z0-9_]*$")
_OPENCC_CACHE: dict[str, Any] = {}
ALL_PLATFORMS = ("web", "go", "flutter", "android")


def sha12(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")


def format_json(data: Any, sort_keys: bool = True) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=sort_keys) + "\n"


def validate_key_name(key: str) -> list[str]:
    parts = key.split(".")
    if len(parts) < 2 or len(parts) > 5:
        return [f"键 '{key}' 段数必须在 2..5 之间"]
    for p in parts:
        if not SEGMENT_RE.match(p):
            return [f"键 '{key}' 段 '{p}' 不符合 [a-z][a-z0-9_]* 命名规则"]
    return []


def _to_pascal(seg: str) -> str:
    return "".join(w.capitalize() for w in seg.split("_") if w)


def key_to_go_const(key: str) -> str:
    return "Key" + "".join(_to_pascal(p) for p in key.split("."))


def strip_ns_prefix(key: str, ns_cfg: dict[str, Any]) -> str:
    if ns_cfg.get("stripPrefix"):
        idx = key.find(".")
        if idx >= 0:
            return key[idx + 1 :]
    return key


def key_to_web(key: str, config: dict[str, Any]) -> str:
    ns = key.split(".", 1)[0]
    ns_cfg = config["namespaces"].get(ns, {})
    return strip_ns_prefix(key, ns_cfg)


def key_to_dart_getter(key: str, config: dict[str, Any]) -> str:
    ns = key.split(".", 1)[0]
    ns_cfg = config["namespaces"].get(ns, {})
    raw = strip_ns_prefix(key, ns_cfg)
    tokens = [w for seg in raw.split(".") for w in seg.split("_") if w]
    if not tokens:
        return raw
    return tokens[0].lower() + "".join(t.capitalize() for t in tokens[1:])


def key_to_android_name(key: str, config: dict[str, Any]) -> str:
    ns = key.split(".", 1)[0]
    ns_cfg = config["namespaces"].get(ns, {})
    raw = strip_ns_prefix(key, ns_cfg)
    return raw.replace(".", "_")


def domain_relpath_for_key(key: str, config: dict[str, Any]) -> str:
    parts = key.split(".")
    ns = parts[0]
    ns_cfg = config["namespaces"].get(ns, {})
    if ns_cfg.get("split") and len(parts) >= 2:
        return f"{ns}/{parts[1]}.json"
    return f"{ns}.json"


@dataclass
class LocaleEntry:
    code: str
    native: str
    flutter: str | None
    android: str | None
    fallback: list[str]
    match: list[str]
    status: str = "beta"
    pseudo: bool = False
    hidden: bool = False
    # Derived locales are machine-converted from another locale (e.g. zh-TW from zh-CN via OpenCC);
    # only hand-tuned exceptions live on disk as overrides.
    derive: dict[str, Any] | None = None


@dataclass
class I18nProject:
    source: str
    system_fallback: str
    order: list[str]
    locales: list[LocaleEntry]
    config: dict[str, Any]
    messages: dict[str, dict[str, str]] = field(default_factory=dict)
    key_files: dict[str, dict[str, str]] = field(default_factory=dict)  # loc -> key -> relpath
    meta: dict[str, dict[str, Any]] = field(default_factory=dict)
    meta_files: dict[str, str] = field(default_factory=dict)  # key -> relpath
    state: dict[str, dict[str, str]] = field(default_factory=dict)  # loc -> key -> sha12
    overrides: dict[str, dict[str, str]] = field(default_factory=dict)  # derived loc -> key -> text
    derived_auto: dict[str, dict[str, str]] = field(default_factory=dict)  # derived loc -> key -> converted text
    load_errors: list[str] = field(default_factory=list)

    def is_derived(self, code: str) -> bool:
        entry = self.locale_map().get(code)
        return bool(entry and entry.derive)

    def locale_map(self) -> dict[str, LocaleEntry]:
        return {l.code: l for l in self.locales}

    def visible_locales(self) -> list[str]:
        lm = self.locale_map()
        return [c for c in self.order if c in lm and not lm[c].hidden]

    def effective_status(self, code: str) -> str:
        lm = self.locale_map()
        entry = lm.get(code)
        if not entry:
            return "beta"
        if entry.pseudo:
            return "beta"
        if code == self.source:
            return "stable"
        src_keys = set(self.messages.get(self.source, {}).keys())
        if not src_keys:
            return entry.status
        cur_keys = set(self.messages.get(code, {}).keys())
        if len(src_keys - cur_keys) == 0 and entry.status == "stable":
            return "stable"
        return "beta" if len(src_keys - cur_keys) > 0 else entry.status

    def platforms_for_key(self, key: str) -> list[str]:
        m = self.meta.get(key, {})
        if isinstance(m.get("platforms"), list):
            return [p for p in m["platforms"] if p in ALL_PLATFORMS]
        ns = key.split(".", 1)[0]
        ns_cfg = self.config.get("namespaces", {}).get(ns, {})
        return list(ns_cfg.get("platforms", []))

    def resolve_message(self, code: str, key: str) -> str:
        lm = self.locale_map()
        entry = lm.get(code)
        if entry and entry.pseudo:
            base_val = self.resolve_message(entry.fallback[0] if entry.fallback else "en", key)
            return pseudolocalize(base_val)
        cur = self.messages.get(code, {})
        if key in cur and cur[key] != "":
            return cur[key]
        if entry:
            for fb in entry.fallback:
                fb_val = self.resolve_message(fb, key)
                if fb_val != "":
                    return fb_val
        src = self.messages.get(self.source, {})
        return src.get(key, "")

    def all_source_keys(self) -> list[str]:
        return sorted(self.messages.get(self.source, {}).keys())


def load_project() -> I18nProject:
    errors: list[str] = []
    if not LOCALES_JSON.is_file():
        raise FileNotFoundError(f"Missing {LOCALES_JSON}")
    if not CONFIG_JSON.is_file():
        raise FileNotFoundError(f"Missing {CONFIG_JSON}")

    reg = json.loads(LOCALES_JSON.read_text(encoding="utf-8"))
    cfg = json.loads(CONFIG_JSON.read_text(encoding="utf-8"))

    locales: list[LocaleEntry] = []
    for item in reg["locales"]:
        locales.append(
            LocaleEntry(
                code=item["code"],
                native=item["native"],
                flutter=item.get("flutter"),
                android=item.get("android"),
                fallback=list(item.get("fallback", [])),
                match=list(item.get("match", [])),
                status=item.get("status", "beta"),
                pseudo=bool(item.get("pseudo", False)),
                hidden=bool(item.get("hidden", False)),
                derive=item.get("derive") or None,
            )
        )

    proj = I18nProject(
        source=reg["source"],
        system_fallback=reg["systemFallback"],
        order=list(reg["order"]),
        locales=locales,
        config=cfg,
        load_errors=errors,
    )

    for entry in locales:
        if entry.pseudo or entry.derive:
            continue
        loc_dir = I18N_DIR / entry.code
        proj.messages[entry.code] = {}
        proj.key_files[entry.code] = {}
        if not loc_dir.is_dir():
            continue
        for fp in sorted(loc_dir.rglob("*.json")):
            rel = fp.relative_to(loc_dir).as_posix()
            try:
                data = json.loads(fp.read_text(encoding="utf-8"))
            except Exception as exc:
                errors.append(f"[source] JSON 解析失败 i18n/{entry.code}/{rel}: {exc}")
                continue
            if not isinstance(data, dict):
                errors.append(f"[source] 顶层必须是对象: i18n/{entry.code}/{rel}")
                continue
            for k, v in data.items():
                if not isinstance(v, str):
                    errors.append(f"[source] i18n/{entry.code}/{rel} 键 '{k}' 值不是字符串")
                    continue
                if k in proj.messages[entry.code]:
                    errors.append(
                        f"[source] 重复键 '{k}' 同时出现在 i18n/{entry.code}/{proj.key_files[entry.code][k]} 和 {rel}"
                    )
                proj.messages[entry.code][k] = v
                proj.key_files[entry.code][k] = rel

    if META_DIR.is_dir():
        for fp in sorted(META_DIR.rglob("*.json")):
            rel = fp.relative_to(META_DIR).as_posix()
            try:
                data = json.loads(fp.read_text(encoding="utf-8"))
            except Exception as exc:
                errors.append(f"[meta] JSON 解析失败 i18n/meta/{rel}: {exc}")
                continue
            if not isinstance(data, dict):
                errors.append(f"[meta] 顶层必须是对象: i18n/meta/{rel}")
                continue
            for k, v in data.items():
                if not isinstance(v, dict):
                    errors.append(f"[meta] i18n/meta/{rel} 键 '{k}' 值不是对象")
                    continue
                proj.meta[k] = v
                proj.meta_files[k] = rel

    for entry in locales:
        if entry.derive and not entry.pseudo:
            _load_derived(proj, entry, errors)

    if STATE_DIR.is_dir():
        for entry in locales:
            if entry.pseudo or entry.code == proj.source:
                continue
            sp = STATE_DIR / f"{entry.code}.json"
            if sp.is_file():
                try:
                    data = json.loads(sp.read_text(encoding="utf-8"))
                    if isinstance(data, dict):
                        proj.state[entry.code] = {str(k): str(v) for k, v in data.items()}
                except Exception as exc:
                    errors.append(f"[state] JSON 解析失败 i18n/.state/{entry.code}.json: {exc}")

    return proj


def derive_paths(entry: LocaleEntry) -> tuple[Path, Path]:
    d = entry.derive or {}
    terms = I18N_DIR / str(d.get("terms") or f"{entry.code}.terms.json")
    overrides = I18N_DIR / str(d.get("overrides") or f"{entry.code}.overrides.json")
    return terms, overrides


def make_converter(entry: LocaleEntry, errors: list[str]):
    """Return text -> derived text, or None when the engine is unavailable."""
    d = entry.derive or {}
    engine = d.get("engine", "opencc")
    if engine != "opencc":
        errors.append(f"[derive] {entry.code} 不支持的派生引擎 '{engine}'")
        return None
    cfg = str(d.get("config", "s2twp"))
    want = str(d.get("engineVersion", "")).strip()
    try:
        import opencc  # type: ignore
        from importlib.metadata import version as _pkg_version
    except ImportError:
        pin = f"=={want}" if want else ""
        errors.append(f"[derive] {entry.code} 需要 OpenCC：pip install opencc{pin}")
        return None
    try:
        got = _pkg_version("opencc")
    except Exception:
        got = ""
    # Different dictionary versions produce different text, which would show up as drift in generated catalogs.
    if want and got and got != want:
        errors.append(f"[derive] OpenCC 版本 {got} 与约定 {want} 不一致：pip install opencc=={want}")
        return None
    cc = _OPENCC_CACHE.get(cfg)
    if cc is None:
        cc = opencc.OpenCC(cfg)
        _OPENCC_CACHE[cfg] = cc
    terms_path, _ = derive_paths(entry)
    rules: list[tuple[re.Pattern[str], str]] = []
    if terms_path.is_file():
        try:
            raw = json.loads(terms_path.read_text(encoding="utf-8"))
            for item in raw:
                rules.append((re.compile(item[0]), item[1]))
        except Exception as exc:
            errors.append(f"[derive] 术语补丁表解析失败 {terms_path.name}: {exc}")
            return None

    def convert(text: str) -> str:
        out = cc.convert(text)
        for rx, repl in rules:
            out = rx.sub(repl, out)
        return out

    return convert


def _load_derived(proj: I18nProject, entry: LocaleEntry, errors: list[str]) -> None:
    base = str((entry.derive or {}).get("from", proj.source))
    src_msgs = proj.messages.get(base, {})
    _, ov_path = derive_paths(entry)
    overrides: dict[str, str] = {}
    if ov_path.is_file():
        try:
            data = json.loads(ov_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                overrides = {str(k): str(v) for k, v in data.items()}
            else:
                errors.append(f"[derive] 顶层必须是对象: i18n/{ov_path.name}")
        except Exception as exc:
            errors.append(f"[derive] JSON 解析失败 i18n/{ov_path.name}: {exc}")
    proj.overrides[entry.code] = overrides
    convert = make_converter(entry, errors)
    auto: dict[str, str] = {}
    msgs: dict[str, str] = {}
    if convert is not None:
        for k, v in src_msgs.items():
            auto[k] = convert(v)
            msgs[k] = overrides.get(k) or auto[k]
    proj.derived_auto[entry.code] = auto
    proj.messages[entry.code] = msgs
    proj.key_files[entry.code] = dict(proj.key_files.get(base, {}))
