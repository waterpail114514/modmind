# Visual Critique & Lookdev Checklist

Never deliver a 3D asset based only on "script exited with code 0". Always inspect rendered images visually (using `read_file` on the PNG output) and run this checklist before signing off.

## Mandatory Visual Gates

1. **Silhouette Readability**
   - Does the outer silhouette read clearly at a glance, or does it collapse into a plain box/cylinder/sphere?
   - Are there secondary silhouette breakers (buttresses, flanges, exhaust stacks, exposed gears, pipes, catwalks, rivets) layered on top of primary massing?
2. **Depth & Recessed Cavities (Anti-Symbolism Rule)**
   - Avoid flat 2D cutouts or symbolic glowing shapes (e.g., a flat glowing `+` or square sticker on a wall).
   - Build real 3-layer depth: outer armor shroud → recessed ribbed housing/louvers → inner glowing core + point/area light casting bounce onto surrounding metal.
3. **Scale & Monumentality**
   - Check the camera angle: is it a 35°–42° low-angle perspective hero view? If the camera is too high or orthographic, large structures look like miniature toys.
   - If the asset is architectural or a megastructure (>3m), verify the proportions against a human scale figure (`1.8m`–`2.0m`).
4. **Material Contrast & Surface Density**
   - Avoid large uninterrupted flat slabs of a single dark material. Break up flat spans with panel seams, recessed vents, trim rails, asymmetric pipe runs, and material value contrast (e.g., matte dark steel + satin copper/brass accents + crisp emissive focal point).
   - For pixel-art/voxel styles: verify texels are razor-sharp (`Closest` filtering, zero bilinear blur) and consistent in texel density across parts.
5. **Mechanical Plausibility & Zero Clipping**
   - Do moving parts have visible shafts, bearings, gear trains, or magnetic-gap clearance explaining how they stay supported?
   - Confirm `blender_bvh_check.py` passed with `0 collisions` across the full animation loop.

## Iteration Loop Pattern

When a render looks "plain", "generic", or "flat", diagnose by layer instead of randomly adding noise:
- **Primary massing weak** → Adjust macro proportions, negative space, and silhouette asymmetry in `.sculta`.
- **Looks like a toy** → Lower camera, widen perspective slightly, add fine-scale human-reference details (ladders, handrails, gauges, bolts).
- **Looks flat / washed out** → Increase Vertex-Color AO distance/strength, deepen material roughness contrast, add a rim light, and add a real recessed cavity around emissive cores.
