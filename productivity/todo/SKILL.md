---
name: todo
description: Use when tracking cross-session tasks, deferred ideas, or resuming or overtaking work across repositories.
---

# Todo

Maintain one centralized markdown board per repository (`<TODO_DIR>/<repo-slug>/`), splitting the lightweight open index from per-entry detail files and archived `done/` entries so session starts stay small.

```text
<TODO_DIR>/<repo-slug>/
├── index.md           # Highest Entry: #N + open entries (WIP, To-do, For Consideration)
├── entries/<N>.md     # Open entry details (Session, Created/Updated, Details, Progress)
└── done/<N>.md        # Closed entry archive (moved from entries/ when Done)
```

## 1. Config, Layout & Legacy Migration

Resolve `TODO_DIR` in order:
1. `AGENT_TODO_DIR` environment variable, if set and non-empty.
2. `TODO_DIR=<path>` inside `~/.agents/todo.env` (Windows: `%USERPROFILE%\.agents\todo.env`).
3. If neither exists or the file lacks `TODO_DIR`: stop and ask the user where to store centralized todo files, write `TODO_DIR=<chosen-path>` to `~/.agents/todo.env`, and create `<TODO_DIR>` if absent.

- NEVER place `TODO_DIR` inside a public or git-tracked repository directory unless gitignored.
- `<repo-slug>` is `basename(<repo-root>)` lowercased with non-alphanumerics collapsed to `-`, or `general` outside a repository.
- If `<TODO_DIR>/<repo-slug>/index.md` is missing and legacy `<TODO_DIR>/<repo-slug>.md` exists, migrate once before reading or updating:
  1. Read `Highest Entry: #<N>` (or compute the max `#N` across all entries if absent).
  2. Write each open entry (`WIP`, `To-do`, `For Consideration`) verbatim to `<repo-slug>/entries/<N>.md`, and each `Done` entry verbatim to `<repo-slug>/done/<N>.md` (preserving existing IDs, checkboxes, `Session`, `Created`/`Updated`, `Details`, and `Progress`).
  3. Write `<repo-slug>/index.md` with `Highest Entry: #<max>` and one-line links for open entries grouped under `## WIP`, `## To-do`, and `## For Consideration`.
  4. Verify the written entry file count matches the parsed `#N` entry count, then delete `<TODO_DIR>/<repo-slug>.md`. If counts mismatch or parsing fails, STOP, leave the legacy file intact, and report the error.
- If neither `index.md` nor the legacy file exists, create `<TODO_DIR>/<repo-slug>/index.md` from the template below (plus `entries/` and `done/` on first write).

## 2. Resume, Auto-Maintenance & Continuity

- On session start in a repository or `/todo` invocation, read `<TODO_DIR>/<repo-slug>/index.md` ONLY (do NOT bulk-read `entries/` or `done/` unless inspecting a specific `#N`) and briefly summarize open `WIP`, `To-do`, and `For Consideration` entries before taking action.
- **Sticky activation:** Once this session creates, claims (`WIP`), or overtakes `#N`, automatically update `<N>.md` (and `index.md` on title, status, or `Done` transitions) at meaningful milestones for the rest of the session and across checkpoints without asking per write. Reading or discussing the board stays read-only unless explicitly asked to log.
- Register `<TODO_DIR>/<repo-slug>/index.md`, active `entries/<N>.md` paths, and active `todo` skill status in `What To Re-read After A Checkpoint.md` under `## Referenced Artifacts` and `## Active Skills` so sticky maintenance survives compaction.

## 3. Update, Ownership & Overtake Rules

- `index.md` owns `Highest Entry: #<N>`, board listing, and active status sections. Entry files (`entries/<N>.md`, `done/<N>.md`) own `Session`, `Created`/`Updated`, `Details`, and `Progress`.
- Assign monotonically increasing `#N` IDs per repository (`#1`, `#2`, ...; never reuse). Re-read `index.md` immediately before creating an entry, create `<N+1>.md` in the matching folder, and update `Highest Entry: #<N+1>` (plus the open line in `index.md`, unless created as `Done`) in the same turn.
- To resolve `#N`, check `entries/<N>.md` first, then `done/<N>.md`. If absent in both, report not found instead of guessing.
- Re-read the target `<N>.md` immediately before editing and patch only the affected fields (never bulk-rewrite untouched entries or files). Convert a legacy flat `**Session:**` line to the nested bullet list only when updating or overtaking that entry.
- Keep `index.md` and `<N>.md` aligned on every status transition:

| Status | Checkbox | File Location | `index.md` Action |
| :--- | :--- | :--- | :--- |
| `WIP` | `- [/]` | `entries/<N>.md` | List under `## WIP` |
| `To-do` | `- [ ]` | `entries/<N>.md` | List under `## To-do` |
| `For Consideration` | `- [ ]` | `entries/<N>.md` | List under `## For Consideration` |
| `Done` | `- [x]` | Move to `done/<N>.md` | Remove `#N` line (do NOT archive lists in `index.md`) |

- Refresh `Updated: YYYY-MM-DD HH:mm` on status change.
- Maintain `**Session:**` as a nested list (`+2` spaces under `- **Session:**`) of unique ``[<Session Title>](conversation://<conversation-id>) (`<short-id>`)`` bullets with an **exact single-owner invariant** (one `**(Owner)**` tag per entry across all statuses):

| Event | `**Session:**` & Board Behavior |
| :--- | :--- |
| Create entry (any status) | Add current session sub-bullet with `**(Owner)**`. |
| Contribute note, link, or review (no `Overtake`) | Append current session sub-bullet without `**(Owner)**` (if absent); leave existing `**(Owner)**` unchanged. |
| `Overtake #<N>` | Keep all prior session bullets as history, strip `**(Owner)**` from the prior owner, and add `**(Owner)**` to your session bullet (in-place if listed, else appended). |

- Keep `Progress` sub-bullets unmarked (`- YYYY-MM-DD HH:mm: <note>`, no checkboxes) and append **only at meaningful milestones** (creation/claim, status transition, `Overtake`, confirmed root cause or decision, PR/commit/artifact created, blocker hit, or pause/handoff). NEVER log routine reads or intermediate tool chatter. Link PRs, artifacts, files, or concise code notes in `Details`.

### Overtake Protocol (`Overtake #<N>`)

1. **Resolve & inspect before writing:** Identify `#N` (ask if missing or ambiguous) and locate it in `entries/<N>.md` or `done/<N>.md`. Inspect the current `**(Owner)**` session (or last listed session on legacy entries) via available session-history tools or logs, linked PRs/artifacts, and workspace VCS state (`git status`, branches, worktrees). State gaps if history is unavailable instead of guessing.
2. **Conflict gate:** If uncommitted workspace edits, an unmerged branch/worktree for `#N`, or signs of an active prior session are detected, STOP and report the discovered state to the user before modifying `**Session:**` or repository files.
3. **Preserve status unless instructed:** Transfer `**(Owner)**` inside `#N`'s current location (ask before reopening `done/<N>.md` back to `entries/<N>.md`; move to `## WIP` only when implementation starts or requested).
4. **Record & resume:** Refresh `Updated`, append `- YYYY-MM-DD HH:mm: Overtaken from <prev-short-id> by <new-short-id>; <verified baseline / remaining scope>.` under `**Progress:**`, register `<TODO_DIR>/<repo-slug>/index.md` and `#N` in `What To Re-read After A Checkpoint.md`, and summarize inherited state.

## 4. Templates

### `index.md`

```markdown
# Todo: <Repo Name>
Highest Entry: #0

## WIP

- [/] **#1** [<Entry Title>](entries/1.md) (`<owner-short-id>`)

## To-do

- [ ] **#2** [<Entry Title>](entries/2.md)

## For Consideration

- [ ] **#3** [<Entry Title>](entries/3.md)
```

### `entries/<N>.md` / `done/<N>.md`

```markdown
- [/] **#1 <Entry Title>**
  - **Session:**
    - [<Prior Session Title>](conversation://<conversation-id>) (`<short-id>`)
    - [<Current Session Title>](conversation://<conversation-id>) (`<short-id>`) **(Owner)**
  - **Created:** YYYY-MM-DD HH:mm | **Updated:** YYYY-MM-DD HH:mm
  - **Details:** <Scope, decision context, PR/artifact/file links, or code notes>
  - **Progress:**
    - YYYY-MM-DD HH:mm: <Milestone or state transition>
```
