---
name: procedural-3d-pipeline
description: Use when creating, refining, texturing, rigging, or exporting procedural 3D models via code (sculta, headless Blender, Python) for voxel/pixel-art games (Minecraft, Blockbench), hard-surface game assets (Unity, Godot, Unreal, GLB/OBJ), or 3D printing (STL), or when fixing white/sideways OBJ imports, blurry pixel textures, missing AO depth, or animated mesh clipping.
---

# Procedural 3D Modeling & Lookdev Pipeline

Code-first, headless 3D asset production using `sculta` (pure-Rust parametric modeling), Python post-processing, and headless Blender lookdev—adapting automatically to the tools installed on the machine.

## Capability Tiers (Detect First)

Run the environment check before starting:

```bash
python scripts/env_check.py
```

| Tier | Installed Tools | What Runs |
|---|---|---|
| **Tier 1** | `sculta` only | Parametric `.sculta` modeling, `--strict` watertight check (`WT=ok NM=0 B=0`), instant `quad`/`iso` PNG preview, `.stl`/`.glb`/`.obj` export |
| **Tier 2** | `sculta` + Python (`pillow`, `numpy`) | Tier 1 + BOM-free UTF-8 enforcement, `.sculta` material parsing (`usemtl`), Z-up/Y-up axis conversion, Box UV projection, procedural PBR texture generation |
| **Tier 3** | Tier 2 + `blender` (4.x+) | Tier 2 + `dissolve_limit` + angle-limited `Bevel`, cross-part Cycles Vertex-Color `AO_Bake`, `Closest`/`Linear` PBR shader wiring, procedural animation drivers, `BVHTree` zero-clipping check, 38° hero studio render |

Degrade cleanly to the highest available tier; never fail just because Blender is absent.

## Style Presets

Pick a preset matching the user's target before writing geometry (details in [references/sculta-dsl.md](references/sculta-dsl.md)):

- **`voxel-pixel`** (Minecraft, Blockbench, stylized low-poly): Y-up, 1 unit = 1m/block, 1-segment chamfer bevel (`0.015–0.02m`), **`Closest`** texture filtering, 16–64px tiled PBR/LabPBR textures.
- **`hard-surface`** (Unity, Godot, Unreal, sci-fi/industrial props): Y-up (Z-up for Unreal), 2–3 segment bevel (`0.008–0.025m`), **`Linear`** filtering, standard PBR maps.
- **`3d-print`** (FDM/SLA): Z-up, strict `WT=ok NM=0 B=0`, no textures/UVs, export `.stl`.

## End-to-End Workflow

1. **Detect tier & lock silhouette**
   - Run `python scripts/env_check.py`.
   - Separate static frames and each moving sub-assembly into distinct `.sculta` parts/sections (`# PART A`, `# PART B`, ...) from the start.
2. **Compile & validate geometry (`sculta`)**
   - Write `.sculta` as **BOM-free UTF-8** (never PowerShell `Set-Content -Encoding UTF8`).
   - Compile with strict manifold validation and 4-view preview:
     ```bash
     sculta eval --strict --scene --out raw_zup/model.obj --render preview_quad.png --size 1024 model.sculta
     ```
   - Inspect `preview_quad.png` with `read_file` before moving to materials.
3. **Post-process OBJ & materials (Tier 2+)**
   - Raw `sculta` OBJ is Z-up with no `usemtl` and no tiled UVs. Run:
     ```bash
     python scripts/sculta_postprocess.py --sculta model.sculta --raw-obj raw_zup/model.obj --out-obj model.obj --mtl model.mtl --up y --uv-scale 1.0
     ```
4. **Headless Blender lookdev, AO bake & export (Tier 3)**
   - Run `blender_lookdev.py` for clean bevels, cross-part Vertex-Color `AO_Bake` (preserves crisp tiled textures while adding deep crevice shadows), studio hero render (38° low-angle perspective + optional scale figure), and clean `.blend`/`.glb`/`.obj`/`.stl` exports:
     ```bash
     blender --background --python scripts/blender_lookdev.py -- \
       --input model.obj --textures ./textures --style pixel --up y \
       --bevel-width 0.018 --ao-distance 1.2 --scale-figure 1.8 \
       --render hero_preview.png --export-blend out/model.blend --export-glb out/model.glb
     ```
   - See [references/blender-lookdev.md](references/blender-lookdev.md) for LabPBR wiring and procedural animation drivers.
5. **Verify zero clipping for animated models (Tier 3)**
   - For any moving/rotating assembly, run frame-by-frame `BVHTree` verification across `1..N+1`:
     ```bash
     blender --background --python scripts/blender_bvh_check.py -- \
       --blend out/model_animated.blend --collections Frame_Static,Ring_Outer,Core_Inner --start 1 --end 241
     ```
6. **Mandatory visual critique**
   - Always inspect the rendered PNG with `read_file` against [references/visual-critique.md](references/visual-critique.md) before presenting the asset as done.

## Common Mistakes & Guardrails

| Failure | Cause | Fix |
|---|---|---|
| `ERR: unexpected character '/'` | Used `//` comments in `.sculta` | Use `#` comments only |
| `ERR: unexpected character ':'` | Wrote Python-style `def fn(g):` block | Use single-line `def fn(m) = m \| ...` |
| `ERR: unknown pipeline op` | Piped a custom `def` function (`x \| my_mat()`) | Wrap as a call: `my_mat(x)` |
| `ERR: unexpected character '\ufeff'` | PowerShell 5.1 `Set-Content -Encoding UTF8` wrote a BOM | Write UTF-8 without BOM (Python `encoding="utf-8"` or `.NET UTF8Encoding($false)`) |
| White / sideways model in Blender | Imported raw `sculta` OBJ directly | Run `python scripts/sculta_postprocess.py` first |
| Blurry pixel textures in Blender | Default `TEX_IMAGE` interpolation is `Linear` | Use `--style pixel` (forces `n.interpolation = "Closest"`) |
| Flat crevices or ruined tiled UVs | Baked AO into low-res diffuse texture | Bake Cycles `AO_Bake` to Vertex Colors and multiply onto Base Color |
| Miniature toy look in renders | High-angle orthographic camera or 0° flat front view | Use 35°–42° off-axis low-angle perspective + optional scale figure |
