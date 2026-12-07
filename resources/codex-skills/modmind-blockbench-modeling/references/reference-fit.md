# Checking layered and moving parts in ModMind

Use the [reference reconstruction workflow](reference-model-rebuild.md) for observation, camera fitting and review. Identify which edges belong to the asset, its wearer and the scenery. Follow a partially hidden appendage from its tip back to its attachment. A generated concept can suggest a reverse surface. Keep observed and proposed construction distinct.

Fit the whole assembly using spaced landmarks such as wing tips, paired bearings and nozzle centres. Where possible, reserve other landmarks for an independent check. Compare those points under the same projection. Check relative thickness and overlap from the side, especially where a casing sits behind a moving part. Separate pose differences from shape errors before changing geometry.

Check an end cap or wrap in an untextured oblique view and from below. Trace the outer face, return edge, underside and tip against the reference. Inspect seams at close range, including lines painted under raised trim that duplicate its outline. For detailed surfaces, check the actual UV footprint of the cap and its adjoining panel at their final scale.

Inspect the fixed mount, the moving part, the gap for travel and its return pose. Swing each side separately, verify that its neighbour stays still, and inspect the actual saved file. Apply the same checks to block-built equipment; adjust the fewest cubes needed to recover depth or a missing connection.

When the current environment supports local Python, two bundled helpers can supplement editor validation:

- `scripts/audit_bbmodel.py model.bbmodel --cube-only` checks element counts and cube-only construction for a cuboid brief. Omit the flag for meshes and pass an explicit `--limit` when the task sets an object budget. Inspect visuals and hinge behaviour in the editor.
- `scripts/cube_segment.py segment.json` calculates a cuboid between two explicit endpoints. Supply `coordinate_space`, `rotation_order: "ZYX"` and `segments`. Each segment needs a name, endpoints `a` and `b`, width, depth and a transverse `width_hint`. Convert to the actual parent space before applying. The live editor and its scoped tools own all mutations.
