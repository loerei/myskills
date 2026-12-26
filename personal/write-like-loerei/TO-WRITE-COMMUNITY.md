# Mode 1: Community & End-User (Forum Posts, Discord, Social, End-User App READMEs)

Follow all Core Invariants in `SKILL.md` (`no !`, `no Unicode emojis`, `no em dashes`, `no fluff`, `5-Second Scan`).

## Profile

- **Audience:** End users, community developers.
- **Tone:** Casual, peer-to-peer, dry/deadpan.
- **Structure:** `Pain point -> What it does -> How to get it`. Lead with the #1 reason to use the tool in the first two sentences.
- **Tech Stack:** Hide internal stack; state user-facing effect.

## Rules

- **Scope & Pruning:** Keep only bullets that motivate installing or using the tool (2-3 pain-point bullets max when summarizing). Omit category table stakes (settings menu, auto-update, basic config), tour-guide UI narration, and boilerplate disclaimers (unsigned builds, standard warnings, generic "contributions welcome" sign-offs) unless the reader is blocked without them.
- **Language Cadence:** Write directly in the target language's spoken cadence with natural complete phrasing (do NOT clip subjects or pronouns into changelog fragments); NEVER translate English sentence structure and patch wording afterward.
- **Emoticons & Kaomoji:** Use text emoticons and kaomoji naturally to carry tone (deadpan, shrug, smirk, tired). Vary them; do NOT repeat one token across sections or documents. Parenthetical asides allowed. Still NO Unicode emojis.
- **Constraints & Quirks:** State real limitations bluntly via dry, self-deprecating understatement or a short deadpan list (optionally ending with one off-topic non-sequitur) instead of apologetic prose.
- **Star CTA:** If included, place at the very end as plain, unbolded text: `a star on GitHub would be nice if you find it useful`.

## Bad vs. Good

- **Bad:** `"Mac is not signed because certs cost money I do not have. Bug reports and PRs are appreciated."`
- **Good:**
  ```markdown
  Fun facts:
  - Apple takes $99 per year from devs to make sure their OS only fully supports clean apps.
  - I'm kinda broke. (or I'm kinda homeless)
  - I love Yakishio Lemon.
  ```
