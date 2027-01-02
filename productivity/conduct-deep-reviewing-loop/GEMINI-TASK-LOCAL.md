# Gemini Task Local-Linked Mode (`!LNK`)

Applies ONLY when `!LNK` (case-insensitive) is active. Loaded alongside `GEMINI-TASK-GUIDE.md` (which holds shared topology, Layer 3 isolation, snapshot packaging, and common failure modes).

## 1. Local-Linked Overrides

| Concern | Local-Linked Override |
| :--- | :--- |
| `<review_dir>`, reports, and DA mutations | Read/write `<review_dir>` files, `.bak.md`, and target DA mutations directly on the connected local filesystem. |
| Authoritative `<trace_vault>` | Local folder `<local_trace_root>/deep-review-trace-<short_title>/` when connected (Google Drive holds snapshot `.zip` shard staging ONLY). Fall back to Google Drive (`<gdrive_vault>`) as the authoritative trace vault only when no local trace directory is connected. |
| Grounding verification at gate | Before accepting any defect or Required Fix, inspect the cited local files, callers, symbols, and configs directly on disk. |
| Refill watcher registration & wake budget | **MUST register** once at Step 1 whenever `<queue_dir>` (default `<local_trace_root>/gemini-refill-queue/`) is reachable by writing `<queue_dir>/sessions/<convo_id>.json` (`{"convoId":"<convo_id>","url":"<convo_url>","mode":"local"}`; omitting `"mode"` also defaults to `"local"`), keeping both connector-bounce notifications and fallback refill ready. In the Step 1 reply, show the exact `Win+R` command with resolved paths for local mode (enables connector bounces, since `start_watcher.bat` defaults to `vm`): `"<skill-root>\scripts\start_watcher.bat" "<queue_dir>" 9222 info connector local` (NEVER execute `start_watcher.bat` from the sandbox). If writing `<queue_dir>/sessions/` is blocked or unreachable, report it explicitly and append the conversation URL as the 6th argument (`"<skill-root>\scripts\start_watcher.bat" "<queue_dir>" 9222 info connector local "<convo_url>"`) so one command registers the session (even if another watcher is already running) and starts the watcher. Delete that file before pausing on `!PA` or exiting on `FINAL_PASS`, `PLAN_INFEASIBLE`, or `ABORTED` (re-register on resume). |
| Fallback refill trigger | **Do NOT trigger refills between normal waves**; for $B \le 10$ let `<Automated subagent execution update>` reset the per-turn cap automatically, and for $B > 10$ dispatch in sub-waves of $\le 10$ before gating. Invoke fallback refill **ONLY** if `invoke_subagent` rejects with `Maximum of 10 parallel conversations per turn exceeded` (and waiting for an in-flight wakeup cannot resolve it) or if the loop would halt without an active subagent pending. In that fallback, finish in-flight subagents, save state to `<review_dir>/host/State.md`, and: if watcher is running, write `<queue_dir>/<convo_id>-<nonce>.json` containing `{"convoId":"<convo_id>","nonce":"<unique-id>","url":"<optional_convo_url>","message":"Refilled. Read host/State.md, re-read the active Gemini Task guides, and continue."}` as the **final tool call** and end the turn immediately; otherwise end the turn, report `Fallback refill needed (<used>/10 subagents; next batch requires <B>). Send 'C' to continue.`, and (if auto-refill is requested) instruct the user to launch `scripts/start_watcher.bat` from Windows File Explorer or the Run dialog (`Win+R`). NEVER execute `start_watcher.bat` from the agent sandbox. |
| Proactive connector bounce & wake ack | Agents MAY drop `"action":"restart_connector"` into `<queue_dir>/<convo_id>-<nonce>.json` while local writes still work (the watcher coalesces concurrent requests into one `GeminiConnector.exe` restart and replies after settle). On `System: Connection with the user's machine is Restarting...`, keep doing non-local work or pause until the wake-up message arrives. On `System: ...wake you up...`, verify local access or resume if paused (skip if already working); once a local write succeeds after the wake, update `<queue_dir>/sessions/<convo_id>.json` with `"lastAckAt":"<ISO-8601-UTC>"` so the watcher resets its unacked-wake budget. NEVER write counter fields into `sessions/<convo_id>.json`; the watcher tracks the budget in `.connector-state.json` and stops sending wakes after 5 unacked wakes, awaiting manual intervention, a newer `lastAckAt`, or a new `refill`/`restart_connector` request. |

## 2. Local-Linked Execution Loop

```mermaid
flowchart TD
    Init["Main Agent (L1+L2): Init local <review_dir>, Context.md, <trace_vault>/00-initial-context/, session JSON & Drive snapshot .zip shard(s)"] --> Roster["Select/Load Roster & Determine DAG Tier"]
    Roster --> Dispatch["Dispatch Current Tier L3 Subagents in Parallel (Clean-Slate, Snapshot File ID(s) + Inline Context)"]
    Dispatch --> Collect["Collect Responses -> Write <review_dir>/reports/<Role>.md Locally"]
    Collect --> Gate["Verify Cited Local Files on Disk -> Gate per HOW-TO-GATE.md"]
    Gate --> HasFixes{"Blocking Issues /<br/>Early Suspension?"}
    HasFixes -->|"No"| NextTier{"More Active<br/>DAG Tiers?"}
    NextTier -->|"Yes"| Dispatch
    NextTier -->|"No"| Mutate["Write State.md & Analyzation.md (Zero DA Mutation)"]
    HasFixes -->|"Yes"| CR{"!NCR Active?"}
    CR -->|"No"| RunCR["Dispatch Step 4B Cross-Reviewers per REVIEW-HOST-GUIDE.md -> Gate & Incorporate"]
    CR -->|"Yes"| MutateFix["Mutate Target DA(s) Locally (+ .bak.md) -> Write State.md & Analyzation.md"]
    RunCR --> MutateFix
    MutateFix --> Sync
    Mutate --> Sync["Archive Round Artifacts to <trace_vault>/round-NN/ (+ Stage DA Delta .zip if Mutated) -> Purge Local Scratch"]
    Sync --> Verdict{"Verdict in<br/>State.md?"}
    Verdict -->|"ROUND_REVISION_NEEDED"| PA{"!PA Active &<br/>Budget B == 0?"}
    PA -->|"Yes"| Pause["Delete Session JSON -> Halt, Return <trace_vault> Path/Link -> Await 'C', '<N>C', or Rollback"]
    PA -->|"No"| Roster
    Verdict -->|"ROUND_PASS"| Roster
    Verdict -->|"FINAL_PASS"| Final["Stamp Primary DA -> Archive final-verified-da/ -> Purge <review_dir> -> Delete Session JSON -> Return <trace_vault> Path/Link"]
    Verdict -->|"PLAN_INFEASIBLE / ABORTED"| Halt["Purge <review_dir> -> Delete Session JSON -> Return Impasse/Failure & <trace_vault> Path/Link"]
```

## 3. Trace Sync Points

1. **Step 1 (Init):** Create `<trace_vault>/00-initial-context/`, save `Context.md` and unmutated target DA(s), register `<queue_dir>/sessions/<convo_id>.json` (`"mode":"local"`), and run `scripts/shard-snapshot.py --mode snapshot` (`--repo-root` + optional `--extra-repo` / `--extra-file`, per `GEMINI-TASK-GUIDE.md` §3.1) to stage the initial `< 9 MB` source snapshot shard(s) to Google Drive.
2. **Step 3A (Post-Round Archive):** After applying verified local DA mutations and writing `host/State.md` and `host/Analyzation.md`, archive all round artifacts into `<trace_vault>/round-<NN>/` (on local disk when connected; on Google Drive only in cloud fallback), run `scripts/shard-snapshot.py --mode delta --round <N>` to stage in-place mutated Target DA(s) to Drive (or rebuild `--mode snapshot` if any target DA file was deleted, renamed, or decomposed), then purge local `<review_dir>/reports/`, `<review_dir>/sandbox/`, `<review_dir>/host/trace/`, `<review_dir>/host/Analyzation.md`, and temporary shard directories.
3. **Pause / Exit:** Delete `<queue_dir>/sessions/<convo_id>.json` before pausing on `!PA` or exiting on `FINAL_PASS`, `PLAN_INFEASIBLE`, or `ABORTED`.

## 4. Local-Linked Failure Modes & Recovery

| Failure Mode | Recovery Action |
| :--- | :--- |
| Target local repo folder is not connected or write access is denied | Request folder connection before Step 1. If a write fails mid-mutation, restore all target DAs from `.bak.md`, set `ABORTED_MUTATION_FAILURE`, archive trace to `<trace_vault>`, purge `<review_dir>`, delete session JSON, and halt. |
| Local device disconnects mid-session | Do NOT fabricate local writes. Complete any in-flight cloud subagent collection and report exact pending local mutations; resume on disk once the device reconnects. |
| Trace vault archival fails (local disk or Google Drive) | Preserve the round snapshot in an alternate directory outside `<review_dir>`, report the exact failed paths and error to the user, and offer to retry archival without discarding round state. |
| Watcher stops sending wake-ups after 5 unacked wakes | Check connector health manually, perform a successful local write and update `"lastAckAt"` in `sessions/<convo_id>.json` (or drop a new `refill`/`restart_connector` request), then resume. |
