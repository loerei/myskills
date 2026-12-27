# Gemini Task Runtime Adapter

Applies when executing `conduct-deep-reviewing-loop` in Gemini Task. Overrides Layer 1/Layer 2 topology, subagent I/O, and trace vault storage while preserving all DAG routing, gating, cross-review, modifier (`!PA`, `!SP<N>`, `!NC`, `!BF`/`!GF`, `!NCR`, `!CRC<N>`, `!NBF`, `!REF`), and verdict invariants in `SKILL.md`, `REVIEW-HOST-GUIDE.md`, `HOW-TO-GATE.md`, and `CR-Guide.md`.

## 1. Execution Mode Routing

Select the runtime mode at Step 1, record `Execution Mode: VM_FIRST` or `Execution Mode: LOCAL_LINKED` in `<review_dir>/host/State.md` (NEVER in `Context.md`, to preserve Layer 3 isolation), and read the matching subdoc alongside this file:

| Condition | Active Subdoc |
| :--- | :--- |
| `!LNK` absent (default) | VM-first + Google Drive checkpoint + CDP sentinel mode: see [GEMINI-TASK-VM.md](GEMINI-TASK-VM.md) |
| `!LNK` present (case-insensitive) | Local-disk + `GeminiConnector.exe` watcher mode: see [GEMINI-TASK-LOCAL.md](GEMINI-TASK-LOCAL.md) |

## 2. Shared Runtime Overrides

| Standard Protocol (`SKILL.md` / `REVIEW-HOST-GUIDE.md`) | Gemini Task Override |
| :--- | :--- |
| 3-layer topology (Layer 1 -> ephemeral Layer 2 `review_host` -> Layer 3 Reviewers) | **2-layer flattened topology:** Main Agent executes BOTH Layer 1 and Layer 2. Subagents run ONLY as Layer 3 Domain Reviewers and Cross-Reviewers (nested subagents are unsupported). |
| Custom subagent registration (`define_subagent` for `review_host` / `reviewer` with write tools) | Skip `define_subagent`. Invoke default read-only subagents directly for Layer 3 roles. |
| Shared filesystem for subagents writing `<review_dir>/reports/` and `<review_dir>/sandbox/` | **No shared VM or subagent write access:** Main Agent stages clean source snapshot `.zip` shard(s) (`< 9 MB` each) to Google Drive (passing ONLY exact file ID(s), never any Drive folder URL) for read-only Layer 3 inspection, or inlines small inputs when archiving is unavailable. Subagents return markdown reports in their final response; Main Agent writes all `<review_dir>` files and target DA mutations in the active execution environment (per `GEMINI-TASK-VM.md` or `GEMINI-TASK-LOCAL.md`). |
| Ephemeral Layer 2 reset between rounds | Main Agent persists across rounds. At every round boundary **and immediately after any context compaction**, before executing the next step, re-read `SKILL.md`, `GEMINI-TASK-GUIDE.md`, the active mode subdoc (`GEMINI-TASK-VM.md` or `GEMINI-TASK-LOCAL.md`), `REVIEW-HOST-GUIDE.md`, `HOW-TO-GATE.md`, `CR-Guide.md`, `<review_dir>/Context.md`, `<review_dir>/host/State.md`, and `<review_dir>/reports/` as sole protocol and state authority; NEVER rely on compaction summaries or prior-round impressions for routing, gating, mutations, or reviewer briefs. Emit one exact status line at every round boundary (including non-`!PA` auto-advancing rounds; emit inline before starting the next round without ending the turn): `"Context has not been compacted"` OR `"Context has been compacted, I have re-read SKILL.md, GEMINI-TASK-GUIDE.md, <active_mode_subdoc>, REVIEW-HOST-GUIDE.md, HOW-TO-GATE.md, CR-Guide.md"` (emit the second form only after those re-read calls succeed in the current round). |
| `!K` / `!PK` teardown of finished `review_host` subagents | No-op (no Layer 2 subagents exist; completed Layer 3 subagents terminate automatically). On `!FPA`, stop awaiting/processing active subagents, keep `.bak.md` intact, and pause. |
| Unlimited subagents per turn | **10 parallel subagents per model turn:** The runtime enforces `Maximum of 10 parallel conversations per turn exceeded` per model turn and resets the counter on every new turn, including `<Automated subagent execution update>` callbacks, user messages, and watcher refills. Track `used_subagents_in_turn` per model turn (resetting to `0` on each). For any wave with $B \le 10$, wait for active subagents to finish; the automated callback resets the cap for the next wave with NO refill trigger needed. For a single wave with $B > 10$, dispatch in sub-waves of $\le 10$ (waiting for an automated callback between sub-waves) and gate only after the entire wave completes. Trigger the refill watcher **only as a fallback** if `invoke_subagent` rejects with the 10-subagent/turn cap (indicating callbacks stopped resetting it) or if a required continuation stops without an in-flight subagent to wake it. |

## 3. Layer 3 Subagent Dispatch & Collection

1. **Snapshot Archive & Inline Input Packaging:** Because Layer 3 subagents cannot write files and do not share the Main Agent VM:
   - **Ceiling Completeness (No Slimming):** MUST package 100% of files inside the declared `Ownership Ceiling` minus ONLY standard exclusions (VCS dirs, dependency/build/cache dirs, binary assets, secrets such as `.env`, `.bak.md`, and review/trace dirs; skip unreadable entries without aborting and record them in `Context.md`):
     - `WHOLE_REPO`: entire repository minus standard exclusions.
     - `WHOLE_ORG`: entire organization (all accessible repositories and directories under the org root) minus standard exclusions.
     - NEVER omit or subset in-scope source, test, fixture, or config files to fit a single archive.
   - **Multi-Shard Packaging (`< 9 MB` per `.zip`) & Base/Delta Reuse:** Run `python3 <skill_dir>/scripts/shard-snapshot.py` (`python` on Windows) instead of hand-rolling zip/sharding logic:
     - **Base snapshot (Step 1, upload once):** `--mode snapshot --slug <short_title> --repo-root <repo_root> [--extra-repo <sibling_repo|alias=path> ...] [--extra-file <external_da> ...]`. Outputs standalone POSIX-path `.zip` shards (`base-part01.zip`, …; `ZIP_DEFLATED` level 9, default `--max-mb 8.8`, strictly `< 9 MB` to stay under Google Drive's 10 MB download cap) plus `manifest.json` under `<repo_root>/.scratch/snapshot-<slug>/` (override via `--out-dir` in VM staging; never inside `<review_dir>`). Respects `.gitignore` via `git ls-files --cached --others --exclude-standard` inside git repos (falling back to directory walk otherwise, with hard excludes still enforced) so ignored build/temp/distributed-skill folders do not bloat shards. Embeds one clean copy of this skill's L3 reviewer guides, `CR-Guide.md`, and domain subdocuments under `_skill/` (host-only docs excluded; pass `--no-skill-guides` only if not needed). Single-repo entries stay relative to `--repo-root`; multi-repo entries prefix every repo with its alias/basename (aborting on collisions or reserved names `_external`/`_skill`) and place `--extra-file` under `_external/<hash>/`. NEVER hand-pick folders (e.g. `src/`, `test/`) as the default snapshot input; pass `--repo-root` (and `--extra-repo` for `WHOLE_ORG`) so 100% of the filtered Ceiling is packaged.
     - **DA delta (rounds where Target DAs mutate):** `--mode delta --slug <short_title> --round <N> --repo-root <repo_root> --file <mutated_da> [...]` outputs `da-r<NN>[-partXX].zip` instead of re-uploading unchanged base shards (or inline small mutated DAs) when target DA files were modified in-place. If Step 7 deleted, renamed, or decomposed any target DA file (e.g. WBS restructuring or Problem Reframing), rebuild a fresh base snapshot (`--mode snapshot`) instead of a `--mode delta` overlay so deleted files never persist as ghosts in Layer 3 sandboxes.
     - **Verification & cleanup:** The script verifies CRC32, shard sizes, zero cross-shard duplicates, and 100% union match against the filtered manifest (record `skippedUnreadable` in `Context.md`, and honor any `gitWarning` if `.scratch/` is not gitignored). Upload shards to Google Drive staging (`deep-review-trace-<short_title>/00-initial-context/` or `snapshots/`), then delete the entire temporary shard directory and `manifest.json` immediately after upload verification (or before rebuilding/falling back on failure); NEVER leave staging archives in the local trace root or `<review_dir>`.
   - **Per subagent brief:** Pass exact `<review_dir>/Context.md` inline (plus `_skill/CR-Guide.md` or inline `CR-Guide.md` for Cross-Reviewers, and `<AuthorRole>.md` when applicable), the ordered snapshot archive **file ID(s)** (`base-part*` first, then `da-r<NN>.zip` if present — or inline mutated Target DAs), and the exact relative paths inside the extracted tree for Target DA(s), declared `Upstream` DA(s), `_skill/<Role>-REVIEWER-GUIDE.md`, and ONLY matching `_skill/<subdoc>.md` domain subdocuments. Instruct the subagent to download all file ID(s) in parallel and extract them in order into one sandbox directory to inspect live files directly.
   - **Fallback:** For single-file/tiny targets or when archive upload is unavailable, inline the required DA(s), guides, subdocuments, and source excerpts directly.
2. **Isolation & Banned Tokens:** NEVER include `<review_dir>/host/`, sibling reviewer reports, or prior-round trace artifacts inside any snapshot shard. NEVER pass `<review_dir>/host/` contents, sibling reviewer reports, Google Drive **folder** URLs/IDs, or iteration tokens (`Round`, `Sweep`, `Targeted`, `Re-verify`, `Re-audit`, `Fix`, `Pass`, `Iteration`, `Previous round`) in subagent roles or prompts.
3. **Output Override:** Instruct each Layer 3 subagent to return the complete `<Role>.md` (or `<AuthorRole>-CR-<CrossReviewerRole>.md`) markdown report directly in its final response instead of writing to `<review_dir>/reports/` or `<review_dir>/sandbox/`.
4. **Tier & Cross-Review Batching:** Dispatch all active roles in the same DAG tier (or all Cross-Reviewers in the same wave) in parallel in one turn, then wait for all subagents in the batch to finish before gating. If a single wave has $B > 10$, split dispatch only into sub-waves of $\le 10$ across `<Automated subagent execution update>` wakeups, and wait for **all** sub-waves in that wave to finish before gating. NEVER dispatch Tier $T+1$ before Tier $T$ clears gate, and NEVER skip Step 4B Cross-Review (including on Early Suspension) unless `!NCR` is explicitly active or remediation has `Cross-Review Roles: None`; honor the user's configured Wave Cap (`UNLIMITED` or `!CRC<N>`) without imposing a lower runtime cap.
5. **Persistence & Grounding Verification:** Write each returned report verbatim to `<review_dir>/reports/<Role>.md` (or `<AuthorRole>-CR-<CrossReviewerRole>.md`). Before accepting any defect or Required Fix at gate, inspect the cited files, callers, symbols, and configs directly in the active working copy (VM copy for `VM_FIRST`, local disk for `LOCAL_LINKED`).

## 4. Shared Trace Vault Layout & Delivery

- **Vault Binding:** Record the `<trace_vault>` path/URL (and any Drive staging folder ID) ONLY in `<review_dir>/host/State.md` (NEVER in `Context.md`, to preserve reviewer isolation).
- **Vault Layout:**
  ```text
  deep-review-trace-<short_title>/
  ├── 00-initial-context/
  │   ├── Context.md
  │   └── da-initial/          # Unmutated target DA snapshot(s)
  ├── round-<NN>/
  │   ├── State.md
  │   ├── Analyzation.md
  │   ├── Reviewer_Choice_Rationale.md
  │   ├── reports/             # Accepted <Role>.md, Gated_Issues, Explain, CR files
  │   ├── da-pre-mutation/     # Pre-mutation .bak.md snapshot(s)
  │   └── da-post-mutation/    # Target DA snapshot(s) after round mutations
  └── final-verified-da/       # Populated on FINAL_PASS
  ```
- **User Delivery:** Before every `FINAL_PASS`, `PLAN_INFEASIBLE`, or `ABORTED_MUTATION_FAILURE` handoff, verify `<trace_vault>` contains `00-initial-context/`, every `round-01/` through `round-<NN>/`, and `final-verified-da/` (on `FINAL_PASS`), NEVER only the final round (report any missing or unrecoverable round explicitly). On `FINAL_PASS`, surface any `[Product / Scope Advisory]` entries from final-round `Analyzation.md`; on `PLAN_INFEASIBLE`, present `Technical Impasse / Invalid Premise Analysis` without stamping `REVIEWED`. Include the clickable `<trace_vault>` path or Drive URL, synced round range, and active `round-<NN>/` or `final-verified-da/` subfolder in every `!PA` pause message and terminal report.

## 5. Shared Failure Modes & Recovery

| Failure Mode | Recovery Action |
| :--- | :--- |
| Subagent enters `BLOCKED` state | NEVER auto-approve via follow-up message. Surface the confirmation prompt to the user and wait. |
| Subagent omits required report sections or cites unverified symbols | Verify target files directly in the active working copy; send at most 1 targeted follow-up to the same subagent with the verified snippet, or reject/downgrade the finding at gate per `HOW-TO-GATE.md`. |
| Source snapshot shard(s) fail to build/upload, exceed 9 MB, skip restricted files, fail Ceiling completeness check, or cannot be extracted by a subagent | Skip unreadable entries without aborting and record skipped paths in `Context.md`. If any shard is `>= 9 MB` or the post-build manifest diff misses any in-scope file within `Ownership Ceiling` (or any Target/Upstream DA), re-shard and rebuild before uploading; NEVER omit in-scope files to fit a single archive and NEVER dispatch reviewers against an unverified snapshot. If upload or extraction still fails, fall back to inlining the required DA(s), guides, subdocuments, and referenced source excerpts directly in the subagent brief. |
| Context compaction occurs mid-round | Execute the §2 post-compaction re-read rule before any action, emit §2's compacted status line after those reads succeed, then resume the active tier/step without starting a new round. |
| `invoke_subagent` hits the 10-subagent/turn cap (wakeup stopped resetting) or turn stalls without an in-flight subagent | Save active round and pending tier/wave to `<review_dir>/host/State.md`, pause and trigger the fallback refill per the active mode subdoc, then on refill reset `used_subagents_in_turn = 0`, re-read `host/State.md` and active guides, and dispatch the pending batch (chunking to $\le 10$ if $B > 10$). |

## Domain Terms and Tag Commands

- **`!LNK` (Local-Linked Mode)**: Use the local-disk and `GeminiConnector.exe` watcher protocol instead of the default VM-first mode (Default: `absent` -> load `GEMINI-TASK-VM.md`; Timing: `Start-time`).
  - **Agent Action**:
    1. Match case-insensitively (`!lnk` matches `!LNK`).
    2. Record `Execution Mode: LOCAL_LINKED` in `<review_dir>/host/State.md` (NOT `Context.md`, to preserve Layer 3 isolation).
    3. Read `GEMINI-TASK-LOCAL.md` instead of `GEMINI-TASK-VM.md` at Step 1, every round boundary, and after any context compaction.
    4. When `!LNK` is absent, record `Execution Mode: VM_FIRST` in `host/State.md` and read `GEMINI-TASK-VM.md`.
