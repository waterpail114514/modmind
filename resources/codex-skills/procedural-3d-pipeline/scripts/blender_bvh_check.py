#!/usr/bin/env python3
"""Verify zero geometric clipping between Blender collections across an entire animation loop.

Usage:
    blender --background --python scripts/blender_bvh_check.py -- \
        --blend model_animated.blend \
        --collections Frame_Static,Ring_Outer,Core_Inner \
        --start 1 \
        --end 241 \
        --step 1
"""

from __future__ import annotations

import argparse
import itertools
import sys
from pathlib import Path

import bpy
from mathutils.bvhtree import BVHTree


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Frame-by-frame BVHTree zero-clipping verifier.")
    parser.add_argument("--blend", type=Path, required=True, help="Path to animated .blend file.")
    parser.add_argument(
        "--collections",
        type=str,
        required=True,
        help="Comma-separated collection names to test pairwise for overlap.",
    )
    parser.add_argument("--start", type=int, default=1, help="First frame to check (inclusive).")
    parser.add_argument("--end", type=int, default=241, help="Last frame to check (inclusive; include loop endpoint).")
    parser.add_argument("--step", type=int, default=1, help="Frame stride (1 = every frame).")
    parser.add_argument("--max-errors", type=int, default=10, help="Stop after reporting this many collisions.")
    return parser.parse_args(argv)


def build_world_bvh(collection: bpy.types.Collection, depsgraph: bpy.types.Depsgraph) -> BVHTree:
    points = []
    faces = []
    for obj in collection.all_objects:
        if obj.type != "MESH" or obj.hide_viewport:
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        mesh.calc_loop_triangles()
        offset = len(points)
        mw = eval_obj.matrix_world
        points.extend(mw @ v.co for v in mesh.vertices)
        faces.extend(tuple(offset + i for i in tri.vertices) for tri in mesh.loop_triangles)
        eval_obj.to_mesh_clear()
    return BVHTree.FromPolygons(points, faces, all_triangles=True)


def main() -> int:
    args = parse_args()
    bpy.ops.wm.open_mainfile(filepath=str(args.blend))
    scene = bpy.context.scene

    col_names = [c.strip() for c in args.collections.split(",") if c.strip()]
    if len(col_names) < 2:
        raise ValueError("Provide at least two collections to check pairwise collisions.")

    cols: dict[str, bpy.types.Collection] = {}
    for name in col_names:
        if name not in bpy.data.collections:
            raise KeyError(f"Collection not found in blend file: {name}")
        cols[name] = bpy.data.collections[name]

    pairs = list(itertools.combinations(col_names, 2))
    collisions: list[tuple[int, str, str]] = []

    for frame in range(args.start, args.end + 1, args.step):
        scene.frame_set(frame)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        trees = {name: build_world_bvh(col, depsgraph) for name, col in cols.items()}
        for a, b in pairs:
            if trees[a].overlap(trees[b]):
                collisions.append((frame, a, b))
                print(f"CLIPPING at frame {frame}: {a} <-> {b}", flush=True)
                if len(collisions) >= args.max_errors:
                    print(f"Stopped after {len(collisions)} collisions.", flush=True)
                    return 1

    if collisions:
        print(f"FAILED: {len(collisions)} collision(s) detected.", flush=True)
        return 1

    print(
        f"PASSED: 0 collisions across frames {args.start}..{args.end} (step={args.step}) "
        f"for collections {col_names}.",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
