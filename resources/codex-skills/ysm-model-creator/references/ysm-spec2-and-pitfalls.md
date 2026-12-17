# YSM 2.x Spec 2 Manifest & Troubleshooting Reference

## 1. Standard `ysm.json` (Spec 2, YSM 2.2.1+ / 2.6.x)

```json
{
  "spec": 2,
  "metadata": {
    "name": "Model Display Name",
    "tips": "Short description\nSupports newlines",
    "license": {
      "type": "CC BY-NC-SA 4.0"
    },
    "authors": [
      {
        "name": "Creator Name",
        "role": "Design & Modeling"
      }
    ]
  },
  "properties": {
    "height_scale": 0.7,
    "width_scale": 0.7,
    "extra_animation": {
      "extra0": "Action 1",
      "extra1": "Action 2"
    },
    "preview_animation": "gui",
    "default_texture": "skin",
    "free": true
  },
  "files": {
    "player": {
      "model": {
        "main": "models/main.json",
        "arm": "models/arm.json"
      },
      "animation": {
        "main": "animations/main.animation.json",
        "arm": "animations/arm.animation.json",
        "extra": "animations/extra.animation.json"
      },
      "animation_controllers": [],
      "texture": [
        "textures/skin.png"
      ]
    }
  }
}
```

> **Note on scale**: Models built at ~40 units tall (like `wine_fox`) either omit `height_scale` (using YSM's default 0.7) or explicitly set `0.7`. Models built at ~29 units tall use `~0.9–1.0`.

---

## 2. Standard YSM Bone & Locator Conventions

- **Head**: `Head` (auto-tracks player pitch/yaw).
- **Arms & Held Items**: `RightArm` / `LeftArm` (optionally with `RightForeArm` / `LeftForeArm`), containing empty locator bones `RightHandLocator` and `LeftHandLocator` positioned at the palm grip. **Never delete empty locator groups.**
- **First-Person Arm (`models/arm.json`)**: Copy only arm/forearm/hand/locator bones; remove `parent` on root `RightArm`/`LeftArm` and reset their root `rotation` to `[0, 0, 0]`.
- **Always-On Dynamic Physics**: Put wave-motion tail (`Tail -> Tail2 -> ... -> TailN`), ear twitch, and hair sway in `parallel0` inside `main.animation.json` so they blend continuously over `idle`, `walk`, `run`, and `sit`.

---

## 3. Bounding Box Measurement Snippet (Run Before Mounting 3D Props)

```python
import json

with open("models/main.json", encoding="utf-8") as f:
    geo = json.load(f)

def bbox(cubes):
    xs, ys, zs = [], [], []
    for c in cubes:
        o, s = c["origin"], c["size"]
        xs += [o[0], o[0] + s[0]]
        ys += [o[1], o[1] + s[1]]
        zs += [o[2], o[2] + s[2]]
    return (round(min(xs), 2), round(max(xs), 2)), (round(min(ys), 2), round(max(ys), 2)), (round(min(zs), 2), round(max(zs), 2))

for b in geo["minecraft:geometry"][0]["bones"]:
    if b.get("cubes"):
        print(f"{b['name']:16s} cubes={len(b['cubes']):2d} bbox={bbox(b['cubes'])}")
```

---

## 4. Common Pitfalls & Instant Fixes

| Symptom / Error | Root Cause | Fix |
|---|---|---|
| `[json.exception.type_error.302] type must be number, but is null` | Missing `"spec": 2` at root of `ysm.json` (e.g., used `"file_version"` instead) | Set top-level `"spec": 2` and nest asset paths under `"files": { "player": { ... } }`. |
| Reload succeeds with 0 errors, but model is missing or has no skin | Missing `"free": true` or `"default_texture"` in `properties`, OR user didn't switch model after reload | Add `"free": true` and `"default_texture": "<png_stem>"`; tell user to press `Alt + Y` to equip after `/ysm model reload`. |
| Hands disappeared / turned into sleeves | Bulk UV remapping overwrote hand/wrist cubes inside `LeftForeArm`/`RightForeArm` or `arm.json` | Inspect cube `origin.y` & `size`; restore original scaled skin UV on hand/wrist cubes (`size <= 3.2` or lowest Y) in both `main.json` and `arm.json`. |
| 3D props (crown, gourd, talismans, leg garter) are invisible | Coordinates fall inside thick hair (`BaseHair`), chest coat (`Y2`), or skirt (`QIANBAI`) bounding boxes | Run the bbox script above and place props strictly outside measured bounds (e.g., leg garter below skirt `minY`, crown above `BaseHair maxY`). |
| Clothes look blurry / muddy after recoloring | Original `256×256` clothing UV islands are too small | Expand atlas to `1024×512` (2× nearest-neighbor base on left, `128×128` HD hand-painted garment tiles on right) and remap garment cubes; update `texture_width: 1024, texture_height: 512` in both `main.json` and `arm.json`. |
| Scratch-built face looks blocky/wide | Raised thick cubes used for eyes/brows on a bare head cube | Paint high-res eyes/blush/mouth onto a smooth head UV face and wrap thin layered angled hair bangs around the cheeks, or build on a compliant pro base rig. |
| Removing original ornaments breaks animations | Deleted the bone node instead of emptying its cubes | Keep the bone node in `bones[]` and only set `"cubes": []`. |
