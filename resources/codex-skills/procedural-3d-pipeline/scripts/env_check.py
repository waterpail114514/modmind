#!/usr/bin/env python3
"""Detect installed 3D modeling pipeline tools and report the active capability tier.

Usage:
    python scripts/env_check.py [--json]

Tiers:
    Tier 0: Missing sculta (cannot compile .sculta geometry).
    Tier 1: sculta only (headless geometry, --strict watertight checks, quad/iso preview, STL/OBJ/GLB).
    Tier 2: sculta + Python (Pillow + numpy) (adds OBJ Z-up/Y-up fix, usemtl, Box UV, procedural PBR textures).
    Tier 3: Tier 2 + Blender (adds Bevel, Vertex-Color AO bake, PBR/Closest shader wiring, animation, BVHTree check).
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path


def find_executable(candidates: list[str], extra_paths: list[Path] | None = None) -> str | None:
    for name in candidates:
        hit = shutil.which(name)
        if hit:
            return hit
    for p in extra_paths or []:
        if p.exists():
            return str(p)
    return None


def probe_version(cmd: list[str]) -> str | None:
    try:
        out = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=10,
            check=False,
        )
        lines = [line.strip() for line in out.stdout.splitlines() if line.strip()]
        return lines[0] if lines else None
    except Exception:
        return None


def find_blender() -> str | None:
    env_override = os.environ.get("BLENDER_BIN")
    if env_override and Path(env_override).exists():
        return env_override
    extra: list[Path] = []
    if platform.system() == "Windows":
        for drive in ["C:", "D:", "E:"]:
            pf = Path(f"{drive}\\Program Files\\Blender Foundation")
            if pf.exists():
                for d in sorted(pf.glob("Blender*"), reverse=True):
                    extra.append(d / "blender.exe")
    elif platform.system() == "Darwin":
        extra.append(Path("/Applications/Blender.app/Contents/MacOS/Blender"))
    return find_executable(["blender", "blender.exe"], extra)


def check_environment() -> dict:
    sculta_bin = find_executable(["sculta.cmd", "sculta", "sculta.exe"])
    sculta_ver = probe_version([sculta_bin, "--version"]) if sculta_bin else None

    has_pil = importlib.util.find_spec("PIL") is not None
    has_numpy = importlib.util.find_spec("numpy") is not None

    blender_bin = find_blender()
    blender_ver = probe_version([blender_bin, "--version"]) if blender_bin else None

    if not sculta_bin:
        tier = 0
    elif not (has_pil and has_numpy):
        tier = 1
    elif not blender_bin:
        tier = 2
    else:
        tier = 3

    return {
        "os": platform.system(),
        "python": sys.version.split()[0],
        "tier": tier,
        "tools": {
            "sculta": {"available": bool(sculta_bin), "path": sculta_bin, "version": sculta_ver},
            "pillow": {"available": has_pil},
            "numpy": {"available": has_numpy},
            "blender": {"available": bool(blender_bin), "path": blender_bin, "version": blender_ver},
        },
        "install_hints": {
            "sculta": "npm install -g sculta-3d  (or install Rust binary from https://github.com/wrong-nebula/sculta)",
            "python_deps": "pip install pillow numpy",
            "blender": "Install Blender 4.x+ from https://www.blender.org/download/ and ensure `blender` is on PATH",
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Check procedural-3d-pipeline environment tier.")
    parser.add_argument("--json", action="store_true", help="Emit JSON output.")
    args = parser.parse_args()

    report = check_environment()
    if args.json:
        print(json.dumps(report, indent=2))
        return 0 if report["tier"] >= 1 else 1

    print(f"Environment Tier: Tier {report['tier']} ({report['os']}, Python {report['python']})")
    for name, info in report["tools"].items():
        status = "OK" if info["available"] else "MISSING"
        detail = info.get("version") or info.get("path") or ""
        print(f"  - {name:8s}: {status}" + (f" ({detail})" if detail else ""))

    if report["tier"] == 0:
        print("\nNext step: Install sculta -> " + report["install_hints"]["sculta"])
        return 1
    if report["tier"] == 1:
        print("\nTier 1 active (sculta-only). Optional upgrade for Tier 2: " + report["install_hints"]["python_deps"])
    elif report["tier"] == 2:
        print("\nTier 2 active (sculta + Python PBR/UV). Optional upgrade for Tier 3: " + report["install_hints"]["blender"])
    else:
        print("\nTier 3 active (Full sculta + Python + Headless Blender pipeline ready).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
