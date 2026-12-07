# Writing Changelogs

Follow all Core Invariants in `SKILL.md` (`no !`, `no emojis`, `no em dashes`, `no fluff`, `5-Second Scan`).

## User-Facing Entries (`What Changed` / End-User Notes)

- **Plain user outcome, zero internals:** State only what changed for the user. Omit internal formats, codecs, protocols, UI layout narration, and routine cleanup unless fixing a user-visible failure.
- **One short clause, zero yapping:** Aim for ~4-10 words per bullet. Cut AI filler (`can now automatically`, `an issue where`, `certain`), double-clause explanations, and invented examples.

| Jargon | Not jargon, too much yapping | Good |
| :--- | :--- | :--- |
| `Added WebP/AVIF transcoding pipeline for cover art.` | `App can now automatically shrink and convert your cover images so they load much faster.` | `Faster cover image loading.` |
| `Fixed OAuth2 PKCE refresh token race condition on idle resume.` | `Fixed an issue where some users got unexpectedly signed out after leaving the app open for a while.` | `Fixed random sign-outs after waking from sleep.` |
| `Migrated virtual list measurement to ResizeObserver.` | `Lists no longer overlap or jump around when you scroll through items with long titles.` | `Fixed overlapping rows on long titles.` |

## Developer Entries (`For the Nerds` / Technical Release Notes)

- **Direct & macro-first:** Group by subsystem tag (e.g., `[settings]`, `[renderer]`, `[i18n]`) and state the architectural change and verified scope plainly; zero banter or self-praise.
- **Reader-context gate:** Omit regressions introduced and fixed within your own WIP branch, hardcoded constants unless user-facing limits, table-stakes guard checklists, and trivial test/lint churn.
