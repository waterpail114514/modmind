# Pinned adoption metadata corpus

These are upstream file snapshots for local classification regression tests, not
production code or a claim that every downloaded project builds or runs.
`provenance.json` records the repository, commit, original path and SHA-256 of
every file. Upstream license files are retained where provided; snapshots keep
their original authorship and are not relicensed under ModMind's license.

Run `python scripts/fetch-adoption-corpus.py` to verify/reuse the pinned cache;
`--refresh` explicitly selects current upstream commits. The tests run offline.
Only small metadata and representative source files are fetched. No Gradle
scripts, Java classes, pack scripts, downloaded JARs or game resources are run.

Config-only Enigmatica snapshots and packwiz snapshots with missing indexed
files are deliberately incomplete. Missing information must remain unknown.
The Fabulously Optimized and Additive repository roots are collections: the
user must select a concrete export/version instead of receiving a guessed mod
project. Generated mutations and synthetic archive-layout cases are declared
separately in the tests and are not attributed to upstream authors.
