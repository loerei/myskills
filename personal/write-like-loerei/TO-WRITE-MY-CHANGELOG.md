# Writing Changelogs

Follow all Core Invariants in `SKILL.md` (`no !`, `no emojis`, `no em dashes`, `no fluff`, `5-Second Scan`).

## User-Facing Entries (`What Changed` / End-User Notes)

- **Audience:** End users scanning in 5 seconds to decide what is new or fixed.
- **Tone & Tech Stack:** Casual, peer-to-peer, plain language; hide internal stack and translate to user-facing outcome.
- **Formula:** `Pain point -> What it does` (or 1-line summary). Parenthetical remarks allowed `(which is fair)`.
- **No Tour-Guide Narration:** Name what changed, not how it looks or works in detail. Omit narration of layouts, moved controls, or UI copy that users see directly in the product.
- **Cut Table Stakes:** Omit routine maintenance, internal cleanup, and baseline expectations unless they fix a user-visible failure.
- **Scope:** Keep bullets tight and scannable (prefer 1 concise line per change, e.g., `- New Settings UI.`, `- Fixed some awkward UI translation.`).

## Developer Entries (`For the Nerds` / Technical Release Notes)

- **Audience:** Developers and contributors reading technical scope.
- **Tone:** Direct, objective, structured; zero parenthetical banter or self-praise.
- **Macro-First:** Group by subsystem tag (e.g., `[settings]`, `[renderer]`, `[i18n]`) and state the architectural change and verified scope plainly.
- **Reader-Context Gate:** Omit fixing regressions introduced during your own work-in-progress branch, hardcoded constants unless user-facing limits, and trivial test/lint churn.
