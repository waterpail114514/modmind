# Mandatory hair self-check — user correction, 2026-10-02

Applies to generation, repair and review. Follow the CURRENT character's reference
hairstyle, not the last diagnostic screenshot. A frontal big-rectangle fringe is
not acceptable merely because its primitives are cuboids.

1. SCALP COVERAGE: Inspect front, side, rear and quarter. Distinguish intentional
exposed forehead/parting in the reference from accidental skin stripes or scalp
between hair roots. For an unwanted exposed area, either fit opaque overlapping
hair locks to cover it OR locally recess/trim the hidden scalp/head volume behind
the intended hair silhouette. Do not shrink the entire face or inflate every lock.
Preserve solid head volume, face/neck contact and correct head proportions. A patch
must not create another hole from the opposite angle. Re-render all four views.
2. PROGRESSIVE BLOCK TAPER: Front locks must not be a few oversized, uniformly wide
rectangular planks. Use several thick cuboid segments that gradually change width
and depth toward tips, like the good narrowing rhythm of the rear locks. Keep
moderate wide/mid/narrow locks, unequal lengths and natural overlapping directions.
No all-equal planks, giant forehead tiles, parallel thin pipes, horizontal slices
or smooth alpha leaf replacement. A significant segment must have real thickness.
If a lock is too broad, split/reduce that local mass while maintaining scalp coverage;
do not convert the whole hairstyle to many tiny strips.
3. REFERENCE HAIRSTYLE: Identify the parting/root direction, dominant diagonal fringe,
side flicks, volume distribution, lengths and rear attachment from available reference.
Check that the actual silhouette shows those landmarks. Block construction alone is
not likeness. Mark inferred unseen rear details honestly instead of inventing evidence.

Only for REVIEW responses: in addition to the normal fields, return
hair_checks:{
 "scalp_coverage":{"passed":boolean,"checked_views":["front","side","rear","quarter"],"evidence":string,"issues":[strings],"repair":string},
 "strand_taper":{"passed":boolean,"checked_views":["front","side","rear","quarter"],"evidence":string,"issues":[strings],"repair":string},
 "reference_hairstyle":{"passed":boolean,"checked_views":["front","side","rear","quarter"],"evidence":string,"issues":[strings],"repair":string}
}.
Each record must refer to actual visible evidence. For scalp_coverage identify the
view and region of unwanted exposure or explain coverage; do not label every natural
forehead pixel a defect. For strand_taper identify oversized named locks, uneven
connections and whether tips narrow. For reference_hairstyle compare actual landmark
directions and state uncertainty. A bald/fully helmeted reference can pass with a
specific explanation that no hair is expected. Any failed check blocks acceptance,
regardless of aggregate score. Give localized repairs; repair must be nonempty on
failure and issues empty on success. Do not add hair_checks to geometry-only JSON.
