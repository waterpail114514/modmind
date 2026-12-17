#!/usr/bin/env python3
"""Headless Blender lookdev, Bevel, Vertex-Color AO bake, hero render, and multi-format export.

Usage:
    blender --background --python scripts/blender_lookdev.py -- \
        --input model.obj \
        --textures ./textures \
        --style pixel \
        --up y \
        --bevel-width 0.018 \
        --ao-distance 1.2 \
        --scale-figure 1.8 \
        --render preview.png \
        --export-blend out/model.blend \
        --export-glb out/model.glb
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Headless Blender lookdev and export.")
    parser.add_argument("--input", type=Path, nargs="+", required=True, help="One or more OBJ/GLB files to import.")
    parser.add_argument("--textures", type=Path, default=None, help="Directory containing <mat>.png, <mat>_n.png, <mat>_s.png, etc.")
    parser.add_argument("--style", choices=["pixel", "pbr", "stl"], default="pbr", help="Material/filtering preset.")
    parser.add_argument("--up", choices=["y", "z"], default="y", help="Input OBJ up axis.")
    parser.add_argument("--bevel-width", type=float, default=0.015, help="Angle-limited bevel width in meters (0 to disable).")
    parser.add_argument("--bevel-angle", type=float, default=30.0, help="Bevel angle threshold in degrees.")
    parser.add_argument("--bevel-segments", type=int, default=1, help="Bevel segment count (1 for chamfer/voxel, 2-3 for smooth hard-surface).")
    parser.add_argument("--ao-distance", type=float, default=1.2, help="Cycles Vertex-Color AO bake distance (0 to disable).")
    parser.add_argument("--ao-strength", type=float, default=0.55, help="AO multiply factor into Base Color.")
    parser.add_argument("--ao-samples", type=int, default=16, help="Cycles samples for AO bake.")
    parser.add_argument("--emissive-prefix", type=str, default="emissive,plasma,glow,neon", help="Comma-separated material name prefixes that emit light.")
    parser.add_argument("--emissive-strength", type=float, default=3.5, help="Emission strength for emissive materials.")
    parser.add_argument("--scale-figure", type=float, default=0.0, help="Height in meters of optional scale reference figure in render only (0 to disable).")
    parser.add_argument("--render", type=Path, default=None, help="Output hero render PNG path.")
    parser.add_argument("--res", type=int, default=1024, help="Render resolution (square).")
    parser.add_argument("--samples", type=int, default=32, help="Cycles render samples.")
    parser.add_argument("--export-blend", type=Path, default=None, help="Output packed .blend path.")
    parser.add_argument("--export-glb", type=Path, default=None, help="Output .glb path.")
    parser.add_argument("--export-obj", type=Path, default=None, help="Output .obj path.")
    parser.add_argument("--export-stl", type=Path, default=None, help="Output .stl path (3D printing).")
    return parser.parse_args(argv)


def import_assets(paths: list[Path], up_axis: str) -> tuple[list[bpy.types.Object], dict[bpy.types.Object, str]]:
    meshes: list[bpy.types.Object] = []
    mat_names: dict[bpy.types.Object, str] = {}
    scene = bpy.context.scene

    for p in paths:
        col = bpy.data.collections.new(p.stem)
        scene.collection.children.link(col)
        ext = p.suffix.lower()
        if ext == ".obj":
            bpy.ops.wm.obj_import(
                filepath=str(p),
                forward_axis="NEGATIVE_Z" if up_axis == "y" else "Y",
                up_axis="Y" if up_axis == "y" else "Z",
            )
        elif ext in {".glb", ".gltf"}:
            bpy.ops.import_scene.gltf(filepath=str(p))
        elif ext == ".stl":
            bpy.ops.wm.stl_import(filepath=str(p))
        else:
            raise ValueError(f"Unsupported input format: {p}")

        for obj in list(bpy.context.selected_objects):
            if obj.type != "MESH":
                continue
            for c in list(obj.users_collection):
                c.objects.unlink(obj)
            col.objects.link(obj)
            mat_name = obj.active_material.name.split(".")[0] if obj.active_material else "default_mat"
            mat_names[obj] = mat_name
            meshes.append(obj)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        bpy.ops.object.select_all(action="DESELECT")

    return meshes, mat_names


def apply_bevel(meshes: list[bpy.types.Object], width: float, angle_deg: float, segments: int) -> None:
    if width <= 0:
        return
    for obj in meshes:
        bpy.context.view_layer.objects.active = obj
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.dissolve_limit(bm, angle_limit=0.0001, verts=list(bm.verts), edges=list(bm.edges))
        bm.to_mesh(obj.data)
        bm.free()

        mod = obj.modifiers.new("ProceduralBevel", "BEVEL")
        mod.width = width
        mod.segments = segments
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(angle_deg)
        bpy.ops.object.modifier_apply(modifier=mod.name)


def bake_vertex_ao(meshes: list[bpy.types.Object], distance: float, samples: int) -> None:
    if distance <= 0 or not meshes:
        return
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples

    # Combine all meshes into a single bake mesh so separate parts occlude each other accurately.
    verts = []
    faces = []
    for obj in meshes:
        offset = len(verts)
        verts.extend(v.co[:] for v in obj.data.vertices)
        faces.extend([i + offset for i in f.vertices] for f in obj.data.polygons)
        obj.hide_render = True

    bake_mesh = bpy.data.meshes.new("_AO_Bake_Tmp")
    bake_mesh.from_pydata(verts, [], faces)
    bake_mesh.update()
    bake_obj = bpy.data.objects.new("_AO_Bake_Tmp", bake_mesh)
    scene.collection.objects.link(bake_obj)
    bpy.ops.object.select_all(action="DESELECT")
    bake_obj.select_set(True)
    bpy.context.view_layer.objects.active = bake_obj

    mat = bpy.data.materials.new("_AO_Bake_Mat")
    mat.use_nodes = True
    bake_mesh.materials.append(mat)
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.inputs["Distance"].default_value = distance
    ao.samples = 4
    nt.links.new(ao.outputs["AO"], em.inputs["Color"])
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])

    def ensure_attr(m: bpy.types.Mesh):
        a = m.color_attributes.new(name="AO_Bake", type="FLOAT_COLOR", domain="CORNER")
        m.color_attributes.active_color = a
        return a

    baked_attr = ensure_attr(bake_mesh)
    scene.render.bake.target = "VERTEX_COLORS"
    bpy.ops.object.bake(type="EMIT", target="VERTEX_COLORS")

    pos = 0
    for obj in meshes:
        obj.hide_render = False
        attr = ensure_attr(obj.data)
        for item in attr.data:
            item.color = baked_attr.data[pos].color
            pos += 1

    bpy.data.objects.remove(bake_obj, do_unlink=True)
    bpy.data.meshes.remove(bake_mesh)
    bpy.data.materials.remove(mat, do_unlink=True)


def build_material(
    name: str,
    tex_dir: Path | None,
    style: str,
    use_ao: bool,
    ao_strength: float,
    emissive_prefixes: tuple[str, ...],
    emissive_strength: float,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    link = nt.links.new
    bsdf = nt.nodes.get("Principled BSDF")
    interp = "Closest" if style == "pixel" else "Linear"

    def load_tex(path: Path, non_color: bool = False):
        n = nt.nodes.new("ShaderNodeTexImage")
        n.interpolation = interp
        n.image = bpy.data.images.load(str(path), check_existing=True)
        if non_color:
            n.image.colorspace_settings.name = "Non-Color"
        n.image.pack()
        return n

    base_color_out = None
    if style != "stl" and tex_dir and (tex_dir / f"{name}.png").exists():
        albedo = load_tex(tex_dir / f"{name}.png", non_color=False)
        base_color_out = albedo.outputs["Color"]

        # Normal map: supports standard _n.png or _normal.png
        norm_path = next((p for p in [tex_dir / f"{name}_n.png", tex_dir / f"{name}_normal.png"] if p.exists()), None)
        if norm_path:
            n_tex = load_tex(norm_path, non_color=True)
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nm.inputs["Strength"].default_value = 0.5
            link(n_tex.outputs["Color"], nm.inputs["Color"])
            link(nm.outputs["Normal"], bsdf.inputs["Normal"])

        # Specular/Roughness/Metallic: supports LabPBR _s.png or standard _roughness/_metallic
        spec_path = tex_dir / f"{name}_s.png"
        rough_path = tex_dir / f"{name}_roughness.png"
        metal_path = tex_dir / f"{name}_metallic.png"
        if spec_path.exists():
            s_tex = load_tex(spec_path, non_color=True)
            sep = nt.nodes.new("ShaderNodeSeparateColor")
            link(s_tex.outputs["Color"], sep.inputs["Color"])
            inv = nt.nodes.new("ShaderNodeMath")
            inv.operation = "SUBTRACT"
            inv.inputs[0].default_value = 1.0
            link(sep.outputs[0], inv.inputs[1])
            link(inv.outputs[0], bsdf.inputs["Roughness"])
            gt = nt.nodes.new("ShaderNodeMath")
            gt.operation = "GREATER_THAN"
            gt.inputs[1].default_value = 0.9
            link(sep.outputs[1], gt.inputs[0])
            link(gt.outputs[0], bsdf.inputs["Metallic"])
        else:
            if rough_path.exists():
                r_tex = load_tex(rough_path, non_color=True)
                link(r_tex.outputs["Color"], bsdf.inputs["Roughness"])
            if metal_path.exists():
                m_tex = load_tex(metal_path, non_color=True)
                link(m_tex.outputs["Color"], bsdf.inputs["Metallic"])
    else:
        # Clean neutral clay / metallic studio shader for untextured or STL preview
        bsdf.inputs["Base Color"].default_value = (0.42, 0.45, 0.48, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.45

    is_emissive = any(name.lower().startswith(p) for p in emissive_prefixes if p)
    if is_emissive:
        if base_color_out:
            link(base_color_out, bsdf.inputs["Base Color"])
            link(base_color_out, bsdf.inputs["Emission Color"])
        else:
            bsdf.inputs["Emission Color"].default_value = (0.2, 0.85, 1.0, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emissive_strength
    elif use_ao:
        ao_attr = nt.nodes.new("ShaderNodeAttribute")
        ao_attr.attribute_name = "AO_Bake"
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = ao_strength
        if base_color_out:
            link(base_color_out, mix.inputs["A"])
        else:
            mix.inputs["A"].default_value = (0.45, 0.48, 0.52, 1.0)
        link(ao_attr.outputs["Color"], mix.inputs["B"])
        link(mix.outputs["Result"], bsdf.inputs["Base Color"])
    elif base_color_out:
        link(base_color_out, bsdf.inputs["Base Color"])

    return mat


def compute_bounds(meshes: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    for obj in meshes:
        for corner in obj.bound_box:
            w = obj.matrix_world @ Vector(corner)
            mins.x, mins.y, mins.z = min(mins.x, w.x), min(mins.y, w.y), min(mins.z, w.z)
            maxs.x, maxs.y, maxs.z = max(maxs.x, w.x), max(maxs.y, w.y), max(maxs.z, w.z)
    return mins, maxs


def setup_hero_studio_and_render(
    meshes: list[bpy.types.Object],
    render_path: Path,
    res: int,
    samples: int,
    scale_figure_height: float,
) -> list[bpy.types.Object]:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.render.resolution_x = res
    scene.render.resolution_y = res
    scene.render.filepath = str(render_path)

    scene.world = bpy.data.worlds.new("StudioWorld")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.14, 0.18, 0.24, 1.0)
    bg.inputs[1].default_value = 0.35

    mins, maxs = compute_bounds(meshes)
    center = (mins + maxs) * 0.5
    size = maxs - mins
    radius = max(size.x, size.y, size.z, 1.0)

    studio_objs: list[bpy.types.Object] = []

    def aim(obj: bpy.types.Object, target: Vector) -> None:
        obj.rotation_euler = (target - obj.location).to_track_quat("-Z", "Y").to_euler()

    # Low-angle 38-degree off-axis hero camera (avoids flat front 0 deg and miniature toy-view)
    cam_data = bpy.data.cameras.new("HeroCam")
    cam_data.lens = 42.0
    cam = bpy.data.objects.new("HeroCam", cam_data)
    scene.collection.objects.link(cam)
    dist = radius * 1.95
    az = math.radians(38.0)
    cam.location = Vector((
        center.x + dist * math.sin(az),
        center.y - dist * math.cos(az),
        mins.z + size.z * 0.36,
    ))
    aim(cam, Vector((center.x, center.y, mins.z + size.z * 0.48)))
    scene.camera = cam
    studio_objs.append(cam)

    # Studio 3-point lighting (Key + Cool Fill + Rim)
    light_specs = [
        ("KeyLight", (dist * 0.9, -dist * 0.8, mins.z + size.z * 1.4), (1.0, 0.94, 0.86), 80.0 * radius * radius, radius * 0.8),
        ("FillLight", (-dist * 1.0, -dist * 0.5, mins.z + size.z * 0.7), (0.68, 0.82, 1.0), 25.0 * radius * radius, radius * 1.2),
        ("RimLight", (-dist * 0.5, dist * 1.0, mins.z + size.z * 1.3), (0.85, 0.92, 1.0), 55.0 * radius * radius, radius * 0.6),
    ]
    for lname, loc, col, energy, lsize in light_specs:
        ldata = bpy.data.lights.new(lname, type="AREA")
        ldata.color = col
        ldata.energy = energy
        ldata.size = lsize
        lobj = bpy.data.objects.new(lname, ldata)
        lobj.location = Vector(loc) + Vector((center.x, center.y, 0.0))
        aim(lobj, center)
        scene.collection.objects.link(lobj)
        studio_objs.append(lobj)

    # Optional scale reference figure (kept out of exports)
    if scale_figure_height > 0:
        h = scale_figure_height
        bpy.ops.mesh.primitive_cube_add(
            size=1.0,
            location=(mins.x - h * 0.55, mins.y - h * 0.25, mins.z + h * 0.5),
        )
        fig = bpy.context.active_object
        fig.name = "_ScaleFigure"
        fig.scale = (h * 0.28, h * 0.18, h * 0.5)
        bpy.ops.object.transform_apply(scale=True)
        fmat = bpy.data.materials.new("_ScaleFigureMat")
        fmat.use_nodes = True
        fmat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.85, 0.55, 0.15, 1.0)
        fig.data.materials.append(fmat)
        studio_objs.append(fig)

    render_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)
    return studio_objs


def main() -> int:
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)

    meshes, mat_names = import_assets(args.input, args.up)
    if not meshes:
        raise RuntimeError("No mesh objects were imported.")

    apply_bevel(meshes, args.bevel_width, args.bevel_angle, args.bevel_segments)

    use_ao = args.ao_distance > 0 and args.style != "stl"
    if use_ao:
        bake_vertex_ao(meshes, args.ao_distance, args.ao_samples)

    for m in list(bpy.data.materials):
        bpy.data.materials.remove(m, do_unlink=True)

    emissive_prefixes = tuple(p.strip().lower() for p in args.emissive_prefix.split(",") if p.strip())
    built_mats = {
        name: build_material(
            name=name,
            tex_dir=args.textures,
            style=args.style,
            use_ao=use_ao,
            ao_strength=args.ao_strength,
            emissive_prefixes=emissive_prefixes,
            emissive_strength=args.emissive_strength,
        )
        for name in sorted(set(mat_names.values()))
    }
    for obj in meshes:
        obj.data.materials.clear()
        obj.data.materials.append(built_mats[mat_names[obj]])

    # Export clean assets BEFORE adding studio lighting/scale figure
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)

    if args.export_glb:
        args.export_glb.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.export_scene.gltf(filepath=str(args.export_glb), use_selection=True, export_format="GLB")
    if args.export_obj:
        args.export_obj.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.obj_export(filepath=str(args.export_obj), export_selected_objects=True)
    if args.export_stl:
        args.export_stl.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.stl_export(filepath=str(args.export_stl), export_selected_objects=True)

    if args.render:
        setup_hero_studio_and_render(meshes, args.render, args.res, args.samples, args.scale_figure)

    if args.export_blend:
        args.export_blend.parent.mkdir(parents=True, exist_ok=True)
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_as_mainfile(filepath=str(args.export_blend), relative_remap=False)

    print(f"Lookdev complete: {len(meshes)} meshes processed (style={args.style}, ao={use_ao}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
