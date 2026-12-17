---
name: ysm-model-creator
description: Use when creating, customizing, repainting, upgrading, or troubleshooting Minecraft Yes Steve Model (YSM) 2.x custom player models—from character concept & orthographic turnaround prompts to Bedrock geometry, HD texture remapping, 3D accessory mounting, animation migration, and ysm.json Spec 2 packaging.
---

# YSM Custom Model Creator (Universal Workflow)

End-to-end production workflow for creating high-craft Minecraft **Yes Steve Model (YSM 2.2.1+ / 2.6.x)** custom player models of any theme (anime, fantasy, historical/hanfu, sci-fi, kemonomimi, casual, etc.), compatible with any AI coding/agent runtime (Antigravity, Claude Code, Codex, Cursor) and optional ModMind / Blockbench MCP integrations.

## Core Principles

1. **Design before modeling.** Never jump straight into building cubes from a vague one-liner. Align proportions, color dominance, hair/eye styling, outfit layers, and key accessories first, then lock an orthographic turnaround sheet.
2. **Prefer compliant pro-grade base rigs over scratch blockouts for anime/humanoid characters.** Scratch-built low-bone models almost always look blocky in the face and stiff in motion. Inspect local YSM `builtin/` models first (e.g., `default` under CC 0, or `wine_fox` under CC BY-NC-SA 4.0 for personal non-commercial use) or a user-supplied base pack to inherit smooth facial topology, multi-segment fluffy ears/tails, articulated limbs, and 40+ polished animations—always preserving license & attribution.
3. **Measure bounding boxes before mounting 3D accessories.** Never guess coordinates. Compute exact `(min/max X, Y, Z)` of head hair, torso, skirt, sleeves, and legs from `main.json` so crowns, hairpins, waist props, ribbons, and leg garters sit cleanly outside—never buried inside thick hair or skirts.
4. **Upgrade texture resolution when repainting clothes, and protect hands/skin.** Low-res 256×256 clothing patches look blurry when recolored. Upscale the atlas (e.g. `1024×512`: 2× nearest-neighbor base on left, 4× crisp HD clothing & props on right) and remap garment UVs—while strictly preserving hand/wrist skin cubes in both `main.json` and `arm.json`.
5. **Visual inspection & live in-game reload are mandatory.** JSON validity never proves visual appeal. Verify textures, renders, and live Minecraft screenshots iteratively.

---

## Step-by-Step Workflow

### Phase 1: Character Interview & Concept Lock
If the user does not yet have a finalized reference sheet, ask **4–5 concise multiple-choice questions** covering:
1. **Proportions & style**: petite anime (4.8–5.5 heads), slender (6–7 heads), or chibi (3.5–4 heads).
2. **Hair, eyes & species features**: hair color/length/gradient, eye color (or heterochromia), ears/tail/horns/wings (upright vs. droopy, fluffy vs. sleek).
3. **Outfit silhouette & color hierarchy**: specify a **dominant color (60–75%)**, secondary accent, and trim/line color; clarify layering (coat/skirt/pants/sleeves) so lower-body accessories remain visible.
4. **Expression & aura**: sleepy/calm, energetic, cool, smug, gentle.
5. **Signature accessories & footwear**: headwear, waist props, wrist/leg accessories, ribbons, flat shoes vs. boots.

### Phase 2: Turnaround Reference Sheet Prompting
Generate clean **natural-language** prompts (no legacy `masterpiece, best quality` tag soup) for modern DiT image models (Nano Banana, Gemini Image, Qwen-Image, Flux, GPT-Image):
- **Layout**: Wide `16:9` or `3:2`, strict orthographic **front, side profile, and back views** aligned at equal height, relaxed neutral A-pose, plain solid light-gray background, even flat studio lighting, zero perspective distortion.
- **Consistency checklist**: Explicitly state hair length/gradient, headwear, left vs. right asymmetric items (e.g., hip prop on left hip, wrist item on right wrist, eye heterochromia sides), and footwear across all three views.
- **Iterative refinement**: When the user wants mood/color tweaks (e.g., "too bright/playful, make it calmer/darker" or "remove prop X"), write a **targeted image-to-image refinement prompt** referencing their generated sheet so layout and silhouette stay locked.

### Phase 3: Choose the Modeling Route
Inspect the user's environment and pick the best route:

| Route | When to Use | Approach |
|---|---|---|
| **A. Pro Base Rig Upgrade (Recommended)** | User wants cute anime/kemonomimi/humanoid polish + rich 40+ animations quickly | Read a compliant YSM base (`config/yes_steve_model/builtin/default` [CC 0] or `wine_fox` [CC BY-NC-SA 4.0] or user's pack). Preserve skeleton, face, ears, multi-segment tail, and all animations; surgically repaint UV regions + upscale atlas for HD clothes + mount custom 3D props. |
| **B. ModMind / Blockbench MCP** | User has ModMind desktop + Blockbench MCP enabled and wants an original `.bbmodel` from scratch | Create `format: "bedrock"` model, build standard YSM bone hierarchy (`Root -> AllBody -> Body -> Head / RightArm / LeftArm / Skirt / Tail`, `RightLeg / LeftLeg`, plus empty `RightHandLocator` / `LeftHandLocator`), capture 6 orthographic/isometric views, validate, and export. |
| **C. Pure Offline Python Pipeline** | No Blockbench/ModMind available | Generate Bedrock `1.12.0` `models/main.json` & `models/arm.json`, `PIL` pixel atlas `textures/skin.png`, MoLang `animations/*.animation.json`, and `ysm.json` directly via Python. |

> **Never** use `Minecraft Skin` (64×64) format for YSM custom models—it cannot hold custom bones, ears, tails, or layered robes. Always use **Bedrock Entity** (`format_version: "1.12.0"`).

### Phase 4: Surgical Texture Repaint & HD Clothing Upgrade (Route A)
1. **Map UV ownership by bone category**: Parse every bone's ancestry and cube UV rects into prioritized categories (`eye_left`, `eye_right`, `face_skin`, `hands_skin`, `fur_tip_ombre`, `hair_fur`, `tail_fur`, `legs`, `shoes`, `body_robe`, `sleeve`, `skirt`).
2. **Preserve skin & eye highlights**: Keep skin pixels untouched; recolor only colored iris pixels (preserving white sclera, highlights, and dark lashes).
3. **Add hair & tail depth (avoid flat white/solid blocks)**: Preserve or enhance shade contrast in hair/fur, and apply dedicated ombre gradients to lower hair locks (`LongHair2`, etc.) and tail tip bones (`Tail5~Tail7`).
4. **Upgrade clothing clarity via 2×/4× atlas expansion**:
   - Expand `256×256` → `1024×512`: paste 2× nearest-neighbor repainted base at `[0..512, 0..512]` and scale all existing bone UVs by `2.0` (both `main.json` and `arm.json`).
   - Paint crisp `128×128` clothing tiles (woven main robe, embroidered sleeves, pleated skirt, multi-layered V-collar with shadows/pendant/buttons) and `64×64` prop tiles in `[512..1024, 0..512]`.
   - Remap garment cube UVs to the HD tiles—**CRITICAL**: inspect `LeftForeArm` / `RightForeArm` and `arm.json` cube sizes/heights and **keep hand/wrist skin cubes on their original scaled skin UV** so hands never turn into sleeves.

### Phase 5: Bounding-Box Measured 3D Prop Mounting
1. Run a quick Python bbox scan over `Head`, `BaseHair`, `UpperBody`, `Y2`, `UpBody`, `QIANBAI`/`HOUBAI`, `LeftLeg`/`RightLeg`, and `RightForeArm`.
2. Clear unwanted original ornament cubes (e.g., `hudiejie5`/`hudiejie6` bows, chest tie clutter) by setting `"cubes": []`—**never delete the bone object itself**, so inherited animations never break.
3. Append custom 3D props directly into the appropriate parent bone (`Head` for crowns/hairpins/buns, `UpperBody`/`UpBody` for collars/sashes/waist props/ribbons, `RightForeArm`/`LeftForeArm` for bracelets, `LeftLeg`/`RightLeg` for leg garters below skirt min-Y) using coordinates strictly outside the measured bounding boxes.

### Phase 6: YSM Spec 2 Packaging, Verification & Live Reload
Read [references/ysm-spec2-and-pitfalls.md](references/ysm-spec2-and-pitfalls.md) for the exact `ysm.json` Spec 2 schema and troubleshooting table.

1. Write `ysm.json` with `"spec": 2`, `"properties": { "free": true, "default_texture": "skin", "preview_animation": "gui" }`, proper `metadata.authors` + license attribution, and `"files": { "player": { "model": ..., "animation": ..., "texture": [...] } }`.
2. Update `texture_width` / `texture_height` consistently in **both** `models/main.json` and `models/arm.json`.
3. Package into `<model_name>_ysm_pack.zip` and verify integrity (`zipfile.testzip() is None`).
4. Sync directly to the user's Minecraft instance `config/yes_steve_model/custom/` if accessible.
5. Instruct the user to run `/ysm model reload` in-game, then press **`Alt + Y`** to select the model (reloading does **not** auto-equip) and **`Z`** to test extra wheel animations.
6. Inspect user screenshots and iterate (adjusting prop offsets, V-collar/detail layering, or colors) until sign-off.
