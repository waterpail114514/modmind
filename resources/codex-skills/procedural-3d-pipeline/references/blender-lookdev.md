# Headless Blender Lookdev, AO Bake & Animation Reference

Use Blender in background mode (`blender --background --python ... -- <args>`) for repeatable, scriptable refinement without touching the GUI.

## 1. Clean Angle-Limited Bevel

Raw boolean/CSG exports from `sculta` often contain coplanar triangulated faces that break bevels. Always run `bmesh.ops.dissolve_limit` before adding a `BEVEL` modifier:

```python
bm = bmesh.new()
bm.from_mesh(obj.data)
bmesh.ops.dissolve_limit(bm, angle_limit=0.0001, verts=list(bm.verts), edges=list(bm.edges))
bm.to_mesh(obj.data)
bm.free()

mod = obj.modifiers.new("Bevel", "BEVEL")
mod.width = 0.018          # 0.015-0.02m for chunky voxel/industrial; smaller for props
mod.segments = 1           # 1 for crisp chamfer, 2-3 for smooth hard-surface
mod.limit_method = "ANGLE"
mod.angle_limit = math.radians(30)
bpy.ops.object.modifier_apply(modifier=mod.name)
```

## 2. Cross-Part Vertex-Color AO Bake (Sharp Tiled Textures + Deep Crevices)

Never bake AO directly into a low-resolution tiled diffuse texture—it destroys pixel crispness and breaks UV tiling. Instead:
1. Concatenate all part vertices/faces into one temporary `_AO_Bake_Tmp` mesh (preserving loop order) so separate parts cast ambient occlusion onto each other.
2. Bake Cycles `EMIT` from a `ShaderNodeAmbientOcclusion` (`Distance = 1.0–1.5m`) to `VERTEX_COLORS` (`AO_Bake`, domain `CORNER`).
3. Copy the baked `AO_Bake` corner colors back to each individual part mesh in exact loop order, then delete the temporary mesh.
4. In the material graph, multiply `ShaderNodeAttribute("AO_Bake")` onto `Base Color` (factor `0.45–0.65`). Skip AO multiply on emissive materials so glowing cores stay pure.

## 3. Texture Filtering & PBR / LabPBR Wiring

- **Pixel-Art / Voxel (`--style pixel`)**: Force `tex_node.interpolation = "Closest"` on EVERY `ShaderNodeTexImage`. Blender's default `Linear` blurs 16px/32px/64px textures into mud.
- **Standard PBR (`--style pbr`)**: Keep `Linear` interpolation. Set `colorspace_settings.name = "Non-Color"` on Normal, Roughness, Metallic, and Specular maps.
- **LabPBR 1.3 (`_s.png` / `_n.png`)**:
  - `_s.png` Red = Perceptual Smoothness → `Roughness = 1.0 - R`.
  - `_s.png` Green >= 230/255 (~0.9) → `Metallic = 1.0`.
  - `_n.png` stores tangent X/Y in R/G; recover `Z = sqrt(max(0, 0.25 - (R-0.5)^2 - (G-0.5)^2)) + 0.5` if B/A carry AO/height.

## 4. Procedural Animation Drivers & Zero-Clipping Verification

Prefer driver expressions over hand-keyed curves for mechanical loops so frame 1 and frame `N+1` align mathematically:

```python
# Counter-rotating assemblies over a 240-frame seamless loop (frames 1..240, endpoint at 241)
core_pivot.driver_add("rotation_euler", 2).driver.expression = "2*pi*(frame-1)/240"
ring_pivot.driver_add("rotation_euler", 2).driver.expression = "-2*pi*(frame-1)/240"

# Breathing emissive pulse (4-second cycle at 24 fps = 96 frames)
emission_input.driver_add("default_value").driver.expression = "3.5 + 0.75*sin(2*pi*(frame-1)/96)"
```

Always verify zero clipping across every frame (including the loop endpoint `N+1`) using `scripts/blender_bvh_check.py`:

```bash
blender --background --python scripts/blender_bvh_check.py -- \
  --blend out/model_animated.blend \
  --collections Frame_Static,Ring_Outer,Core_Inner \
  --start 1 --end 241
```

## 5. Hero Camera & Studio Lighting Rules

- **Camera azimuth**: **35°–42° off-axis** (never 0° dead-on front, which flattens 3D depth).
- **Camera elevation**: **Low-to-eye-level** (~30%–40% of asset height looking slightly up at ~48% height) for monumental structures. High isometric angles shrink big structures into tabletop toys.
- **3-Point Lighting**: Warm Key light (front-right-high) + Cool Fill light (front-left-mid) + crisp Rim light (back-top) to separate dark metallic silhouettes from the studio backdrop.
- **Scale Reference**: Add a temporary human-scale silhouette figure (`1.8m` realistic or `2.0m` Minecraft player) during rendering ONLY—always export clean assets before adding studio lights or the scale figure.
