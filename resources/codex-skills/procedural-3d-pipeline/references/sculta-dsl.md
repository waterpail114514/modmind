# Sculta DSL & CLI Reference

`sculta` (`sculta-3d` WASM via npm or native Rust binary) is a pure-Rust headless 3D modeling engine. It compiles parametric pipe-DSL scripts in ~50–200ms with zero GPU required, enforces watertight manifold geometry, and renders instant orthographic/isometric previews.

## CLI Quick Reference

```bash
# Strict compile + multi-object scene OBJ + 4-view quad preview (1024px)
sculta eval --strict --scene --out raw_zup/model.obj --render preview_quad.png --size 1024 model.sculta

# Export directly to GLB or 3D-print STL
sculta eval --strict --out model.glb model.sculta
sculta eval --strict --out model.stl model.sculta

# Isometric preview
sculta eval --strict --render preview_iso.png --iso --size 1024 model.sculta
```

Always check the `--strict` report: target **`WT=ok NM=0 B=0`** (watertight, 0 non-manifold edges, 0 boundary edges).

## Core DSL Patterns

```sculta
# Comments ALWAYS use '#' (never '//' or '/* */')

# Reusable material helper functions (single-line `def fn(m) = ...`, NOT Python colon blocks)
def steel_plate(m) = m | mat("steel_plate", color=(0.30, 0.32, 0.36), metallic=0.45, roughness=0.55) | flat()
def brass_trim(m)  = m | mat("brass_trim",  color=(0.76, 0.58, 0.25), metallic=0.72, roughness=0.38) | flat()
def core_glow(m)   = m | mat("emissive_cyan", color=(0.45, 0.94, 1.00), metallic=0.05, roughness=0.15, emissive=(0.40, 0.95, 1.00)) | flat()

# Primitives & pipe transforms (Z-up coordinate system)
# box(x, y, z, z0=...), cyl(radius, height), sphere(radius), cone(r1, r2, h), torus(R, r)
# Pipe ops: move(x,y,z), rot(rx,ry,rz), scale(sx,sy,sz), cut(other), add(other),
#           radial(count), array(count, (dx, dy, dz)), mirror(axis), flat(), smooth()

# Helper functions MUST wrap the expression: fn(expr), NOT expr | fn()
base_block = steel_plate(box(4.0, 4.0, 0.8) | move(0, 0, 0.4))

# Separate static and animated sub-assemblies using section markers
# PART A: STATIC
frame_pillars = steel_plate(
  box(0.4, 0.4, 4.0) | move(1.6, 1.6, 2.4) | radial(4)
)

# PART B: ANIMATED_RING
rotor_ring = brass_trim(
  cyl(1.4, 0.35) | cut(cyl(1.15, 0.5)) | move(0, 0, 2.4)
)

# PART C: ANIMATED_CORE
energy_core = core_glow(
  sphere(0.75) | move(0, 0, 2.4)
)
```

## Critical Guardrails (Avoid Repeated Failures)

1. **Comments are `#` only**: `//` throws `ERR: unexpected character '/'`.
2. **Custom `def` calls cannot be piped**: Write `steel_plate(box(1,1,1))`. Writing `box(1,1,1) | steel_plate()` fails with `unknown pipeline op`.
3. **No UTF-8 BOM on Windows**: PowerShell 5.1 `Set-Content -Encoding UTF8` prepends `\uFEFF`, causing `ERR: line 1: unexpected character '\ufeff'`. Always write `.sculta` files with Python `encoding="utf-8"` or PowerShell `[System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding $false))`.
4. **Raw OBJ is Z-up and lacks `usemtl` / Box UVs**: Always run `python scripts/sculta_postprocess.py` before importing into Blender or Y-up game engines (Minecraft, Unity, Godot, glTF).
5. **Sub-assembly separation**: Keep static frames and each independently rotating/translating mechanism in separate `.sculta` parts (or `# PART` sections) from the start so downstream rigging and `BVHTree` checks require zero manual mesh splitting.

## Style Presets

| Preset | Target Engine / Use | Up Axis | Detail Scale | Bevel | Texture Sampling |
|---|---|---|---|---|---|
| `voxel-pixel` | Minecraft, Blockbench, Stylized Low-Poly | `y` | 1 unit = 1 block (1m); snap major forms to `1/16` or `1/32` grid | `0.015–0.02m`, 1 segment (crisp chamfer) | `Closest` (nearest-neighbor), 16–64px tiled PBR / LabPBR |
| `hard-surface` | Unity, Godot, Unreal, Sci-Fi Props | `y` (Unreal: `z`) | Real-world meters; layered armor plates, recessed cavities, fasteners | `0.008–0.025m`, 2–3 segments | `Linear`, 512–2048px PBR (Albedo/Normal/Roughness/Metallic) |
| `3d-print` | FDM / SLA Resin (`STL`) | `z` | Real-world mm (or m scaled on export); min wall thickness >= 1.2mm | `0.002–0.005m` (strength fillets) | None (clay preview; strictly `WT=ok NM=0 B=0`) |
