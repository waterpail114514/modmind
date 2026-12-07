# Pixel relief eyes and face-only corrections

User-approved update on 2026-10-04. This supersedes the eye construction and nose
recommendations in the older contract; all other accepted craftsmanship stays intact.

For newly generated or explicitly revised eyes use `style:"pixel_relief"`.
Build coarse rectangular pixel cells from closed solids: attached eye-white backing,
slightly raised iris, pupil recessed relative to iris, small raised square highlights.
The eyelid moves independently of the eyebrow. No spherical eyes, octagonal iris,
flat decals or floating pixel blocks. Retain character-specific spacing, shape,
palette and expression from original references. Reuse the method, never a character's
fixed pixel map or colors. Archived `style:"cuboid"` stays reproducible.

Omit anatomical noses and nose-shadow geometry for these pixel people. Refine angular
cheek and jaw connections with restrained chamfers and continuous shading, preserving
the Minecraft shape language. Do not add a spherical head, recessed chin or fragmented
facial patches. Face-only repairs preserve accepted head proportions, hair, body,
clothing, rig and animation. Inspect actual exported front/quarter/profile faces and
blink frames, including geometry behind hair and mouth placement.

The production implementation is `worker/cuboid_eyes.py` in VOXSMITH. Local examples
and verification are in `artifacts/pixel-face-studies-20261004`; these are reference
studies, not a fixed appearance template for future characters.
