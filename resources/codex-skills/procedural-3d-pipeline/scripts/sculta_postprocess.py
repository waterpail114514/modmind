#!/usr/bin/env python3
"""Post-process raw sculta OBJ output for game engines and Blender.

Why this script exists:
- Raw `sculta eval --scene --out model.obj` exports Z-up geometry without `usemtl`
  statements or clean tiled UVs, causing models to import sideways and white in Blender
  or Y-up engines (Minecraft, Unity, Godot, glTF).
- This script parses material assignments from the `.sculta` source, converts axes
  when requested, injects `mtllib` + `usemtl`, and generates face-aligned Box UVs.

Usage:
    python scripts/sculta_postprocess.py \
        --sculta model.sculta \
        --raw-obj raw_zup/model.obj \
        --out-obj model.obj \
        --mtl model.mtl \
        --up y \
        --uv-scale 1.0
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path
import numpy as np


def strip_utf8_bom(path: Path) -> bool:
    """Remove UTF-8 BOM if present (Windows PowerShell 5.1 Set-Content -Encoding UTF8 trap)."""
    raw = path.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        path.write_bytes(raw[3:])
        return True
    return False


def parse_sculta_materials(sculta_text: str) -> dict[str, str]:
    """Extract object -> material mappings from .sculta source.

    Supports two common patterns:
      1. Helper wrapper:   `part_name = steel_beam(box(1, 1, 1))`
      2. Inline mat pipe:  `part_name = box(1, 1, 1) | mat("steel_beam")`
         or                `part_name = ... | mat(steel_beam)`
    """
    mats: dict[str, str] = {}

    # Pattern 1: assignment calling a helper function (exclude built-in primitives/ops)
    builtins = {
        "box", "cyl", "cylinder", "sphere", "cone", "torus", "prism", "wedge",
        "capsule", "union", "diff", "intersect", "group", "scene", "mesh",
    }
    for m in re.finditer(r"^([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\(", sculta_text, re.M):
        obj_name, fn_name = m.group(1), m.group(2)
        if not obj_name.startswith("_") and fn_name not in builtins:
            mats[obj_name] = fn_name

    # Pattern 2: explicit `| mat("name")` or `| mat(name)` overrides Pattern 1
    for m in re.finditer(
        r'^([A-Za-z_]\w*)\s*=.*?\|\s*mat\(\s*["\']?([A-Za-z0-9_\-]+)["\']?\s*\)',
        sculta_text,
        re.M,
    ):
        obj_name, mat_name = m.group(1), m.group(2)
        if not obj_name.startswith("_"):
            mats[obj_name] = mat_name

    return mats


def box_project_uv(verts_np: np.ndarray, uv_scale: float) -> np.ndarray:
    """Compute world-space box-projected UVs aligned to the dominant face normal."""
    n = np.cross(verts_np[1] - verts_np[0], verts_np[2] - verts_np[0])
    axis = int(np.argmax(np.abs(n)))
    uv = verts_np[:, [(2, 1), (0, 2), (0, 1)][axis]].copy()
    sign = 1.0 if n[axis] >= 0 else -1.0
    uv[:, 0] *= sign * (1.0 if axis == 2 else -1.0)
    return uv * uv_scale


def postprocess_obj(
    sculta_path: Path | None,
    raw_obj_path: Path,
    out_obj_path: Path,
    mtl_name: str | None,
    up_axis: str,
    uv_scale: float,
    default_mat: str,
) -> dict[str, int]:
    mats: dict[str, str] = {}
    if sculta_path and sculta_path.exists():
        strip_utf8_bom(sculta_path)
        mats = parse_sculta_materials(sculta_path.read_text(encoding="utf-8"))

    verts: list[tuple[float, float, float]] = []
    out_lines: list[str] = []
    if mtl_name:
        out_lines.append(f"mtllib {mtl_name}")

    vt_count = 0
    face_count = 0
    obj_count = 0

    for line in raw_obj_path.read_text(encoding="utf-8").splitlines():
        if line.startswith("o "):
            obj_name = line.split()[1]
            mat_name = mats.get(obj_name, default_mat)
            out_lines.append(line)
            out_lines.append(f"usemtl {mat_name}")
            obj_count += 1
        elif line.startswith("v "):
            x, y, z = map(float, line.split()[1:4])
            if up_axis.lower() == "y":
                # Convert sculta Z-up -> Y-up: (x, y, z) -> (x, z, -y)
                vx, vy, vz = x, z, -y
            else:
                vx, vy, vz = x, y, z
            verts.append((vx, vy, vz))
            out_lines.append(f"v {vx:.6f} {vy:.6f} {vz:.6f}")
        elif line.startswith("f "):
            ids = [int(tok.split("/")[0]) for tok in line.split()[1:]]
            face_verts = np.array([verts[i - 1] for i in ids], dtype=np.float64)
            uvs = box_project_uv(face_verts, uv_scale)
            face_tokens = ["f"]
            for v_idx, (u, w) in zip(ids, uvs):
                vt_count += 1
                out_lines.append(f"vt {u:.6f} {w:.6f}")
                face_tokens.append(f"{v_idx}/{vt_count}")
            out_lines.append(" ".join(face_tokens))
            face_count += 1

    out_obj_path.parent.mkdir(parents=True, exist_ok=True)
    out_obj_path.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    return {"objects": obj_count, "vertices": len(verts), "faces": face_count, "uvs": vt_count}


def main() -> int:
    parser = argparse.ArgumentParser(description="Post-process sculta OBJ with axis fix, usemtl, and Box UVs.")
    parser.add_argument("--sculta", type=Path, default=None, help="Source .sculta file for material lookup.")
    parser.add_argument("--raw-obj", type=Path, required=True, help="Raw Z-up OBJ exported by sculta.")
    parser.add_argument("--out-obj", type=Path, required=True, help="Output processed OBJ path.")
    parser.add_argument("--mtl", type=str, default=None, help="MTL filename referenced via mtllib.")
    parser.add_argument("--up", choices=["y", "z"], default="y", help="Target up-axis (y for MC/Unity/Godot/glTF, z for Unreal/CAD/STL).")
    parser.add_argument("--uv-scale", type=float, default=1.0, help="Box-projection UV scale (tiles per unit).")
    parser.add_argument("--default-mat", type=str, default="default_mat", help="Fallback material name.")
    args = parser.parse_args()

    stats = postprocess_obj(
        sculta_path=args.sculta,
        raw_obj_path=args.raw_obj,
        out_obj_path=args.out_obj,
        mtl_name=args.mtl,
        up_axis=args.up,
        uv_scale=args.uv_scale,
        default_mat=args.default_mat,
    )
    print(f"Processed {args.out_obj}: {stats}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
