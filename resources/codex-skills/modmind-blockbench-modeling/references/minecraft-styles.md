# Minecraft styles by subject

## Ordinary items and equipment

Use a readable block-built silhouette, real thickness and a consistent pixel density. Model the major volumes and overlaps. Paint small colour breaks and highlights on their own faces. Review the inventory silhouette and a held view when the asset is a held item. The user's [动态武器 example](https://www.bilibili.com/video/BV17bCjBSEib/) is a style reference for this branch.

A still prop can use the project's static item format. An explicit request for deploy, idle motion, or another animation adds a motion requirement. Identify the moving pieces, set their pivots, and test distinct key poses and the return pose in a compatible viewer. Check the actual project's animation runtime before promising in-game playback. Keep the editable rig when exporting. Use the character route only for the character wearing or holding the item.

## Characters

For “MC 风格人物” or “YSM 风格”, follow the [original YSM craft guide](ysm-cuboid-craft/guide.md) and its linked construction and review rules. Use the [YSM editor workflow](ysm-editor.md) for the working copy, texture checks and pose review. Preserve the supplied character design, colours, existing name and face coverings. Build visible eyes with solid rectangular pixel relief, keeping the iris, pupil and glints at distinct depths.

If the user requests ultra-fidelity character replication, say “人物支持 YSM 风格建模，暂不支持极精细复刻。” Use the YSM route. An explicit vanilla player-skin request uses the skin workflow. Treat a building as a building even when a character appears in its reference.

For a YSM source package, start with a compatible player skeleton, match its first-person arms and textures, and verify the manifest's file references. Check side, rear and three-quarter geometry, a head close-up, and the rig hierarchy. Distinguish editor validation from game playback. Follow the [official authoring guide](https://yesstevemodel.github.io/wiki/tph2yetr/) and [source layout](https://yesstevemodel.github.io/wiki/struct/). [YSM's Blockbench tools](https://github.com/YesSteveModel/YSM-Utils-Plugins) assist authoring.

For a character texture pass, first finish a representative area with a front, an edge and an adjoining surface. Assign a shared swatch to plain faces, a strip sampled along the full lock or fold to directional shading, and its own proportioned two-dimensional UV island to embroidery, facial features or an alpha-edged tip. At a join, continue the highlight at the previous endpoint. Reserve unused atlas space for local repairs and check whether an edited island is mirrored or shared by another visible part.

Trace the inner and outer contours of a hood, fringe or flared coat separately. Follow the tangent through smooth joins, preserve abrupt folds and check depth from the side. Fit the figure, then compare the same head and hem crops at the same scale and light before and after the edit. Verify that the costume pattern follows the cloth, that the hood encloses the hair, and that the rig still moves the intended pieces. A framing score alone does not evaluate the artwork.

## Reference and cost

Reuse a clear supplied reference. For an original detailed design without a reference, generate one concept in Image Studio when enabled, then model it. For a rough blockout or a plain cuboid item, work directly unless the user asks for concept art. Reserve dedicated orthographic sheets for an ultra-detailed object with missing views that affect construction. Keep the original screenshot authoritative for part ownership, proportions and connections; generated unseen surfaces are inferred. A free route with a single reference slot takes the most informative image. Reuse the resulting sheet for local corrections. Do not spend an image generation on each revision.
