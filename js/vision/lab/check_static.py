#!/usr/bin/env python3
"""Static checks for js/vision/** and vision-lab.html.

    python check_static.py        # from this directory or with an absolute path

Verifies: files exist, every relative import resolves, no network/external
imports, the contract's exports are present, no persistence APIs.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]  # .../xmas-gesture
VISION = ROOT / "js" / "vision"
LAB = ROOT / "vision-lab.html"

REQUIRED = [
    VISION / "hand.js",
    VISION / "cv" / "classify.js",
    VISION / "cv" / "features.js",
    VISION / "cv" / "mask.js",
    VISION / "cv" / "skin.js",
    VISION / "cv" / "util.js",
    VISION / "lab" / "shapes.js",
    VISION / "lab" / "raster.js",
    VISION / "lab" / "selftest-core.js",
    LAB,
]

# Only real import statements: `import ... from 'x'`, `import 'x'`, `export ... from 'x'`.
IMPORT_RE = re.compile(
    r"""(?m)^\s*(?:import|export)\s+[^;\n]*?\bfrom\s*['"]([^'"]+)['"]"""
    r"""|^\s*import\s*['"]([^'"]+)['"]"""
    r"""|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)"""
)
def imports_of(text):
    return [next(g for g in m.groups() if g) for m in IMPORT_RE.finditer(text)]

errors = []
warnings = []


def check_files():
    for p in REQUIRED:
        if not p.exists():
            errors.append(f"missing file: {p.relative_to(ROOT)}")


def js_files():
    return sorted(p for p in VISION.rglob("*.js"))


def check_imports():
    for f in js_files():
        text = f.read_text(encoding="utf-8")
        for spec in imports_of(text):
            if not spec.startswith("."):
                errors.append(f"{f.relative_to(ROOT)}: non-relative import {spec!r}")
                continue
            target = (f.parent / spec).resolve()
            if not target.exists():
                errors.append(f"{f.relative_to(ROOT)}: unresolved import {spec!r}")
    # the lab's inline module
    html = LAB.read_text(encoding="utf-8")
    for spec in imports_of(html):
        if not spec.startswith("."):
            errors.append(f"vision-lab.html: non-relative import {spec!r}")
            continue
        if not (ROOT / spec).resolve().exists():
            errors.append(f"vision-lab.html: unresolved import {spec!r}")


def check_network():
    for p in list(js_files()) + [LAB]:
        text = p.read_text(encoding="utf-8")
        for m in re.finditer(r"https?://[^\s'\"<>)]+", text):
            url = m.group(0)
            # local server URLs in a comment are fine, remote ones are not
            if "127.0.0.1" in url or "localhost" in url:
                warnings.append(f"{p.relative_to(ROOT)}: local url {url}")
            else:
                errors.append(f"{p.relative_to(ROOT)}: external url {url}")


def check_contract_exports():
    hand = (VISION / "hand.js").read_text(encoding="utf-8")
    for name in ["createHandSensor"]:
        if f"export function {name}" not in hand:
            errors.append(f"hand.js: missing export function {name}")
    for prop in ["mount", "start", "stop", "calibrate", "setHoldMs", "setSensitivity", "on", "dispose"]:
        if not re.search(rf"\b{prop}[,:]", hand):
            errors.append(f"hand.js: missing member {prop}")
    cls = (VISION / "cv" / "classify.js").read_text(encoding="utf-8")
    if "export function classifyMask" not in cls:
        errors.append("classify.js: missing export function classifyMask")
    for gid in ["n0", "n5", "ok", "thumbUp", "openBoth", "heart", "pray", "antlers", "wave", "burst"]:
        if f"'{gid}'" not in cls and f'"{gid}"' not in cls:
            errors.append(f"classify.js: gesture id {gid} not referenced")


def check_no_storage():
    for p in list(js_files()) + [LAB]:
        text = p.read_text(encoding="utf-8")
        for bad in ["localStorage", "sessionStorage", "indexedDB", "fetch(", "XMLHttpRequest"]:
            if bad in text:
                errors.append(f"{p.relative_to(ROOT)}: uses {bad}")


def main():
    check_files()
    check_imports()
    check_network()
    check_contract_exports()
    check_no_storage()

    for p in REQUIRED:
        if p.exists():
            print(f"  ok  {p.relative_to(ROOT)}  ({p.stat().st_size} bytes)")
    for w in warnings:
        print(f"  .. {w}")
    if errors:
        print("\nFAILED")
        for e in errors:
            print("  !! " + e)
        return 1
    print("\nPASSED static checks")
    return 0


if __name__ == "__main__":
    sys.exit(main())


