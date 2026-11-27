// Retired with the simplified UI mode (2026-11).
//
// This smoke drove MinimalProjectStart's "describe an idea, get a draft project"
// path. That surface was removed together with the mode switch, so there is no
// UI left for the script to exercise. Project drafts are still created by the
// workbench through project:createDraft, which is covered by
// scripts/workspace-simplification-smoke.mjs and the draft service unit tests.
console.log('skipped: minimal-creation smoke covered a removed UI surface')
