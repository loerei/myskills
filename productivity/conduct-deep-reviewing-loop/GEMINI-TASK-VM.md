# Gemini Task VM-First Mode (Default)

Applies by default when `!LNK` is NOT active. Loaded alongside `GEMINI-TASK-GUIDE.md` (which holds shared topology, Layer 3 isolation, snapshot packaging, and common failure modes). Decouples mid-loop execution from `GeminiConnector.exe` so local disconnects only block setup and final sync.

## 1. Execution Overrides

| Concern | VM-First Override |
| :--- | :--- |
| Setup (local PC required once) | Confirm local repo access, record `Baseline Commit` (and SHA-256 hashes for any modified/untracked target or upstream DAs), copy 100% of clean workspace files within the declared `Ownership Ceiling` (`WHOLE_REPO`: full repo; `WHOLE_ORG`: full org; excluding only standard exclusions per `GEMINI-TASK-GUIDE.md` §3.1) into the Main Agent VM, create `<gdrive_vault>` with `00-initial-context/` and an initial versioned baseline checkpoint `.zip` shard(s) (`< 9 MB` each), and **MUST register** `<queue_dir>/sessions/<convo_id>.json` (`{"convoId":"<convo_id>","url":"<convo_url>","mode":"vm"}`) whenever `<queue_dir>` (default `<local_trace_root>/gemini-refill-queue/`) is reachable so fallback refill is ready if automated wakeups stop resetting the turn cap. In the Setup reply, show the exact `Win+R` command with resolved paths for VM mode (default, connector refreshes disabled): `"<skill-root>\scripts\start_watcher.bat" "<queue_dir>" 9222 info connector vm` (NEVER execute `start_watcher.bat` from the sandbox). If writing `<queue_dir>/sessions/` is blocked or unreachable, report it explicitly and append the conversation URL as the 6th argument (`"<skill-root>\scripts\start_watcher.bat" "<queue_dir>" 9222 info connector vm "<convo_url>"`) so one command registers the session (even if another watcher is already running) and starts the watcher. |
| Mid-loop execution (zero local dependency) | Execute all file reads, symbol verification at gate, `<review_dir>` writes (`Context.md`, `reports/`, `host/State.md`, `host/Analyzation.md`), target DA mutations + `.bak.md`, and `round-<NN>/` archiving inside the Main Agent VM. Do NOT invoke local connector tools mid-loop, do NOT emit `restart_connector`, and do NOT track `lastAckAt`. |
| Checkpointing & VM reset recovery | After each completed round (and before any refill/pause), build **versioned** checkpoint `.zip` shard(s) (`< 9 MB` each, e.g. `checkpoint-r<NN>.zip` or `checkpoint-r<NN>-part01..NN.zip`) via `python3 <skill_dir>/scripts/shard-snapshot.py --mode checkpoint --slug <short_title> --round <N> --repo-root <vm_repo_root> --include <path> [...]` (preserves `<review_dir>/host/` and `.bak.md`, while excluding VCS, deps/build/cache, and secrets) and upload them to `<gdrive_vault>`. Include `<review_dir>`, mutated target DAs, `.bak.md` (if active), and the cumulative round trace directories (`00-initial-context/` and `round-01/`..`round-<NN>/`). Record all verified checkpoint Drive file ID(s) in `host/State.md`, delete temporary local checkpoint shard directories after upload verification succeeds, and emit the Drive file ID(s) in the round summary. NEVER overwrite the sole last-known-good checkpoint archive in place. If VM files are missing on any turn or after compaction, restore from all latest verified checkpoint shard(s) in `<gdrive_vault>` before resuming the active tier/step. |
| Fallback CDP sentinel refill | **Do NOT trigger refills between normal waves**; for $B \le 10$ let `<Automated subagent execution update>` reset the per-turn cap automatically, and for $B > 10$ dispatch in sub-waves of $\le 10$ before gating. Invoke fallback refill **ONLY** if `invoke_subagent` rejects with `Maximum of 10 parallel conversations per turn exceeded` (and waiting for an in-flight wakeup cannot resolve it) or if the loop would halt without an active subagent pending. In that fallback, finish in-flight subagents, persist `host/State.md`, upload versioned checkpoint `.zip` shard(s) to `<gdrive_vault>` if VM state changed, and: if a watcher is running (`mode: "vm"` registered), end the assistant response with **exactly one bare final non-empty line** (plain text, NO code fence, NO trailing punctuation): `[[REFILL_REQ:<convo_id>:<nonce>]]` (`<convo_id>` MUST match the registered session ID verbatim; `<nonce>` MUST match `[A-Za-z0-9-]{1,64}` with NO underscores; NEVER emit a filled-in token anywhere else in the response or when not requesting a refill), then end the turn immediately. If no watcher is running, report `Fallback refill needed (<used>/10 subagents; next batch requires <B>). Send 'C' to continue.` (and, if auto-refill is requested, instruct the user to launch `scripts/start_watcher.bat` from Windows File Explorer or `Win+R`; NEVER execute it from the sandbox). |
| End-of-run local sync (local PC required once) | Triggered on `FINAL_PASS`, `PLAN_INFEASIBLE`, `ABORTED_MUTATION_FAILURE`, or a user-requested `!PA` sync. **If local PC is disconnected:** upload the complete final archive (mutated DAs, `.bak.md` if `!PA`, full `<trace_vault>`, sharded `< 9 MB` per `.zip` if needed) to `<gdrive_vault>`, report the Drive file ID(s)/URL and exact pending local sync paths, keep `sessions/<convo_id>.json` intact only if resuming auto-sync later (or delete once user takes over manually), and halt asking the user to reconnect and reply `"Sync"` or `"Continue"`. Do NOT fabricate local writes. **If connected:** run a **code-drift check** against recorded `Baseline Commit` / setup hashes; if any target/upstream DA or reviewed source file changed locally since setup, STOP and report drifted paths without overwriting. Otherwise write back ONLY mutated target DA(s), `.bak.md` (if `!PA`), and the **full cumulative** `<trace_vault>` (`00-initial-context/`, every `round-01/` through `round-<NN>/`, plus `final-verified-da/` on `FINAL_PASS`; NEVER overwrite source code files). Verify all expected folders exist at the local destination (and report the synced round range + file count) before deleting `<queue_dir>/sessions/<convo_id>.json`. |

## 2. Watcher Sentinel Contract

- `scripts/refill-watcher.mjs` (and `scripts/start_watcher.bat`) default to `--watch-mode vm`, which disables `GeminiConnector.exe` proactive bounces, pre-kill warnings, post-settle wakes, wake-budget tracking, and on-demand `restart_connector` requests (quarantined into `failed/`). When running in `--watch-mode auto`, sessions registered with `"mode":"vm"` are also excluded from connector bounces and wakes.
- The watcher accepts a sentinel ONLY when ALL hold:
  1. The latest turn in DOM order is `section[data-test-id="model-response"]` (never `user-query` or scrolled-off older turns).
  2. `data-turn-status="settled"` and no stop button is visible, sustained across `idleDebounceMs`.
  3. The final non-empty trimmed line matches `^\[\[REFILL_REQ:([A-Za-z0-9-]+):([A-Za-z0-9-]{1,64})\]\]$` with `<convo_id>` matching the registered session ID.
  4. The server-issued `data-model-response-turn-id` (or `<nonce>` only if the attribute is missing) is not already recorded in `.connector-state.json` (`seenSentinelTurns`).

## 3. VM-First Execution Loop

```mermaid
flowchart TD
    Setup["Setup (Local PC once): Verify access, record Baseline hash, copy Ceiling to VM, init <gdrive_vault>, register session (mode: vm)"] --> Roster["VM: Select/Load Roster & Determine DAG Tier"]
    Roster --> Dispatch["Dispatch Current Tier L3 Subagents in Parallel (Clean-Slate, Snapshot File ID(s) + Inline Context)"]
    Dispatch --> Collect["VM: Collect Responses -> Write <review_dir>/reports/<Role>.md"]
    Collect --> Gate["VM: Verify Cited Files on VM Copy -> Gate per HOW-TO-GATE.md"]
    Gate --> HasFixes{"Blocking Issues /<br/>Early Suspension?"}
    HasFixes -->|"No"| NextTier{"More Active<br/>DAG Tiers?"}
    NextTier -->|"Yes"| Dispatch
    NextTier -->|"No"| Mutate["VM: Write State.md & Analyzation.md (Zero DA Mutation)"]
    HasFixes -->|"Yes"| CR{"!NCR Active?"}
    CR -->|"No"| RunCR["Dispatch Step 4B Cross-Reviewers -> Gate & Incorporate"]
    CR -->|"Yes"| MutateFix["VM: Mutate Target DA(s) (+ .bak.md) -> Write State.md & Analyzation.md"]
    RunCR --> MutateFix
    MutateFix --> Checkpoint
    Mutate --> Checkpoint["VM -> GDrive: Archive round-NN/ + Upload Versioned checkpoint-rNN[-partXX].zip (+ DA Delta, or Fresh Snapshot on File Delete/Rename)"]
    Checkpoint --> Verdict{"Verdict in<br/>State.md?"}
    Verdict -->|"ROUND_REVISION_NEEDED"| PA{"!PA Active &<br/>Budget B == 0?"}
    PA -->|"Yes"| Pause["Halt, Return <gdrive_vault> Link & Checkpoint ID(s) -> Await 'C', '<N>C', 'Sync', or Rollback"]
    PA -->|"No"| Roster
    Verdict -->|"ROUND_PASS"| Roster
    Verdict -->|"FINAL_PASS / INFEASIBLE / ABORTED"| LocalCheck{"Local PC<br/>Connected?"}
    LocalCheck -->|"No"| ParkDrive["Upload Final Archive Shard(s) to GDrive -> Report File ID(s) & Ask User to Reconnect"]
    LocalCheck -->|"Yes"| DriftCheck{"Local Matches<br/>Setup Baseline?"}
    DriftCheck -->|"No"| Conflict["STOP: Report Drifted Paths (Do NOT Overwrite)"]
    DriftCheck -->|"Yes"| SyncBack["Write Back Mutated DAs + <trace_vault> Only (Never Source) -> Delete Session JSON"]
```

## 4. VM-First Failure Modes & Recovery

| Failure Mode | Recovery Action |
| :--- | :--- |
| Local repo folder is not connected at Setup | Halt before Step 1 and request folder connection. Do NOT start a VM-only loop without copying the verified Ceiling and recording baseline hashes. |
| VM resets or loses workspace/review files mid-run | Download and extract all latest verified checkpoint `.zip` file ID(s) from `<gdrive_vault>` into the VM, verify `host/State.md` and target DAs exist, then resume the pending round/tier without restarting Round 1. |
| GDrive checkpoint upload fails | Retry once; if still failing, retain state in VM, keep the previous verified Drive checkpoint ID(s) untouched in `host/State.md`, report the exact error to the user, and pause before destructive operations. |
| Local PC is disconnected at end-of-run sync | Upload final archive shard(s) (`< 9 MB` each: DAs, `.bak.md` if `!PA`, full `<trace_vault>`) to `<gdrive_vault>`, report the Drive file ID(s)/URL and pending local paths, and stop awaiting reconnect + `"Sync"`. NEVER claim local files were updated. |
| Local drift detected at end-of-run sync | Do NOT overwrite local files. Report exact drifted paths alongside the Drive archive ID/URL so the user can merge or choose the winning version manually. |
| Sentinel emitted but watcher does not refill (tab redirected or DOM changed) | Watcher auto-opens/reopens missing VM session tabs (tracking target IDs to avoid duplicate tabs on redirect/login). Check `watcher.log` for `tab_redirected_or_loading`, `reopen_error`, or `no_turns` warnings, or send `'C'` manually to continue. |
