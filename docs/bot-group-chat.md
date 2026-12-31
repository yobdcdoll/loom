# Bot Identity & Group Chat — Product Spec v0 (issue #9)

Status: product spec v0 for GitHub issue #9 (owner decision 2026-12-31: after session visibility #8, add a persistent bot identity and a group chat platform). **Product definitions only — no architecture selection.** Data model, multi-participant event schema (sender / reply-to), concurrency & project locking, persona injection and mention parsing are for an independent architecture review (≥ 2 options) with owner sign-off before any build.
Depends on: issue #8 (`docs/visibility.md` — Running section, board statuses, transcript preview / export must exist first).
Language: all copy below is English default. It keeps the existing model: external coding agents only (Claude Code / Codex / DSH), no self-built agent, no step / time budgets, one run = one agent.

---

## 1. Why (and what this is not)

- **Why bot identity**: the owner's pain is discoverability and visibility — a bot is hard to find and its workers are invisible. The fix is a **persistent, always-visible identity per project**: one bot with a name and a one-line persona, bound to the project directory, whose home shows its sessions, active runs and workers in one place.
- **Why group chat**: let the owner bring bots into a project room and trigger work with an explicit `@mention` — a human-in-the-loop collaboration surface, **not** an autonomous multi-bot chat.
- **This is not**: a general chat product, a new agent runtime, an automation platform, or an Orca-style full ecosystem (connectors, scheduled bots, bot marketplaces, cross-channel presence). See §3.7.

### 1.1 Comparable products — what they do, what we take, what we don't copy

| Product / source | User-visible pattern | What we take | What we don't copy |
| --- | --- | --- | --- |
| **Orca bots** (Orca README / app, 2026-12) | Persistent bots in the left sidebar with "Needs you / unread / working" states; bots live in Slack / Feishu / Linear / GitHub / mobile; workers and their worktrees visible; deep links back into Orca to review or step in. | Persistent per-project identity; a fixed entry that never disappears; worker / session visibility; explicit "needs you" and human review. | External channels (Slack / Feishu / Linear / GitHub), scheduled automations, bot groups, mobile / remote, marketplace / guest links, Orca-sized ecosystem. |
| **Grok Bot** (xAI "Grok Bot 1.0", "Shared Bots", iMessage group chat, 2026) | Shared "team" bots added to Slack / Teams / video calls; a bot added to an iMessage group answers when asked (finds options, runs a poll, returns a booking link); group messages stay out of the Bot app; only the owner can DM the bot; community Telegram bridge uses pairing codes + admin/member roles. | Bot as a participant in a shared thread that responds when addressed; owner remains the controller; one thread = one shared context; keep it assistant-like (does the asked task, returns the result). | Consumer messaging channels (iMessage / Telegram / Slack), general assistant features (polls, bookings), multi-user sharing / roles / profiles, bot-to-bot choreography. |
| **Slack "Building agents for multiplayer"** (official Slack developer guidance) | "Respond when addressed"; act on `app_mention` rather than every message; reply in thread; make transparency, privacy and who-can-stop clear; ambient listening is opt-in. | **@mention-only trigger, no ambient listening by default**, serialized thread replies, explicit owner control (Stop / queue). | Ambient channel listening, channel-level settings, workspace permission models. |
| **Multi-bot OSS pitfalls** (OpenClaw `allowBots` / `require_mention`, A2A discussion guides, neutree-ai #244) | Two bots in one thread produce **double responses**, **infinite loops**, and **no routing** (nobody decides who answers); implicit thread mentions silently bypass mention rules; naive bot-to-bot triggers need self-event filters, allow-lists, hop caps and a termination rule. | Hard guardrails in v0: **one bot per message, only the owner triggers, zero bot-to-bot auto replies, one run at a time per room, queue cap and manual stop**. | Bot-to-bot triggering (even opt-in), router / moderator bots, loop policies — out of scope until a proven need. |

Sources: Orca README (`D:/workspace/orca/README.md`); Grok Bot announcements / docs (`https://grok.com/news/introducing-grok-bot`, `https://docs.x.ai/grok-bot/shared-bots`, iMessage group coverage Dec 2026); Slack Developer Docs "Building agents for multiplayer" (`https://docs.slack.dev/ai/building-for-multiplayer/`); OpenClaw `allowBots` PR #160752, neutree-ai/agent-platform issue #244, opencrew A2A discussion guides.

**Reading**: every mature product keeps the bot a **participant addressed by a human**, not an autonomous member; the documented failure modes of multi-bot rooms are exactly what our v0 rules forbid. Our wedge is not "more bot chat" — it is a bot **bound to a local project directory** whose runs stay auditable in the same shell (sessions / board / transcript).

### 1.2 User scenarios (priority order)

1. **S1 — Ask the project bot (bootstrap, 1:1)**: the owner opens a project they have not touched for a week and types `@`/opens `Message <bot>`: "what changed last week and what should I pick up next?" The bot's session runs in the bound directory with its persona, returns the answer with a session record; the owner can follow up in the same session.
2. **S2 — Project bot + a guest bot in a room (human-directed review)**: in a room, the owner `@project-bot implement the fix` → reads the diff in the right panel → `@review-bot review this diff` (a bot invited from another project; it works in its own directory with the diff as text/context the owner provides or it reads the shared thread). Only the owner decides who speaks next; there is no automatic back-and-forth.
3. **S3 — Delegate one task from the room, watch it live**: the owner `@bot analyze the logs` while another bot run is still active → the trigger queues (tray `For <bot>`), starts after the current run ends, the owner can `Stop` or edit / delete the queued trigger; the result lands as a normal session with diff / transcript.

**Not scenarios (explicitly rejected in v0)**: bots debating each other to reach consensus; bots that monitor a channel and speak unprompted; a manager bot that routes work to other bots; scheduled digests or daily stand-ups from a bot; sharing a room with other humans over the network.

---

## 2. Part A — Bot identity (one persistent bot per project)

### 2.1 Bot fields

| Field | Definition | Default / rules |
| --- | --- | --- |
| **Name** | Display name of the bot | Default `<project> bot`; editable; 1–24 characters; shown in sidebar, bot home, room messages |
| **One-line persona** | One sentence describing how the bot should behave | Default empty; ≤ 140 characters; shown on bot home header and applied as a standing instruction to the bot's sessions (mechanism is architecture's job) |
| **Bound directory** | The bot's workspace = the project's local directory | Read-only here; changed only by moving/changing the project directory (not in v0) |
| **Default agent** | Claude Code / Codex / DSH (if integrated) | Inherits the app default agent; changeable per bot |
| **Default model** | Default model for that agent | Inherits the app default model for that agent; changeable per bot; changing agent resets to that agent's default |
| **Avatar** | Auto avatar (initial letter on neutral surface + small agent mark) | No upload in v0 |

- One bot per project in v0 (no second bot in the same project). The bot follows the project lifecycle: removing a project from the list hides its bot; there is no separate "delete bot" in v0.
- The bot is **not** a new agent runtime: no long-term memory beyond the external agent's own session resume + the persona line; no connectors; no proactive triggers (it runs only when the owner starts a bot session or @mentions it in a room). Persona is one line, **not** a system prompt editor.

### 2.2 Fixed entry & Bot home (aligned with the four-region layout, `docs/visibility.md` §4)

- **Entry**: the **`Bots` icon in the leftmost icon toolbar** (next to `Workspace` and `Board`). Clicking it switches the left sidebar to the **Bots list** — one row per project's bot (20px avatar + bot name + running dot when any of its runs is active) — always available even if the project is collapsed. Click a bot row → **Bot home** in the center main area. (The Workspace view keeps Running + project/session tree as in #8; bots are not duplicated inside project trees.)
- **Bot home** (main-area page):
  - **Header**: avatar, bot name, one-line persona, `loom · /path/to/dir` (bound directory, middle-truncated + copy), `Claude Code · Opus 5.5` (default agent · model), `Edit bot` (name / persona / default agent / default model), primary `Message <bot>`.
  - **Active now** (only when a run is active): the bot's running session(s) with current activity one-liner, live elapsed and a `Stop` button — the same data as the sidebar Running section (#8), scoped to this bot.
  - **Sessions**: every session run by this bot (bot-started sessions and room runs, room runs labelled `From room: <room name>`), with the #8 state badges (`Running` / `Completed` / `Failed` / `Stopped` / `Incomplete` / `Not started`); click a row → opens the full session page. Workers / subagents remain visible through the existing session nesting + `View process` (#8).
  - **`Message <bot>`**: opens the new-session composer with the bot's default agent + model preselected (still editable like any session) and the session labelled `Bot` in the project tree; the resulting session appears in Bot home and in the project session list.
- The `Bots` section and Bot home are the answer to "can't find the bot": one fixed place, one row per project, never hidden by collapsed projects or by a long session list.

### 2.3 Copy (English)

- `Bots` · `Bot` · `Edit bot` · `Message <name>` · `New session with <name>` · `Active now` · `Sessions` · `From room: <room name>`
- Fields: `Name` · `One-line persona` · `Bound directory` · `Default agent` · `Default model`
- Persona placeholder: `e.g. Knows this repo's conventions and keeps changes small.`
- Hint under persona: `Persona is a one-line standing instruction for this bot's sessions. It is not a system prompt editor.`
- Validation: `Name can't be empty (1–24 characters).` · `Persona can be up to 140 characters.`
- Save feedback: `Saved` (inline, 1.5 s).

---

### 2.4 Bot memory & self-improvement — Orca research and LOOM product definition (owner request, 2026-12-31; pending confirmation)

Owner: "the bot should have its own self-improving memory for different projects — you can study how Orca does it; what it does may not be good."

#### 2.4.1 How Orca does it (observed 2026-12-31 on this machine: bots `idea`, `lead`, `scout`, `product`)

| Aspect | What Orca actually does |
| --- | --- |
| Where memory lives | Per-bot files under `~/.orca/bots/<name>/`: `SOUL.md` (persona / standing rules), `MEMORY.md` (the index — one line per fact, newest first, optional `· from: Feishu/Lark oc_…, 用户…; another agent` provenance), `memory/<topic>.md` (longer notes), `memory/journal/YYYY-MM.md` (item activity journal), `memory/archive.md` (superseded lines struck through with `~~…~~` + `replaced <date>`), `skills/` (per-bot skills). Auto-generated `AGENTS.md` tells the bot how to use it. |
| What is loaded | `SOUL.md` + the whole `MEMORY.md` index are loaded into every session of that bot (today: `idea` ≈ 5.9 KB, `lead` ≈ 5.5 KB), regardless of which project or task a session belongs to. `memory/<topic>.md` is read on demand. |
| Who writes | The bot itself, in prose, using ordinary file edits during a conversation ("writing is thinking"). Orca's CLI only exposes `orca bot memory forget --fact '<its words>'` (a line removed any other way is put back — the index is watched/rebuilt). There is **no automatic extractor / summarizer** and no structured schema. |
| Positive | Human-readable Markdown; continuity across all of the bot's chats; topic files keep long notes out of the index; archive keeps history; `forget` gives a safe remove path. |
| Weak spots (observed) | 1) **Scoped per bot, not per project** — one flat index mixes unrelated projects: `idea`'s `MEMORY.md` holds Feishu reply rules, Tayama MV review feedback (coffee cup, smoke), T3 dispatch environment, laptop RGB lighting, personal job-search decisions and model-routing workarounds side by side → cross-project bleed. 2) **No automatic induction**: memory only grows when the bot hand-writes a line; lessons are not distilled from corrections or accepted runs; duplicates and stale lines appear (`lead`'s `MEMORY.md` has near-duplicate lines for the same version rule and GitHub-workflow rule). 3) **No lifecycle**: no entry id / scope / status / source session / confidence / expiry; no way to say "this only applies to project X"; revoking means deleting or forgetting a line. 4) **Privacy mix**: owner-private facts sit next to product rules in the same always-loaded file. 5) **Prompt-level enforcement only**: "never store secrets" is an instruction, not a check. |

#### 2.4.2 LOOM product definition — three memory layers per bot (proposal, pending owner confirmation)

All memory belongs to a bot and is visible in **Bot home → Memory**; every entry has text, scope, author (`Agent` / `You`), source session link + date, and status.

| Layer | Scope | What goes in | Who writes | Where visible / editable | Loaded into which sessions |
| --- | --- | --- | --- | --- | --- |
| **Project memory** | one bot × one project (the bot's bound project) | Preferences, conventions and pitfalls for **that project**: e.g. `Use npm test`, `The owner prefers small patches`, `Don't touch the migrations folder unless asked` | **Agent may write automatically** at turn end from that session (marked `Auto`); user can add / edit / delete | Bot home → Memory → `This project`; entries show source session link, date, author; Edit / Delete | Bot sessions and room runs **in that project only** |
| **Lessons (self-improvement)** | same project scope by default; can be promoted by the user | Distilled, actionable **lessons** from explicit corrections and accepted outcomes: "When <situation>, do <action> (because <reason>)" — e.g. `After the owner corrects the scope, re-read the request before editing` | **Agent writes automatically** after a correction or accepted run (marked `Auto`); user can add / edit / **Archive** / Delete; nothing hidden | Bot home → Memory → `Lessons` (this project); id, date, source session, status `Active` / `Archived`; Edit / Archive / Delete / `Pin to general` | Same-project sessions as a short `Lessons for this bot in this project` block |
| **General (cross-project)** | bot-wide, across all its projects | Bot-level habits and owner preferences that are **not** project-specific: tone, reporting style ("reply in the thread"), tool quirks, "give absolute paths" | **User only.** The agent may *suggest* "Pin to general?" but never auto-writes it; user can edit / revoke | Bot home → Memory → `General` | Every session of this bot, in every project |

Rules (all deterministic, not prose-only):

- **No automatic cross-project bleed**: Project memory and Lessons of project A never load in project B; only General crosses. Promotion is a user action (`Pin to general`, confirm: `Use this in every project? It will be shared across this bot's projects.`); demoting a General entry back to a project is also a user action.
- **Agent write policy**: auto-writes happen only at the end of a bot session/turn, only into that session's project layers, only from what happened in that session (source = session id + turn); never into General; never edits or deletes user-authored entries. After a write the turn result line shows a quiet note `Memory updated: 2 entries · View` (opens Memory). Everything the agent wrote is visible and editable in Bot home → Memory — **no hidden memory**.
- **Revocable**: user can Edit, Archive (stops being used, kept in history) or Delete (forgets immediately) any entry. Reset actions: `Clear this project's memory` (project memory + lessons for this project, confirm) and `Reset bot memory` (all three layers, confirm). Archived/deleted entries are never injected again.
- **Limits (bounded prompt budget)**: General ≤ 100 entries; Project memory ≤ 200 entries per project; Lessons ≤ 100 entries per project; each entry ≤ 300 characters. When a layer is full the agent must archive/replace an old entry instead of appending; the Memory panel shows `183 / 200`. Injected budget stays small (~≤ 2 KB General + ≤ 2 KB project layers per session).
- **Privacy**: memory is stored locally with the bot/project data and never synced by LOOM; it is sent to the external agent only as prompt text when applied. Secrets are not allowed (agent instructions + a warning when an entry looks like a secret: `This looks like a secret. Remove it?`). The session's `⋯ → Details` lists `Memory used: N items` (click → the entries), and the **transcript header** lists the memory items applied to that session, so exports are auditable.
- **Empty state (Bot home → Memory)**: `No memory yet. Project memory and lessons appear here after sessions; general memory is added by you.`
- **Inbox independence**: memory does not depend on the 1:1 / inbox question (§3.8). `Message <bot>` sessions read/write memory exactly like room runs; an inbox, if ever added, would be a message view, not a memory layer.

#### 2.4.3 Copy (English)

`Memory` · `This project` · `Lessons` · `General` · `Auto` · `You` · `Active` · `Archived` · `Edit` · `Archive` · `Delete` · `Pin to general` · `Remove from general` · `Source: session <title>` · `Memory updated: N entries · View` · `Clear this project's memory` · `Reset bot memory` · `Use this in every project? It will be shared across this bot's projects.` · `This looks like a secret. Remove it?` · `183 / 200` · `No memory yet. Project memory and lessons appear here after sessions; general memory is added by you.`

#### 2.4.4 Owner decisions requested for memory

- Confirm the three layers and the write policy: **project memory + lessons auto-written by the agent (visible/editable/revocable); General is user-only** (recommended to prevent cross-project bleed).
- Confirm limits (100 General / 200 project / 100 lessons, ≤ 300 chars each) or choose other numbers.
- Confirm `Pin to general` is user-only (the agent may suggest it in its reply text, but there is no automatic promotion).

## 3. Part B — Group chat (project rooms)

### 3.1 What a room is

- A **group chat / room** is a conversation inside one project: a timeline of messages from the **owner** and invited **bots**. Created from the sidebar `New group chat` (in the project's menu / header); listed under the project's `Group chats` section in the **Workspace** view sidebar (row: room name, running dot, last activity); opening a room shows it in the **center main area**, with the **right tool panel** available (Files / Diff / Preview / Transcript — e.g. a bot run's diff or transcript preview without leaving the room). Layout follows the four-region skeleton in `docs/visibility.md` §4: leftmost toolbar (Workspace / Board / Bots; rooms live under Workspace projects) + left sidebar + center room + right panel.
- **Members**: owner (always) + **one or more bots — no upper limit** (owner answer 2026-12-31: "no limit; a bot can be in rooms or not, and one bot can be in several different rooms"). Membership is **many-to-many**: a bot may be in zero rooms, one room, or many rooms at once; a bot not in any room still lives in Bots / Bot home. The project's own bot is included by default; `Invite bot…` opens a picker listing existing project bots (scrollable/searchable when long) — each picker row shows `bot name · <bound directory>`, and an invited bot still works in **its own bound directory**. `Remove from room` removes the member without touching its sessions.
- **Room settings — members are adjustable after creation (owner 2026-12-31: "rooms can adjust bot members later")**: room header `⋯ → Room settings` opens a compact panel: rename the room and edit **Members** — `Add bots…` (searchable picker of existing bots; already-active bots are checked) and `Remove` per bot. **Removing a bot only ends its membership in this room** — its sessions, messages and transcripts are kept, old messages keep the sender's name, its room session binding is dropped (§3.2.1), and it is no longer an `@` target here. **Adding a bot** (including re-adding a previously removed one) never deletes or resets its existing sessions: at the next `@` the owner can continue one of its existing sessions in the same project or start `New session` (§3.2.1). No upper limit on members (picker is searchable / filter-as-you-type).
- Room name: default `Group chat`, ≤ 40 characters, renameable. v0 allows deleting a room as a user action (confirm: `Delete this room? Messages and links in the room are removed. The bots' sessions stay in their projects.`); this is a per-room user action, not a product kill rule — rooms are a committed feature (§3.9).

### 3.2 Mentions and trigger rule

- **Only an explicit `@mention` of a bot triggers a bot.** Messages without a mention are owner notes — no bot replies, ever.
- **One bot per message**: typing `@` opens the room's bot picker; a message may mention at most one bot (composer hint if a second is attempted: `One bot per message. Mention one bot at a time.`).
- On sending `@bot <message>`:
  - the message posts to the room immediately;
  - if the room is idle → that bot starts a run **against the session target chosen in the composer** (§3.2.1): by default it **continues** the bot's most recently used session in this room (resumes that session's context; the new turn is labelled `From room: <room name>`), or starts a **new** session when the owner picked `New session` (or when this is the bot's first `@` in this room);
  - if a bot run is active in the room → the trigger enters the room's **queue tray** above the composer (`Waiting to send`, sent after the current run ends, FIFO), recording the session target chosen at send time. **One run at a time per room** (serialized).
- **Bot-to-bot replies are OFF by default and cannot be turned on in v0**: bot output never triggers another bot; an `@name` inside bot output is plain text; bots cannot queue messages for other bots;
- **Only the owner triggers bots.** A bot's turn end never starts another turn by itself. To get another bot's input, the owner @mentions it in a new message (hint in the mention picker: `Bot replies don't trigger other bots. Mention another bot yourself when you want its input.`).
- No auto-router, no "which bot should answer", no moderator bot, no autonomous multi-bot loops or debate.

#### 3.2.1 Session binding for `@bot` — continue an existing session or start new (owner 2026-12-31)

Owner: "`@bot` doesn't have to always create a new one — it can reuse an existing session." Product rules:

- **`@bot` does not force a new session.** Each room keeps a **per-bot session binding** = the session most recently used for that bot in this room.
- **Composer session target chip**: once a bot is mentioned, the composer's bottom tool row shows a small chip next to the mention — `Continue "<session title>" ▾` when the bot has a binding, or `New session ▾` when it has none (first `@` in this room, after the bound session was deleted, or after the bot was removed and re-added). The chip is remembered per bot per room and can be changed before sending.
- **Session picker** (click the chip): `New session` (top; on send a brand-new session is created — **"new" = one message triggers a new session**), then `In this room` (the bot's sessions already used in this room), then `Other sessions of <bot>` (the bot's existing sessions in the **same project**, searchable; sessions from another project are not selectable here — project boundary). Selecting an existing session sets the chip to `Continue "<title>"`; the picker highlights the current binding with a ✓.
- **Default behavior**: first `@` of a bot in a room → **`New session`**; every later `@` of that bot in the room → **`Continue` its binding** (most recently used session for that bot in this room), so follow-up work keeps context without retyping. Choosing another session or `New session` updates the binding after the message is sent.
- **Continuation semantics**: a continued run resumes the same external agent session (context carries over) and appends a new turn to the **same session page**, labelled `From room: <room name>`; `New session` creates a session in the bot's bound project, labelled `From room: <room name>`. Room-continued and direct `Message <bot>` sessions are the **same sessions** — they appear in Bot home → Sessions, the project tree, board and transcript export (#8) as one record; a session can mix direct and room turns.
- **Queued triggers** record the session target chosen at send time; changing the chip later does not change an already queued message.
- **Bot removed / re-added**: removing a bot from the room drops its binding (sessions untouched); after re-adding it starts unbound (`New session` default) and the picker still lists its existing project sessions to continue.
- **Copy**:
  - chip: `Continue "<session title>" ▾` · `New session ▾`
  - picker: `Start a new session` · `In this room` · `Other sessions of <bot>` · `Continue "<title>"`
  - hint (tooltip on chip): `@bot continues its latest session in this room. Pick another session or start a new one.`
  - deleted binding: `The previous session was deleted — this will start a new session.`
  - reply label in the timeline: `@<bot> · Continued "<title>"` or `@<bot> · New session`

### 3.3 Per-room limits and manual stop

| Limit | Value | On hit |
| --- | --- | --- |
| Running turns per room | 1 (serialized, FIFO) | New triggers queue |
| Queued triggers per room | 5 | Composer blocks with `Queue is full (5). Wait for the current run to finish or clear the queue.`; existing queued cards can be deleted |
| Bots per room | **no hard limit** (owner 2026-12-31) — picker lists existing bots; membership is many-to-many (a bot can be in zero / one / many rooms) | — (no cap message) |
| Room name | 40 characters | Input max length |
| Message | Existing composer limits | Existing behavior |

> Concurrency limits (1 running turn per room, 5 queued triggers) are **kept as written and pending owner calibration** (owner 2026-12-31 answered only the bot-count cap). Bot-count is not a concurrency limit and has no cap.

- **Manual stop**: while a bot is running, the running message / status bar shows `Stop` (same semantics as session Stop: terminate within ≤ 3 s, keep partial output and changes; the bot message gets badge `Stopped`). Queued triggers **pause** — tray header `Queue paused · N unsent` + `Resume all` / `Clear all` (same copy as the session queue tray); single card `Edit` / `Delete`.
- No automatic retries, no budget, no time limit from LOOM (unchanged from the shell model).

### 3.4 Room timeline and what a bot reply shows

- **Owner message**: plain-text bubble with `@bot` rendered as a mention chip; timestamp; no status.
- **Bot reply** (one per triggered run): bot avatar + bot name + agent · model + **session target label** (`Continued "<title>"` or `New session`, §3.2.1); state chip (`Running · 0:42` live → `Completed` / `Failed` / `Stopped` / `Incomplete`); **final output** (Markdown); `View process` collapsed (same as a session turn); changed-files summary `N files +x −y · View diff · Export patch`; actions `Open session` (header/message click → full session page of the continued / new session) and `Preview transcript`.
- **Recording**: every bot run in a room is a **normal session/turn** in that bot's bound project — it appears in the project session tree (labelled `From room: <room name>`), in Bot home, in the Running section and on the board (#8), and has its own event log, diff, patch export and transcript export/preview via #8. Nothing is special-cased for rooms.
- **Room queue tray**: above the composer; each card shows `For <bot>` + state (`Waiting to send` / `Sending…` / `Sent` / `Failed · Retry`) + `Edit` / `Delete`; paused state after Stop as in §3.3.
- Composer placeholder: `Message the room — @mention a bot to trigger it`. Sending a plain message is allowed (owner notes) and shows no bot activity.

### 3.5 Room archive

- Room history (messages, who triggered which bot, each bot run's session link, status) is stored locally like sessions; room list shows last activity.
- Each bot run keeps its own transcript (per #8). A room-level transcript export is out of scope in v0 (the individual bot sessions' transcripts cover audit).

### 3.6 Copy (English)

`Group chats` · `New group chat` · `Invite bot…` · `Remove from room` · `Rename room` · `Delete room` · `Message the room — @mention a bot to trigger it` · `Mention a bot` · `One bot per message. Mention one bot at a time.` · `Queue is full (5). Wait for the current run to finish or clear the queue.` · `Bot replies don't trigger other bots. Mention another bot yourself when you want its input.` · `Queue paused · N unsent` · `Resume all` · `Clear all` · `From room: <room name>` · `Open session` · `Preview transcript` · `Delete this room? Messages and links in the room are removed. The bots' sessions stay in their projects.`

### 3.7 Explicitly NOT doing (v0)

- Connectors: Slack / Feishu / GitHub / Linear / email; any external channel.
- Scheduled / timed tasks, proactive wake-ups, bot-initiated messages, reminders.
- Auto-routing, router / moderator / manager bots, "pick the best bot", autonomous bot-to-bot loops or debate, multiple bots replying to one message.
- Bot DMs / separate inbox outside rooms — see §3.8 recommendation (v0 proposal: 1:1 = normal `Message <bot>` session, no inbox yet; pending owner confirmation); cross-machine / remote / mobile rooms.
- Bot marketplace, templates, multiple personas per bot, avatar uploads, voice, file attachments (beyond existing capabilities), room-level transcript export.
- Orca-style full ecosystem: bot groups across projects, automations, connectors, guest links, phone presence.
- **Architecture decisions** (data model for bots/rooms, multi-participant event schema with sender / reply-to, concurrency & project locking, persona injection, mention parsing & queue scheduling) — deferred to independent architecture review (≥ 2 options, owner sign-off).

### 3.8 1:1 private messages / inbox — recommendation (pending owner confirmation)

**How Orca models it (reference)**: in Orca every bot is a persistent identity with its **own chat surface** (a main chat plus side threads, with unread / "needs you" / working indicators in the sidebar) and its **own inbox/items**; bots can also message each other asynchronously through Orca's bot mail (`send --to bot:<name> --type question|handoff`), which lands in the target bot's queue/items and wakes it. Orca bots therefore have two channels: a human chat per bot and an async bot-to-bot mail — the latter depends on always-on bots, scheduling/wake-ups and multi-bot routing.

**Recommendation for LOOM v0 (not yet confirmed): keep 1:1 only as a normal session.**
- `Message <bot>` opens the composer and starts a **normal session labelled `Bot`** in the bot's bound project — the same session/board/transcript pipeline as any other run. No separate inbox, no bot-to-bot mail, no unread counters for bot messages.
- **Why**:
  1. An inbox implies asynchronous delivery, wake-ups and unread state — directly against the #9 out-of-scope list (no scheduling, no proactive wake-ups, no auto-routing). Orca's bot mail needs always-on bots and a routing layer LOOM does not have.
  2. Every bot action must stay a normal recorded session (diff / patch / transcript per #8); an inbox would introduce a second message type that does not map to a session.
  3. One surface per bot is discoverable and matches the owner pain ("can't find the bot"): `Bots` → Bot home → `Message <bot>` → session.
  4. Rooms already cover the multi-party case with `@bot`; a DM inbox adds little for a single local owner.
- **When to revisit (v0.1+)**: if LOOM adds asynchronous pings (a human asks a bot to report back later), bot-to-bot handoff, or multi-user rooms — then add a lightweight **Inbox** defined as a filtered view of bot-addressed items already existing (missed @mentions, room triggers while the window was closed, future handoff requests), with an explicit wake-up policy and caps; not a new message store.
- **Tradeoff**: with no inbox, bots never initiate and everything is human-pulled; if the owner wants bots to report asynchronously later, the inbox (and wake-up policy) becomes a prerequisite.

**Open for owner**: confirm v0 keeps "1:1 = normal session, no inbox" (recommended), or ask for an inbox now with its wake-up policy.
- **Relation to bot memory (§2.4)**: independent. `Message <bot>` sessions read/write project memory and lessons exactly like room runs; an inbox (if ever added) would be a message view, not a memory layer.

### 3.9 Success metrics (2-week trial; targets to calibrate)

| Area | Metric | Target |
| --- | --- | --- |
| Bot identity | Trial users who open Bot home at least once | ≥ 50% |
| Bot identity | Bot-started sessions per active user per week | ≥ 1 |
| Bot identity | Week-2 users who still use a bot home / bot session | ≥ 30% |
| Bot identity | Bot sessions accepted (same definition as session acceptance) | ≥ 50% |
| Group chat | Trial users who create a room | ≥ 40% |
| Group chat | Rooms with ≥ 2 bots invited | ≥ 25% |
| Group chat | Triggered bot runs that complete (`Completed`) | ≥ 70% |
| Group chat | Bot runs from rooms that end accepted | ≥ 50% |
| Bot memory | Bot sessions where memory was applied (`Memory used ≥ 1`) | ≥ 50% of bot sessions in week 2 |
| Bot memory | Users who open Bot home → Memory at least once | ≥ 30% |
| Bot memory | Auto-written entries edited / archived / deleted by the user | report (tune extraction; no target) |
| Guard rail | Autonomous bot-to-bot triggers (no owner @mention) | **0** (hard) |
| Guard rail | Queue-full blocks per room | < 10% of triggers (calibrate queue cap / flow) |
| Session reuse (adoption) | Room bot turns that Continue an existing session vs start New | report — calibrate the default binding and chip UX (no target) |
| Session reuse | Sessions used from rooms that are continued again later (room or Bot home) | report — signal that reuse keeps context useful |

**Calibration only — no room kill rule (owner 2026-12-31: "rooms won't be cut; members can be adjusted later")**: rooms are a committed feature. These metrics calibrate the experience (default session binding, queue cap, roster UX, copy, which bot features get attention); they are **not** used to decide whether rooms stay. Only safety guard rails (0 autonomous bot-to-bot triggers) remain hard. Do not add connectors / scheduling to compensate for a weak metric.

### 3.10 Product acceptance checks (after build; QA)

- [ ] One bot per project exists with name, one-line persona, bound directory, default agent, default model; editable except bound directory; validation copy matches.
- [ ] `Bots` opens from the leftmost toolbar icon; sidebar switches to the Bots list (one row per project, always visible regardless of collapsed projects); running dot appears while any bot run is active; clicking a row opens Bot home (center main area) with Header / Active now / Sessions.
- [ ] `Message <bot>` starts a session with the bot's default agent + model preselected, labelled `Bot`, visible in Bot home and the project tree.
- [ ] Rooms: created per project, listed under `Group chats` in the Workspace sidebar (room name, running dot, last activity), open in the center main area with the right tool panel available (Files / Diff / Preview / Transcript), **one or more bots with no upper cap** (picker lists existing bots · bound directory; a bot can be in zero, one or several rooms; `Remove from room` keeps its sessions), rename/delete with confirm copy.
- [ ] Plain room messages trigger no bot; `@one bot` triggers that bot; a second mention in one message is blocked with the hint; bot output containing `@name` triggers nobody.
- [ ] Room runs are serialized; while a run is active new triggers queue (tray, `For <bot>`, FIFO); queue cap 5 blocks with copy; Stop stops the run (≤ 3 s, partial output kept), pauses queue (`Queue paused · N unsent`, `Resume all` / `Clear all`).
- [ ] Each room bot run appears as a normal session in the bot's project (labelled `From room: <room name>`), on the board (#8), in Running (#8) and has diff / patch / transcript preview + export.
- [ ] Bot home and room state update live; no auto bot-to-bot triggers in any scenario (hard check).
- [ ] **`@bot` session binding (§3.2.1)**: first `@` of a bot in a room defaults to `New session`; later `@` defaults to `Continue "<title>"` (its most recently used session in this room) and resumes the same external agent session / same session page with a turn labelled `From room: <room name>`; the composer chip opens a picker with `New session` / `In this room` / `Other sessions of <bot>` (same project only, searchable, current binding ✓); `New session` creates a new session and becomes the binding; a deleted binding shows the fallback notice and starts new; queued triggers keep the target chosen at send time; a continued session is the same record in Bot home / project tree / board / transcript.
- [ ] **Adjustable members (§3.1)**: `Room settings` opens from the room; bots can be added (searchable, already-active checked) and removed after creation; removing a bot only ends membership — its sessions, messages and transcripts remain, old messages keep sender name, its binding is dropped and it is no longer an `@` target; re-adding shows `New session` default and can still continue one of its existing project sessions; no member cap.
- [ ] **Memory surfaces**: Bot home → Memory shows `This project` / `Lessons` / `General`; each entry has text, scope, author (Agent/You), source session link + date, status; Edit / Archive / Delete work; counters show `n / limit`; empty state matches copy.
- [ ] **Layer isolation**: project A memory/lessons never appear in project B sessions; General applies to every session of the bot; `Pin to general` only via user action (confirm copy) and can be removed from General.
- [ ] **Agent write policy**: after a bot turn, auto entries appear only in that project's Project memory / Lessons with a source session link and `Auto` badge, never in General; user-authored entries are never modified/deleted by the agent; turn result shows `Memory updated: N entries · View`.
- [ ] **Revocation & reset**: Archive/Delete stops injection; `Clear this project's memory` / `Reset bot memory` require confirm; Details shows `Memory used: N items`; transcript header lists applied memory items; secret-looking entry shows the warning; nothing is uploaded by LOOM.

## 4. Handoff from Phase 1 (issue #8) and owner decisions

### 4.1 What Phase 1 (#8) contributes

- **Leftmost toolbar slot** `Bots` (reserved in `docs/visibility.md` §4) switches the left sidebar to the Bots list and the center to Bot home / bot sessions.
- **Running section** (#8) automatically shows active bot runs and room runs (same Active predicate); **Board** (#8) shows bot sessions and room runs as normal sessions (label `Bot` / `From room: <room name>`); **state badges** (`Running` / `Completed` / `Failed` / `Stopped` / `Incomplete`) are reused unchanged.
- **Transcript preview / export** (#8) is the per-bot-run audit artifact; its **Transcript tab** in the right tool panel (#8 §8) is available inside Bot home sessions and rooms.
- **Right tool panel** Files / Diff / Preview (#8 §8) stays available inside the room view and Bot home sessions; **Subagent read-only view** (#11) stays unchanged inside bot sessions.
- Phase 1 only needs to leave a way to tag a session's origin (`bot` / `from room`) and the existing cross-project active-run registry; no room/bot data model is committed here (architecture review decides).

### 4.2a Owner answers so far (2026-12-31)

- **Bot count per room**: "no limit — a bot can be in rooms or not, and one bot can be in several different rooms." → §3.1 / §3.3 updated: no hard cap; many-to-many membership; picker lists existing bots; `Remove from room`.
- **Concurrency caps** (1 running turn per room, 5 queued triggers): kept as written, pending calibration.
- **1:1 DM / inbox**: owner unsure whether a separate private inbox is needed later and asked for an Orca-informed recommendation → §3.8 (recommendation: v0 no inbox, pending confirmation).
- **`@bot` session reuse + adjustable members + no room kill rule (2026-12-31)**: `@bot` may continue an existing session (default: continue the bot's latest session in the room; first `@`/new starts a new session; composer chip with picker — §3.2.1); room members (bots) can be added/removed later in Room settings without deleting sessions (§3.1); **rooms are a committed feature — no kill rule**; metrics only calibrate experience (§3.9).
- **Bot memory (new, 2026-12-31)**: owner asked for per-project self-improving memory and Orca research → research + three-layer proposal in §2.4 (project memory + lessons auto-written/visible/revocable; General user-only; no automatic cross-project bleed); pending owner confirmation of layers, write policy, limits, and user-only promotion.
- Other §4.2 items remain pending owner confirmation; conservative defaults stay in the spec.

### 4.2 Owner decisions requested (before build)

1. **Room membership scope**: rooms live inside one project and may invite bots from other projects (up to 4) — confirm; alternative is same-project bot only.
2. **Bot persona**: one line ≤ 140 chars passed as a standing instruction to the bot's sessions (mechanism for architecture) — confirm 140-char limit and that persona is not an editable system prompt.
3. **Trigger policy**: only the owner can trigger bots, one bot per message, **no bot-to-bot auto replies in v0** (no opt-in switch yet) — confirm.
4. **Limits**: 1 running turn per room, 5 queued triggers — **still pending owner calibration** (deliberately conservative for the first trial). **Bot count per room: resolved by owner 2026-12-31 — no upper limit; membership is many-to-many (a bot may be in zero, one, or several rooms).**
5. **`Message <bot>` / inbox**: recommendation = 1:1 is a normal session labelled `Bot`, no separate inbox in v0 (see §3.8 rationale and tradeoff) — **pending owner confirmation**.
6. **Deleting a room** removes the room's messages and links but keeps the bots' sessions in their projects — confirm.
7. **Success targets** (§3.9) are starting points to calibrate after the 2-week trial — confirm or adjust.
8. **Bot memory (§2.4)**: three layers (`Project memory` / `Lessons` / `General`), auto-write scope (project layers by agent; General user-only), caps (100 / 200 / 100 entries, ≤ 300 chars), `Pin to general` user-only — confirm.

### 4.3 Product risks (recorded)

- **Another chat surface**: the room could drift into a general chat product; guardrail = no connectors / scheduling / auto-routing, and every bot turn must produce a recorded session with diff/patch/transcript.
- **Role-play bots**: without a real task and artifact, a room becomes two bots talking; guardrail = human-triggered only, every bot message links to a session, and the success metric is accepted bot runs, not message count.
- **Discoverability debt**: if `Bots` is buried or Bot home looks like a second session list, the "can't find the bot" pain returns; guardrail = fixed toolbar slot + Running section + one Bot home per project bot.
