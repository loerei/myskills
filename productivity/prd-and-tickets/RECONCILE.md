# Reconcile and Migrate Existing Specs (`!REC`)

Reconcile an existing `<epic-dir>` (`docs/specs/<NN>-<epic-slug>/`) against intervening commits, landed specs, live code, and current `PRD.md` / `tickets/*.md` invariants in [SKILL.md](SKILL.md).

## Workflow

1. **Resolve Baseline Commit**:
   - Read `Reviewed-At-Commit` from `PRD.md`. If missing, run `git log -n 1 --format=%H -- <epic-dir>` (if empty/untracked, skip the `git log` range and inspect live files on disk directly in Step 2).

2. **Audit Drift & Live Ground Truth**:
   - Run `git log --oneline <baseline>..HEAD -- <touched-paths>` (or `git log --oneline <baseline>..HEAD` when `Spec Depth: HORIZON` or paths are seam-level).
   - Inspect live files on disk to verify all referenced paths, symbols, contracts, assumptions, and ticket dependencies still hold (flagging obsolete, already-implemented, or conflicting specs).
   - Inspect intervening completed PRDs in `docs/specs/` that landed after `<baseline>` plus any listed `Upstream Prerequisite` dirs and their trace vaults (`/tmp/deep-review-trace-<short_title>/00-initial-context/da-initial/`, falling back to git history if absent), adapting the downstream spec to the landed architecture.

3. **Audit Template, Horizon Concretization & Spec Hygiene**:
   - Diff `PRD.md` and `tickets/*.md` against `## Workflow` (step 3 invariants) and `## Templates` in [SKILL.md](SKILL.md); stage format migration updates wherever the spec drifts.
   - **Semantic Split Gate**: Migrating legacy `## Problem Statement` into `## Intent`, optional `## Hard Constraints`, and `## Problem Framing` MUST appear explicitly in the Update Plan and receive user confirmation of immutable vs. mutable placement (even under active edit approval unless the user already confirmed the split).
   - **`HORIZON -> CONCRETE` Concretization**: When `PRD.md` marks `Spec Depth: HORIZON` and prerequisite capabilities have landed, concretize `Target Area / Seam` anchors -> verified `- **Files:**` links, re-ground `## Problem Framing` against live code, add grounded Prototype Snippets and concrete `Verification Command`s, reconcile `## Upstream Assumptions`, update `Reviewed-At-Commit` to `HEAD`, and set `Spec Depth: CONCRETE` (keep `HORIZON` only if the user explicitly requests staying high-level).
   - **`REVIEWED` Reset Rule**: Whenever `!REC` applies a semantic migration or substantive drift update to a PRD marked `Review Status: REVIEWED`, reset `Review Status` to `TO_BE_REVIEWED` (preserve `REVIEWED` ONLY on zero-drift no-op).
   - **Clean Self-Contained Artifacts**: Put drift narratives, prior-commit comparisons, and rejected-draft items ONLY in the chat Update Plan. NEVER write `"Reconciling <sha> showed..."` or `"Skip creating <DroppedDraftThing>"` ghost references into `PRD.md` or `tickets/*.md`.

4. **Draft Update Plan & Await Approval**:
   - If zero drift and zero format/brownfield/horizon gaps are found, report `"No updates needed"` with the verified baseline commit and stop without editing.
   - Otherwise, output a compact per-file delta table (`File | Drift / Gap | Proposed Update`), include any ticket filename renames already known to contradict updated scope, and stop for user approval before editing (unless explicit edit approval is active).

5. **Apply & Post-Apply Slug / Link Sync**:
   - After applying approved edits (including any scope pivot decided by the user during approval), compare each ticket's final title/deliverables against its current filename `<slug>`.
   - If a ticket's filename `<slug>` contradicts its final scope (e.g., still says `providers` after removing providers, or `normalize` after dropping normalization), you **MUST** rename the file (preserving its numeric `<key>`) and update `PRD.md` `## Tickets`, every `Blocked by` reference, and any sibling links — unless the user explicitly instructed you to keep the old filenames.
   - Verify the final directory listing (`tickets/*.md`) matches `PRD.md` `## Tickets` with zero broken or stale filenames before reporting completion.
