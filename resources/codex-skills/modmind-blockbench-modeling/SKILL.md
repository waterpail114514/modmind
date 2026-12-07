---
name: modmind-blockbench-modeling
description: Create, edit, texture, rig, animate, visually review, validate, save, and export production-ready Blockbench assets through the existing ModMind MCP tools. Use for YSM characters, MC 风格人物, Minecraft block, item, entity, Bedrock, GeckoLib-style, low-poly, reference-image, .bbmodel, UV, texture, bone, pivot, or animation work where an AI must generate or improve a model instead of merely describing one.
---

# ModMind Blockbench Modeling

In ModMind, follow the current turn's feature checklist before this workflow. A tool described here can be absent because its feature is unchecked in the professional chat composer (制作功能). Suggest checking the corresponding feature and sending a new instruction when needed; do not install replacements, use native commands, plugins, or delegation to bypass an unchecked feature. A checked but unsupported or failed capability must be reported as such, not blamed on the checkbox.

For an explicit review denial, try at most two materially different, permitted lower-risk alternatives, then stop the blocked operation and report what remains. Codex automatic approval is independently adjustable at 设置 → 执行审批 → Codex 审批模式 (default YOLO); let the user adjust it and send a new instruction when that setting is the actual blocker. Never change it yourself. YOLO does not override feature switches, read-only mode, protected files, or deterministic safety denials. An approval-service failure is distinct from a rejected operation.


Build assets in the live ModMind Blockbench workspace and require visual evidence before delivery. Treat a structurally valid model as a candidate, not a finished asset.

If the request only asks to show an existing model, confirm its saved project path and reply with `[Model name](modmind-model:?path=URL-encoded-project-relative-path)`. A saved `.bbmodel` or Java block/item model `.json` is supported. Finish the display request here; generation, refinement, mutation and export apply only when requested.

Read [tool-routing.md](references/tool-routing.md) before choosing a generation path. Read [quality-gates.md](references/quality-gates.md) before the first preview and use it for every acceptance decision.

## Non-negotiable Rules

- Use the available `modmind_*` MCP tools and their current schemas as the source of truth. Do not call tools from unrelated Blockbench MCP servers or depend on arbitrary Blockbench JavaScript execution.
- Inspect `modmind_blockbench_project_state` before changing a live project. Include its `revision` as `expectedRevision` in every subsequent mutation when the tool accepts it, and refresh state after each mutation.
- Create a named `modmind_blockbench_checkpoint` before changing an existing model. Preserve the checkpoint until final verification succeeds.
- In a specialist workspace with one declared `.bbmodel`, editor mutations can return `editableDraft`. Reopen that path with `modmind_specialist_file` using `operation=preview-model`. To save explicitly, use `modmind_blockbench_actions` with `actions: [{"type":"save-project","relativePath":"gallery/example.bbmodel"}]` and the current `expectedRevision`. Substitute the declared output path. For a first-draft request, deliver once the requested geometry is saved and reopens.
- Default to production quality. Use draft quality only when the user explicitly requests a draft, prototype, or rough blockout.
- Save the first structurally valid, editable model in the specialist workspace (or as a separately named draft in the project). Record its relative path and confirm it reopens with its geometry and textures. Keep the previously accepted model until the replacement passes visual review.
- Preview before applying. After applying, validate and visually review the live result before promoting it or exporting it for use.
- Inspect the returned PNG captures themselves. JSON validity, element counts, and a numeric score cannot establish that the asset looks correct.
- Require at least front or back, side, and isometric evidence. Add top, bottom, or the opposite side when those surfaces carry meaningful geometry.
- Keep silhouette, proportions, hierarchy, pivots, UVs, texture bindings, and animation behavior intentional. Do not use random cubes, noisy pixels, or hidden details to simulate quality.
- Do not treat a concept image as a UV unwrap. Use reference silhouette extrusion only for genuinely shallow or profile-driven objects; it is not a shortcut for a full 3D subject.
- A production delivery must pass the applicable gates in `quality-gates.md`. Keep work in progress recoverable at its draft path.
- Stop after at most three critique-driven correction rounds. If issues remain, return the saved draft with its path, the failed gate and the next correction.

## Workflow

### 1. Establish the target

Resolve “MC 风格” from the subject in the user's natural-language request. For a character, use the YSM character route. For an ordinary item, held prop, or piece of equipment, use the Minecraft item route. Style, level of detail, and motion are independent choices. Read [Minecraft styles by subject](references/minecraft-styles.md) for either route.

For YSM humanoid creation, repair or review, read the [original YSM craft guide](references/ysm-cuboid-craft/guide.md) and its full [construction contract](references/ysm-cuboid-craft/references/ysm-cuboid-craft-v1.md), [hair checks](references/ysm-cuboid-craft/references/hair-self-check-v1.md) and [face update](references/ysm-cuboid-craft/references/pixel-relief-face-20261004.md) before working on the model. Reuse these texts while they remain in context. The face update takes precedence over the older eye construction. Apply the craft rules to the supplied character. VOXSMITH deployment details and source paths describe the upstream environment. Use ModMind's available tools, project limits and [editor workflow](references/ysm-editor.md) for execution and delivery.

Determine the asset type, target format, approximate scale, texture resolution, animation needs, and delivery paths from the request and neighboring project assets. Infer conservative defaults when they do not alter compatibility. Ask only when the missing choice would materially change the format, topology, rig, or export.

Write a compact internal model brief containing:

- recognizable silhouette and focal features;
- major volumes and their relative proportions;
- symmetry or intended asymmetry;
- parent hierarchy and joint pivots;
- material palette and texture character;
- required poses, motion, and export constraints.

When a concept image is the shape reference, estimate the subject silhouette's height-to-width ratio from its visible bounds (not the full image canvas). Record that ratio in the brief; perspective can make it approximate.

Record the reference's defining shape landmarks and their relative placement: where it widens, tapers, steps inward, bends or connects. Include the approximate length split between major parts and the intended material regions. Use only visible features as reference evidence and label assumptions about dark or unseen surfaces. These observations become the checks for each preview.

### When three-view references help

For an object modeling request, read the user's desired resemblance in everyday language. “按照这些截图，做的和截图一摸一样”, “照着做，一模一样” and “每个细节都对上” ask for the closest supported replica on the first delivery. Use the highest applicable reference-matching workflow without making the user name a tier. A single screenshot still expresses that intent; use it to fit the visible shape and mark occluded depth as inferred. If the user specifies MC, YSM or a blockout, keep that constraint and pursue resemblance within it. “参考一下这几张图” on its own leaves the detail budget at the normal default.

Choose the construction style and detail budget from the user's words before selecting references. Any number of images can support a cuboid Minecraft prop, a rough blockout or a fine replica. For "照这几张图做个 MC 方块背包", keep cuboids and pixel UVs; use the extra views to locate hinges, recover side depth and separate the pack from the wearer. For "先搭个粗模", keep the large volumes even if a full turnaround is attached. For "就这一张，尽量精细", spend the detail budget on visible surfaces and record the inferred depth. When the user adds another view to an existing draft, preserve its agreed style and budget unless they ask to change them.

For a close object replica, a disputed part or an explicit overlay comparison, follow the full [reference reconstruction workflow](references/reference-model-rebuild.md). Read its linked topics at the relevant step, starting with observation and camera calibration. Use the [ModMind assembly checks](references/reference-fit.md) for layered or moving parts. Resolve links relative to the document containing them. Reuse the working notes and captures within the current task's allowed workspace and output scope. For a quick blockout, check the major masses directly against the supplied views.

Reuse a supplied sheet when it covers the important views. For a detailed design without a reference, generate a single concept first when Image Studio is enabled. Reserve a separately generated sheet for an explicit request or an ultra-detailed object with missing construction-critical views. A rough blockout or a focused edit can proceed directly.

If generating a sheet, read `modmind-image-assets` and `modmind_image_studio_info`. Select `object-orthographic-views` for general props, or the matching equipment, creature or machine preset. For buildings, use `building-exterior-views` for massing and `building-interior-layout` when room connections or circulation are part of the request. Pass the supplied image as a real reference and preserve its defining design. Check equal scale, alignment, distinct camera directions, matching parts and coherent thickness. Resolve contradictions against the original image. Mark inferred side or back details as design proposals. Respect the current feature selection and generation permissions.

### 2. Inspect and protect the workspace

Use `modmind_project_info` when project conventions matter, then use `modmind_blockbench_project_state`. For an existing model, create a checkpoint before any mutation. Record the baseline revision, counts, format, textures, hierarchy, and animations.

### 3. Choose one primary construction path

Choose the narrowest path that represents the design cleanly:

- Use Asset Intent for ordinary cuboid Minecraft models with named semantic parts.
- Use Advanced Asset for curves, wedges, cylinders, spheres, extrusions, tubes, meshes, rigs, weights, locators, IK, complex animation, or meaningful variants.
- For parametric hard-surface parts with cuts, holes or bevels in free-format models, use the Advanced Asset `forma` primitive when listed in the live schema. See [tool routing](references/tool-routing.md) for its offline Pipe syntax.
- Use Reference Asset only for a supplied image with a useful transparent silhouette that should become an editable shallow mesh.
- Use Asset Refinement for proportion, offset, rotation, inflation, or animation changes to compatible named parts in the current model.
- Use raw Blockbench actions for exact local edits, face UVs, texture assignment or painting, saving, and exporting.

Do not mix multiple full-generation paths into the same first pass. Build a coherent base, inspect it, then refine locally.

Choose a path that can represent the defining landmarks in the target format. Tapered blades, angled armor and curved housings need intentional slopes or mesh profiles where supported; a stack of progressively smaller boxes is suitable only when the reference actually has that stepped silhouette. Preserve the requested format's geometry constraints.

### 4. Build from large forms to small forms

Create the root hierarchy, main mass, secondary forms, and only then recognizable details. Establish front, side, and isometric silhouettes before adding surface decoration. Place origins at actual joints or attachment points, not arbitrary element centers. Use meaningful stable names so later refinement and animation can target parts reliably.

For symmetric subjects, build one consistent design language across both sides. Introduce asymmetry only when it communicates function or character. Avoid excessive element counts when fewer well-proportioned forms produce the same silhouette.

### 5. Preview and critique

Preview a temporary candidate with at least three useful views. For Advanced Asset ambiguity, provide genuinely different variants and use up to three bounded optimization iterations with `targetScore: 82`.

Critique the actual images in this order:

1. identity and silhouette;
2. proportions and balance;
3. depth, intersections, and attachment logic;
4. hierarchy and articulation readiness;
5. texture readability and material separation;
6. small details.

Compare the captures with the brief's landmarks, relative part lengths and material regions. For each observed mismatch, record the affected part, the visible defect and the intended correction. Use comparable before/after views to check whether the correction worked. A change in numeric score or element count alone is not a visual correction.

Require at least one full-object view with clear margins around every extremity. A close-up may supplement it. When the capture is clipped, reacquire a complete view using supported capture settings before judging proportions; preserve the intended model scale. If complete framing remains unavailable, report that acceptance is pending.

The first preview cannot be the final result for a nontrivial generated model. Make at least one targeted improvement justified by visible evidence, then preview again. Do not add detail merely to increase edge density or score.

### 6. Apply with revision protection

Apply only the selected candidate, using the latest revision. Re-read project state immediately afterward. Use small, attributable refinement batches; do not stack unrelated repairs into one opaque mutation.

If the result regresses or a mutation targets stale state, stop. Re-inspect or restore the checkpoint instead of applying speculative fixes.

### 7. Finish textures, rig, and animation

Finish UV and texture work only after geometry is stable. Use deterministic Blockbench texture operations for native pixel work. Use ModMind Image Studio when generated raster material is genuinely useful, inspect the image, refine it as needed, and then hand its `dataUrl` to a `create-texture` action.

Before applying detailed materials, reusing swatches on different shapes or fixing blurry textures, follow the [UV scale and distortion checks](references/uv-scale-and-distortion.md) using available ModMind tools. Unwrap new unmapped meshes before painting. Preserve existing islands and semantic face assignments during local repairs. Keep all visible UVs in bounds, use compatible atlases for single-texture formats, and check for black faces, missing bindings, bleeding, stretching, and unintended transparency.

Build the hierarchy and pivots before animation. Check key poses for detachment and intersections. For loops, verify both the motion arc and the transition from the final frame to the first.

### 8. Enforce acceptance and deliver

Run `modmind_blockbench_validate`, capture the required views, and run `modmind_asset_visual_review`. For concept-guided models, pass the brief's `referenceHeightToWidth` to the visual review and include a north or south view. Compare the concept and captures directly when perspective makes the numeric ratio uncertain. Apply every hard gate in [quality-gates.md](references/quality-gates.md). Correct failures and repeat the complete validation and visual review, up to the three-round limit.

Only after acceptance:

1. set asset metadata to `GENERATED` or `REFINED` as appropriate;
2. promote the reviewed editable `.bbmodel` and its textures to their requested project-relative paths;
3. export the target model format when requested;
4. re-read project state and confirm successful tool results;
5. create a post-acceptance checkpoint for substantial work.

Deliver the saved result in the reply body using `[Model name](modmind-model:?path=URL-encoded-project-relative-path)`, for example `[Staff](modmind-model:?path=models%2Fstaff.bbmodel)`. Confirm the file exists in the current project. A screenshot or tool image inspected by the assistant is separate from this interactive model card. Attach any requested saved image using `![View](modmind-image:?path=URL-encoded-project-relative-path)` and label it as a static preview. Keep the display syntax outside code fences.

Conclude with the saved model card, a concise result, the defining shapes and proportions checked, corrections verified, and remaining limitations. Include counts, detailed findings or scores only when useful to the user. A geometry-only blockout remains a draft unless that is the requested deliverable.

## Exception for Trivial Edits

A user-requested atomic correction such as renaming one element or moving one known pivot may skip candidate generation and the mandatory refinement pass. It must still use revision protection, checkpoint an existing project, validate the live result, inspect at least the affected view, and satisfy all applicable hard gates before saving.
