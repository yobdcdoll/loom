# LOOM UI Polish Specification (v0, 2026-12-30)

> **Second round is out: `docs/ui-craft.md` (dark near-monochrome, aligned with T3 / Orca look and feel).** This document is the first-round "not bare-bones" P0 specification. For visual direction, color scheme (abandon indigo → dark near-monochrome + low-saturation amber), fonts (self-hosted Geist), sizes (sidebar 272 / content column 760 / body 15/24 / title 18/26 / buttons 28·32), and status uniqueness, `docs/ui-craft.md` is authoritative; where this document conflicts with it, ui-craft takes precedence; P0 copy and debug-leftover removal requirements remain in effect.

Status: Living document (maintained by product) · No flow or function changes, only "does it look finished"  
Related: `docs/experience.md` (interactions and copy, acceptance items) · `docs/prd.md` (scope) · References: Orca / T3 Code UI, screenshots, and user docs (source not read line by line)  
Current-state comparison: `loom-spike-d1d3/experiments/shell/e2e-s7/evidence/screens/` (01–17) and `e2e-sessions/evidence/screens/` (01–22)

---

## 0. Concrete Sources of the Current "Roughness" (Compared with Screenshots)

| # | What it looks like | Seen in | Source of roughness |
| --- | --- | --- | --- |
| 1 | A large bordered box at the bottom left: "Unassigned / Old prototype" | 01, 12, 13 | **Development debug leftovers** left directly in the product UI; looks half-finished at first glance |
| 2 | Two small lines at the top of the sidebar: "One project, multiple sessions; a session can keep going. The shell only displays and archives." | All | Explanatory copy permanently in the chrome, like pasting a README into the UI |
| 3 | Project page "Project overview" is a key-value table: project directory = a long raw path; default permission profile = "Edit and run commands (default, no approval prompts)… no limits on command reach (non-OS sandbox; Bash can reach outside the project directory)."; agent = "Claude Code 2.1.357 · Available" | 01, 12 | Debug-style information dump + internal terminology, with no visual hierarchy |
| 4 | Session page top is a white card: title is a **bordered input box**, next to an "Edit title" button; the next line "Directory: … · agent: … · permission profile: …" is squeezed onto two lines | 03, 05, 10 | Form controls used as headings; metadata looks like logs |
| 5 | Full screen of 12–13px text at the same weight; weak distinction between title/body/help/meta; mixed number units (22.0 seconds / 11 steps / 1 file changed) | 03, 05 | No type scale or weight hierarchy; the whole UI uses one gray |
| 6 | Gray-blue background, pure white cards + 1px gray borders, main color only a little blue on buttons; low text contrast (gray text on gray background) | All | Surface hierarchy only two levels ("white card / gray background"), no shadows, no color scale |
| 7 | "Stop" is a big solid red button competing with the blue "Send" for primary-button status; "+ Add project", "Edit title", "← Back to project", "View process", "View details" are all plain text / character arrows | 02, 03, 05, 06 | No button or icon system; text used as icons |
| 8 | After expanding "View process": "Approval requested: approval: Bash — python -m unittest … 2>&1; git status --short" raw line + "View details"; at the end, a line "Final reply (shown above)" | 06, 07 | Raw internal events exposed; placeholder line makes no sense |
| 9 | Composer is a large bordered box: repeats "Continue this session..." inside as a heading, then repeats it again as the textarea placeholder; below the box is a whole developer sentence "After sending, the conversation continues in the same session (using the permission profile from the first turn)…" | 03, 05, 07, 10 | Explanatory copy mixed into controls, taking 1/4 of the screen height |
| 10 | Queue tray is a large gray box; cards read "#1 11:54:14 Paused" + three plain text buttons; header touches the composer | 10 | No card hierarchy, status pills, or primary/secondary button distinction |
| 11 | File changes card: "File changes (1)" "Diff comes from git (unified diff); collapses by file, expandable to view, and a patch can be exported." explanation + "Modified slugify.py +11 −1" + "Expand diff (+11 −1)" + raw diff text | 07 | Explanatory sentence reads like a developer comment; add/delete lines are not colored; diff has no line numbers / backgrounds |
| 12 | Empty state ("No sessions yet") is only one line of gray text; the new session page lays out three large "Permission profile" tabs flat | 01, 02 | Empty state is thin; the new session page looks like a configuration form, not a one-sentence start |
| 13 | Status pills "Running / Completed" are only light-color blocks; status dots, turn count, and time have no alignment rules | 01, 03, 12 | Status system has no tokens |

**Conclusion**: the problem is not "not flashy enough" — it is **no design system**: type scale, color scale, spacing, radii, buttons, icons, and empty/loading/error states are all assembled from default browser styles; plus 5 places of development/debug leftovers (#1 #2 #3 #8 #11 explanatory sentences) that most hurt the "finished product" feel.

### 0.1 QA Independent Visual Audit Check (8 Points → Coverage in This Spec)

| QA point | Verdict | Where it lands | Handling of differences |
| --- | --- | --- | --- |
| 1 Project overview looks like a settings page | Already covered | P0-1 (key-value table → project name + one-line path + chip + New session) + P0-12 (permission profile tucked into "Advanced" collapsible) | Add: explicitly keep **technical metadata (run_id, exit code, raw commands, long permission text) out of the default UI**, only in "View process / Details" |
| 2 Globally missing tokens / icons / type scale | Already covered | P0-2, P0-3, P0-4 | Consistent |
| 3 Sidebar truncation, bare + sign | Partial | P0-11 | Add: **no more bare "+"**; use a "New session" button (icon + text, or icon button with tooltip "New session"); session row fixed to two lines: line 1 status dot + title (truncated), line 2 time · turn count; project row hover "New session" |
| 4 Technical exposure (long permission text, run_id, approval raw command) | Partial (run_id / exit code not specified) | P0-1, P0-7 | Add: **default UI does not show run_id / internal IDs / exit codes / raw approval commands**; status uses plain language "Completed / Failed / Stopped" + semantic badge instead of exit code; exit code and raw commands collapse into "View process"; permission profile uses plain-language levels ("Can edit files and run commands", "Read-only view", "Full access (caution)") |
| 5 Session header two-line title + summary line, metadata collapsed | Partial (originally one-line meta) | P0-5 | Change: title max **two lines** (16/24 600, line-clamp 2), **summary line** below = status badge + agent + turn count + relative time; directory / permissions / run metadata tucked into "⋯ → Details" |
| 6 Running stop red block too heavy, raw monospace output too large | Partial | P0-4, P0-7 | Add: **prominent running status bar** (status badge "Running · Turn N" + Worked for 0:42 + Danger-secondary button "Stop"); **monospace command/tool output is not laid out large by default**; collapsed inside the work run in "View process" (mono 12.5, copyable, visible only when expanded) |
| 7 Input bar covers content | No acceptance written | P0-8 | Add: content column bottom padding ≥ 160px (scroll-padding-bottom same value), so the last message / result row can scroll fully above the composer; `--bg-app` gradient + 1px separator between composer and content; clear distinction between messages and result rows |
| 8 Status colors weak | Partial | P0-3, P0-12 | Add: **make status badges visible** — semantic pills (running = `--primary-soft` background + spinner; completed = `--success-bg/success`; failed = `--danger-bg/danger`; stopped = neutral gray background + gray dot), 12/18 500, same color family as result-row status dots and sidebar status dots |

**QA points 1 / 4 / 5 / 6 / 7 / 8, judged "most damaging to trust", all land in P0; half-day priority order**: ① first-screen empty state + collapsed configuration (P0-1, P0-12) → ② tokens (P0-2/3) → ③ sidebar tree (P0-11) → ④ plain-language levels + collapse raw commands (P0-1, P0-7) → ⑤ running status bar + output collapse + bottom whitespace (P0-7, P0-8).

---

## 1. Design Direction (Three Points)

1. **Quiet finished-product feel**: neutral warm-gray canvas + pure white surfaces + very light separators; the main color is reserved for the single primary button per screen and focus rings; status colors appear only on status dots, result rows, and diff lines.
2. **Clear hierarchy**: only 3 text levels per screen (title / body / meta); blocks are separated by 16–24px whitespace, not stacked borders; containers keep only necessary 1px borders + very light shadows.
3. **System and inline resources only**: system font stack (no webfonts), 16px inline SVG line icons (stroke 1.5, no icon libraries/fonts), CSS variable tokens.

---

## 2. Design Tokens (Can Be Copied Directly into CSS)

### 2.1 Fonts and Type Scale

```css
--font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI",
  "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", sans-serif;
--font-mono: "Cascadia Code", "JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace;
```

| Usage | Size / line height | Weight | Notes |
| --- | --- | --- | --- |
| Page title (empty-state title, project page title) | 20 / 28 | 600 | No longer use 24–28 squeezed in the sidebar |
| Top-bar session title / section title | 16 / 24 | 600 | Single-line truncation |
| Body (messages, final output, help text) | 14 / 22 | 400 | **Global baseline 14px** (current 12–13 is too small) |
| Body emphasis (inline title, button, label) | 14 / 22 | 500 | |
| Small text (sidebar secondary, helper text) | 13 / 20 | 400 | |
| Meta (time, turn count, result row, status label) | 12 / 18 | 400 (500 for numeric values) | Numerals use `font-variant-numeric: tabular-nums` |
| Code / mono | 12.5 / 20 | 400 | Inline code `font-size: .92em`; same for diff / command output |
| Group subheading (sidebar "Projects", etc.) | 11 / 16 | 600 | `letter-spacing: .04em`; color `--text-muted` |

Rules: max 3 font-size levels per screen; don't use all-caps English for buttons; `font-weight` only 400 / 500 / 600.

### 2.2 Color Tokens (Light-First)

```css
:root {
  /* Surfaces */
  --bg-app: #F6F6F7;          /* Canvas */
  --bg-surface: #FFFFFF;      /* Cards, input area, menus */
  --bg-surface-2: #FAFAFB;    /* Sidebar, code blocks, process panel, inline blocks */
  --bg-hover: #F1F2F4;
  --bg-active: #ECEEF2;
  --bg-selected: #EEF2FF;     /* Selected row / selected session */
  /* Borders and separators */
  --border: #E5E7EB;
  --border-strong: #D5D8DE;
  --border-subtle: #EEF0F3;
  /* Text */
  --text: #17191C;
  --text-2: #4B5563;
  --text-muted: #6B7280;      /* ≈ 4.8:1 contrast on white, usable for 12px meta */
  --text-placeholder: #8A919C;
  --text-disabled: #A8AEB8;
  /* Primary (indigo) */
  --primary: #4F46E5;
  --primary-hover: #4338CA;
  --primary-active: #3730A3;
  --primary-soft: #EEF2FF;
  --primary-border: #C7D2FE;
  --on-primary: #FFFFFF;
  /* Status (text / background / border) */
  --success: #166534;  --success-bg: #ECFDF3;  --success-border: #A7F3D0;
  --warning: #B45309;  --warning-bg: #FFF7ED;  --warning-border: #FED7AA;
  --danger:  #DC2626;  --danger-bg:  #FEF2F2;  --danger-border:  #FECACA;
  /* Diff */
  --diff-add-bg: #ECFDF3; --diff-add-text: #166534;
  --diff-del-bg: #FEF2F2; --diff-del-text: #B91C1C;
  --diff-hunk-bg: #F3F4F6;
  /* Focus */
  --focus-ring: 0 0 0 3px rgba(79, 70, 229, .22);
}
```

Rules: any 12–14px text on white ≥ 4.5:1 contrast; `--text-muted` only on `--bg-app` / `--bg-surface` / `--bg-surface-2`; status colors always used as a set — "light background + darker text of the same hue + light border of the same hue" — never mixed.

**Dark mode (optional, P1)**: `--bg-app #0F1115`, `--bg-surface #161A20`, `--bg-surface-2 #1C2129`, `--bg-hover #222833`, `--bg-selected #232A4A`, `--border #2A303A`, `--border-strong #3A4250`, `--text #E8EAEE`, `--text-2 #B3BAC6`, `--text-muted #8A93A2`, `--primary #818CF8`, `--primary-hover #A5B4FC`, `--primary-soft #1E1B4B`, `--success-bg #0F2A1C`, `--success #86EFAC`, `--warning-bg #2E200C`, `--warning #FCD34D`, `--danger-bg #2E1515`, `--danger #FCA5A5`.

### 2.3 Spacing, Radii, Shadows, Motion

```css
--space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px;
--space-5: 20px; --space-6: 24px; --space-8: 32px; --space-10: 40px;
--radius-xs: 4px;  /* Inline code, diff line markers, small badges */
--radius-sm: 6px;  /* Buttons, inputs, menu items, result row hover */
--radius-md: 8px;  /* Cards, diff cards, queue cards, process panel */
--radius-lg: 12px; /* Composer card, empty-state icon circle, overlays */
--radius-full: 999px; /* Status pills, status dots */
--shadow-xs: 0 1px 2px rgba(16,24,40,.04);
--shadow-sm: 0 1px 3px rgba(16,24,40,.06), 0 1px 2px rgba(16,24,40,.04);
--shadow-md: 0 8px 24px rgba(16,24,40,.08);
--shadow-composer: 0 -1px 0 var(--border), 0 -8px 24px rgba(16,24,40,.05);
--dur-fast: 120ms; --dur-base: 180ms; --ease: cubic-bezier(.2,.8,.2,1);
```

Whitespace rules: content column 24px left/right (< 960px use 16px); 16px inside cards (20px for large cards); 8–12px between related blocks, 20–24px between unrelated blocks; **no more drawing every layer with borders** — cards are used only when a block of information exists independently above the background.

---

## 3. Component Specifications

### 3.1 Buttons (4 Types × 3 Sizes; 16px Line Icons + 6px Gap)

| Type | Appearance | Usage |
| --- | --- | --- |
| Primary | `--primary` background, white text, `--radius-sm`, `--shadow-xs`; hover `--primary-hover`, active `--primary-active` | The **single** primary action per screen: Start / Send / Add project / New session / Export patch (results page) |
| Secondary | White background, 1px `--border`, `--text` text, `--shadow-xs`; hover `--bg-hover` | Secondary actions: Add project (when a list exists), Export patch, New session (inside session page), Edit title |
| Ghost | Transparent background, `--text-2`; hover `--bg-hover` | Icon buttons and light actions: Back, +, ⋯, Copy, Edit (pencil), View process right-side chevron |
| Danger | Secondary-button shape + `--danger` text / border (hover `--danger-bg`); solid Danger only for the confirm button in delete confirmation dialogs | **Stop uses Danger-secondary**, no more big solid red competing with the primary button |

Sizes: sm height 28 / padding 0 10 / text 13·500; md height 32 / 0 12 / 13·500; lg height 36 / 0 16 / 14·500 (only new session "Start" and empty-state CTA).  
States: hover changes color in 120ms; active darkens background; focus-visible adds `--focus-ring`; disabled at 45% opacity and receives no events; pending replaces the icon with a 16px spinner only after 200ms.  
**Icon buttons**: 28×28 hit area, background only on hover, with `aria-label` and tooltip; no more text "+" "←" "→" or "Edit title" text links.

### 3.2 Inputs / Textareas

- Single line: height 32, padding 0 10, `--radius-sm`, 1px `--border`, 14/22; placeholder `--text-placeholder`; focus: border `--primary` + `--focus-ring`.
- Multi-line: padding 8 12, `--radius-md`, auto-grow 72→240; line height 22.
- Labels: 12/18 500 `--text-2`, 6 bottom spacing; helper text 12/18 `--text-muted`, 6 top spacing; error text `--danger` 12/18 replaces helper text.
- Do not use bordered input boxes as page headings (see 3.4).

### 3.3 Sidebar "Projects → Sessions" Tree

- Width 248 (collapsible; when collapsed, a ghost menu button appears in the top bar); background `--bg-surface-2`, 1px `--border` on the right; padding 12px 8px.
- Brand row: `LOOM` 15/22 600 (no subtitle); "+ Add project" as Secondary sm on the right.
- Group heading: 11/16 600 `--text-muted`, 12 top and 4 bottom spacing, optional count.
- Project row (height 32): 16px chevron (rotates 90° on expand) + 16px folder icon + project name 13.5/20 500 truncated; hover `--bg-hover` radius 6, right side shows **"New session"** button (icon + text sm, or icon button with tooltip "New session"; **no bare "+"**) and "⋯"; selected `--bg-selected` + primary-colored text (project name only); when collapsed, the right side shows a status dot + session count.
- Session row (height 44, **fixed two lines**, 28px left indent): line 1 = 8px status dot (running spinner / failed red / stopped gray / completed green) + title 13/20 500 truncated (unviewed completed sessions 600); line 2 = 11.5/16 `--text-muted`: `11:52 · 3 turns`; hover `--bg-hover`; current session `--bg-selected` + 2px primary vertical bar on the left; right-click menu (`--bg-surface`, `--radius-md`, `--shadow-md`, row height 32, 14/22, danger items in red).
- List scrollbar 6px, `--border-strong`; virtualize > 50 items; empty state: icon (folder 20px) + one line 13/20 `--text-muted`.

### 3.4 Session Page Layout

```
┌ Top bar 52px (bg-app transparent, sticky) ───────────────────────────┐
│ [←] Project name / Session title 16/600 ✎      (secondary) Export patch  [⋯] │
├ Content column 820px centered, 8 top 120 bottom (room for composer) ─┤
│ meta line 12/18 muted: Claude Code · 3 turns · 12-30 11:52 · Completed │
│ User message (right/left soft bubble)                                  │
│ Agent final output (flat document flow, no bubble)                     │
│ Result row (32px, whole row hover): ● Completed · Worked for 22s · 1 file changed · 3 commands   ⌄ View process (11 steps) │
│ └ View process panel (collapsed): work run group row + tool row + command output + changes diff card │
│ Bottom fixed: queue tray (if any) + composer card (same width 820 centered) │
└──────────────────────────────────────────────────────────────────────┘
```

- **Top bar** (height 52, may grow to 64 when the title wraps to two lines): remove card styling, bordered title input, and "Edit title" button; left: ghost back icon-button + project name 12/18 muted (breadcrumb); main: **session title max two lines** (16/24 600, line-clamp 2; hover shows a small pencil icon-button, click turns it into an inline input, Enter saves / Esc cancels, border `--primary`); **summary line below the title** (13/20): status badge (semantic pill, 12/18 500: `Running` = primary-soft + spinner, `Completed` = success-bg/success, `Failed` = danger-bg/danger, `Stopped` = neutral gray) + `Claude Code · 3 turns · 12-30 11:52`. Right: "Export patch" Secondary sm (download icon) + "⋯" ghost (contains "Details": directory, permission profile, run info, copy path).
- **Metadata**: directory, permission profile, run_id, exit code, etc. **do not enter the default session header**; tucked into "⋯ → Details"; permission profiles use **plain-language levels** ("Can edit files and run commands" / "Read-only view" / "Full access (caution)"), and no longer show "default, no approval prompts" or "non-OS sandbox".
- **Running status bar** (prominent, stuck to the top of the content column or below the top bar, height 36): `● Running · Turn 2 · Worked for 0:42` (primary-soft background, primary-colored text, spinner on the left) + right-side Danger-secondary button `■ Stop` (28px, `--danger` text/border, hover `--danger-bg`, **no big solid red**); when there are queued messages, append `· 2 queued` to the summary. Do not lay out monospace command output by default — output is collapsed inside the work run in "View process" (mono 12.5, copyable, visible only when expanded).
- **User message**: `--bg-surface-2` (or `#F1F2F4`) radius 10, padding 10 14, max-width 78%; caption above 12/18 `--text-muted` "You · 11:52"; plain text preserving line breaks; hovering shows a ghost copy button at top right.
- **Agent final output**: **flat document flow**, no bubble; above it a 20px circular agent identity (primary-soft background + initial letter) and 12/18 `--text-muted` "Claude Code · 11:52"; body 14/22; Markdown: h2 16/24 600 (16 top, 8 bottom), h3 14/22 600, list indent 20, inline code, code blocks (see 3.7), tables 13/20, blockquote left 2px `--border-strong` + `--text-2`.
- **Result row**: height 32, `--radius-sm`, hover `--bg-hover`; left status dot 8px + 12.5/18 (tabular numerals 500) `Completed · Worked for 22s · 1 file changed · 3 commands`; right ghost button `View process (11 steps · 3 commands)` + 16px chevron (rotates 180° when expanded). Failed/stopped use red/gray status dots; failed row text uses a `--danger` prefix. **Status uses plain-language Completed / Failed / Stopped + semantic colors; default UI does not show exit codes / run_id / raw approval commands** (these are only in View process / Details). The whole row is clickable.
- **View process panel**: `--bg-surface-2`, 1px `--border`, `--radius-md`, padding 8–12; work run group row 13/20 500 + chevron + count (failure count `--danger`); tool row 12.5 mono, hover shows background; command output block inline in `--bg-surface` with border, max height 240 internal scroll, "Copy output" available; collapsed summary sentence such as `read 2 files · changed 1 file · ran 1 command`; exit code / raw commands appear only here; empty data is not rendered.
- **Empty state** (no projects / project has no sessions): content column centered, max-width 420; 40px `--primary-soft` circle + 20px primary line icon; title 16/24 600; one line 13/20 `--text-2`; Primary button; three example chips below (Secondary sm, hover lifts 1px without shifting layout, color change only). No projects: "No projects yet" + "Add a local code directory and I'll remember it." + "Add project". Project has no sessions: "This project has no sessions yet" + "Describe one task and let the agent get to work." + "New session" + example chips.
- **Loading**: skeleton blocks `#EDEEF1`, `--radius-sm`, 1.4s pulse (static under `prefers-reduced-motion`); sidebar 5 rows, content area 3 blocks.
- **Errors**: inline banner: `--danger-bg` background, 3px left `--danger`, `--radius-sm`, padding 10 12; 16px alert icon + 13/20 600 title + 12/18 `--text-2` description + right secondary button (Retry). No full-page red text.

### 3.5 Composer and Queue Tray

- **Queue tray** (above the composer, same width 820 centered, gap 8): header row height 28: 12/18 600 `Paused · 5 not sent` (or `2 waiting to send`) + right Secondary sm `Resume sending` / Ghost sm `Clear`; card `--bg-surface`, 1px `--border`, `--radius-md`, `--shadow-xs`, padding 10 12, 6 between cards; card first line: message text 13/20 (max 3 lines truncated) + right status pill (12/18: Waiting to send = neutral, Paused / Not sent = warning light background, Sending = primary soft, Send failed = danger light background) and time 12/18 muted; action row ghost sm: `Send now` `Edit` `Delete` (icons only fully shown on hover, always shown on touch). By default show at most 2 cards; the rest collapse under `Expand all N`.
- **Composer card**: `--bg-surface`, 1px `--border`, `--radius-lg` (12), `--shadow-sm`, 24px `--bg-app` fade at the bottom; padding 12 12 8. Textarea borderless, 14/22, auto-grow 44→200, placeholder `--text-placeholder` (idle: "Say something else…"; running: "This turn is still running — you can keep typing (queued by default; switch to direct send if needed)"). Bottom tool row height 32: left = small agent chip (12/18, click to view current agent) + Queue/Direct toggle (segmented 28px high, selected uses primary soft background); right = Primary "Send" md (36? Unify to md 32) + shortcut hint tooltip. **Remove**: repeated long explanatory sentence outside the box, repeated heading "Continue this session..." inside the box, and developer-facing copy such as "After sending, the conversation continues in the same session (using the permission profile from the first turn)…" (move necessary hints into placeholder and tooltip).
- **Stop**: while running, shown on the left of the bottom tool row (or the right side of the status row) as a Danger-secondary button 28px: `■ Stop`, no more big solid red; the bottom primary button is always "Send".

### 3.6 Diff Cards and Code Blocks

- **Changes in this turn card** (collapsed by default): `--bg-surface`, 1px `--border`, `--radius-md`; header row height 36: chevron + `Changes in this turn` 14/500 + `3 files` 12 muted + `+42 −17` (+ `--success` / − `--danger`, 12.5 tabular).
- **File row**: height 32; left: 11/16 500 badge (Modified = warning light background text, Added = success light background text, Deleted = danger light background text) + filename mono 12.5 + colored `+N −M`; right: ghost copy-path icon; hover `--bg-hover`; click opens that file's diff.
- **Diff rendering**: unified diff, mono 12.5/20; `@@` hunk row `--diff-hunk-bg` + `--text-muted`; added lines `--diff-add-bg`/`--diff-add-text`; deleted lines `--diff-del-bg`/`--diff-del-text`; line-number column 36px right-aligned muted; max height 360 internal scroll; no expander when there is no content.
- **Code blocks** (inside Markdown): 1px `--border`, `--radius-md`, overflow hidden; header row height 28, `--bg-surface-2`, left language label 11/16 muted, right ghost sm "Copy" "Wrap lines"; code area mono 12.5/20, padding 10 12, horizontal scroll.

### 3.7 Icon Set (16px Inline SVG, stroke `currentColor` 1.5, `fill:none`, `stroke-linecap/linejoin: round`)

Required: `plus`, `chevron-down / right / left`, `folder`, `message-square` (session), `send` (↑), `stop` (■), `copy`, `check`, `x`, `alert-triangle`, `info`, `download`, `pencil`, `trash`, `more-horizontal`, `rotate-ccw`, `clock`, `file-text`, `git-compare`, `wrap-text`, `arrow-down` (jump to latest), `loader` (CSS rotation). Implement as an inline SVG symbol table + `<svg class="icon"><use href="#i-copy"/></svg>`, CSS `.icon{width:16px;height:16px;stroke-width:1.5}`; no icon libraries, icon fonts, or external links.

### 3.8 Interaction States and Accessibility

- hover: background becomes `--bg-hover` (or border `--border-strong`), 120ms; active: one step darker (`--bg-active` / `--primary-active`), no translation or scaling; focus-visible: `--focus-ring`; disabled: 45% opacity, `cursor:not-allowed`.
- tooltip: do not invert `--bg-surface`; use `#1F2937` background, white text 12/18, `--radius-sm`, `--shadow-md`, 400ms delay.
- scrollbars: 6px, thumb `--border-strong`, `--radius-full`; `prefers-reduced-motion: reduce` disables pulses and expand animations.
- keyboard focus order and visibility are preserved (existing acceptance items unchanged).

---

## 4. Priorities

### P0 (Required; 12 items that remove the "rough" feel and make it look finished at a glance)

| # | Item | Where to change (compare §0) | How to verify |
| --- | --- | --- | --- |
| P0-1 | **Remove development/debug leftovers + keep technical info out of the default UI** | Delete the "Unassigned / Old prototype" box at the bottom left of the sidebar (unassigned sessions become a collapsible secondary group, shown only when present); delete the sidebar brand subtitle; change the project-page key-value table to: project name 20/600 + one-line 13/20 path (middle-truncated, copyable) + one line of plain-language permission chips ("Can edit files and run commands" / "Read-only view" / "Full access (caution)") + primary button "New session"; **run_id / internal IDs / exit codes / raw approval commands do not enter the default UI** (only View process / Details); long permission sentences become plain language, Full access tucked into collapsible "Advanced" | No "Old prototype", "Overview", "Permission profile", "Non-OS sandbox", "No approval popups", "Diff comes from git", "run_id", "run_2026", "Exit code", etc. in screenshots; project page no longer looks like a settings page |
| P0-2 | **Implement type scale and weights** | Site-wide per §2.1: base 14, section/top-bar title 16/600, page title 20/600, meta 12, mono 12.5; tabular numerals | Compare screenshots: at least 3 distinguishable size/weight levels; no 12px body |
| P0-3 | **Switch color tokens** | §2.2 fully replaces existing gray-blue/single-blue; `--bg-app` / `--bg-surface` / `--border` / `--primary` / four status colors; text contrast ≥ 4.5:1 | Color-picker check of tokens; spot-check 3 gray-text spots ≥ 4.5 contrast |
| P0-4 | **Button and icon system** | Four types (Primary/Secondary/Ghost/Danger) + three sizes; Stop becomes Danger-secondary; "+ Add project", "Edit title", "Back", "View process" use 16px inline icons + ghost/secondary; implement §3.7 icon table | Count exactly 1 solid Primary button per screen; no "← + ✎" character icons in UI; Stop no longer solid red |
| P0-5 | **De-formalize the session page top bar (two-line title + summary line)** | Remove the large card, bordered title input, "Edit title" button, dense directory/permission lines; new top bar: title max **two lines** (16/24 600, line-clamp 2, hover pencil for inline editing) + **summary line** below (status badge + `Claude Code · 3 turns · 12-30 11:52`) + secondary "Export patch" + "⋯"; directory / permissions / run metadata tucked into "⋯ → Details" | Top bar no longer a card; long titles wrap to at most two lines without breaking; summary line includes status badge; default header shows no directory path / long permission sentence / run_id |
| P0-6 | **Timeline typography (user bubble + final output flat document flow)** | User messages use soft bubble radius 10, 14/22; agent final output has no bubble, with 20px agent identity + body 14/22; content column max-width 820 centered; 24 between turns; 16px whitespace + clear result row between message and result row | Content column centered ≤ 820 at 1280/1440; user / agent / result row are distinguishable at a glance; no raw long paths squeezing lines |
| P0-7 | **Result row + View process + running status bar** | Unified 32px result row (status dot + `Completed · Worked for 22s · 1 file changed · 3 commands`; right ghost `View process (11 steps · 3 commands)` + chevron); **prominent running status bar** (`● Running · Turn 2 · Worked for 0:42` primary-soft background + Danger-secondary button `■ Stop`); **monospace command / tool output not laid out large by default**, collapsed into View process work runs (mono 12.5, copyable); remove "Final reply (shown above)", exposed `approval: Bash — …` raw text, and exit codes in the default UI; status uses plain-language Completed / Failed / Stopped | Result-row text format consistent, units unified; running has a prominent status bar and Stop is not a red block; default view has no large monospace output blocks; after expansion no "approval:", "View details", "Exit code" wording (exit code only in process details); final output appears only once |
| P0-8 | **Composer rebuild + bottom whitespace to prevent overlap** | 820 centered white card radius 12 shadow-sm; textarea borderless auto-grow; short placeholder; bottom tool row left agent chip + Queue/Direct toggle, right Primary "Send" 32; remove long explanatory text outside the box and repeated title; **content column bottom padding ≥ 160px (same scroll-padding-bottom)**, last message / result row can scroll fully above composer; `--bg-app` gradient + 1px separator between composer and content | Composer height ≤ 140 when empty; when scrolled to bottom, the last result row is not covered by the composer (one screenshot each at 1280×800 / 960×640); no explanatory paragraph outside the box; Send is the only primary button |
| P0-9 | **Queue tray visuals** | §3.5: tray header 12/600 + secondary buttons "Resume sending / Clear"; card white background radius 8 border shadow-xs; status pills use color tokens; action row ghost sm; max 2 cards by default + Expand all | In screenshots tray and composer are two clearly separated cards; "Paused / Waiting to send / Send failed" each have a pill color; no "#1 11:54:14 Paused" stacking |
| P0-10 | **Diff cards and code blocks** | §3.6: changes header row colored +N −M; file row badge + mono filename + add/delete + copy icon; diff add/delete light green/red backgrounds + hunk background; code blocks unified header (language + Copy + Wrap lines); remove "Diff comes from git…" explanatory sentence | Diff screenshot shows green + / red − backgrounds and hunk; file row has "Modified" badge and copy icon; code blocks have a header row |
| P0-11 | **Sidebar tree refinement (icons + two-line sessions + "New session" button)** | §3.3: width 248, `--bg-surface-2`, brand row 15/600 + Secondary "Add project"; project row 32 (chevron + folder + name) + hover **"New session" button** (icon + text, or icon button with tooltip "New session", **no bare "+"**) + "⋯"; session row 44 **fixed two lines**: line 1 status dot + title (truncated, tooltip), line 2 `11:52 · 3 turns`; selected soft primary background + session left vertical bar; 1px border on the right | Sidebar width 240–260; project/session row heights 32/44; session row line 1 status dot + title, line 2 time; no bare +; selected row has soft primary background; no bottom debug box |
| P0-12 | **Empty state / loading skeletons / error baseline + visible status badges** | §3.4: empty state 40px icon circle + 16/600 title + description + Primary CTA + example chips; list/content skeleton pulse; inline error banner (3px left danger); new session page tucks the large "Permission profile" card into a collapsible "Advanced (agent and permissions)"; **make status badges visible**: semantic pills (running `--primary-soft` background + spinner / completed `--success-bg/success` / failed `--danger-bg/danger` / stopped neutral gray background gray dot), 12/18 500, same color family as result-row status dots and sidebar status dots | All three screenshots (no projects / project has no sessions / new session) have a main visual and a single primary button; new session first screen has only goal + examples + agent (default) + Start; all four status badge colors are distinguishable (not the same light gray background) |

**P0 completion criteria**: compare using the same set of 12 screenshots (01 project added, 02 new session, 03 running, 05 completed collapsed, 06 View process expanded, 07 diff expanded, 10 stop paused tray, 12 project tree, 15 history reopened, 17-lg 1440, 17-md 1280, 17-sm 960, plus empty project / failed states): no debug leftover copy, ≥3 levels of font-size hierarchy, all primary/status colors from tokens, 1 primary button per screen, SVG icons, content column ≤ 820 centered, status row/diff/code blocks/empty states/errors all conform to §3.

### P1 (Optional, after P0)

- Dark theme (§2.2 dark tokens + `prefers-color-scheme` switching).
- Resizable sidebar width and collapse animation (View Transitions style), session row hover preview card.
- "View process" expand animation (180ms height transition), click diff line number to copy line.
- Light empty-state illustration (pure SVG line art, no 3D/bitmaps).
- Thin scrollbars, fine-tuned menu and tooltip shadows, subtle button click feedback (`--primary-active`).
- Mini agent card on the new session page (icon + version + available green dot).
- Highlight animation syncing "Turn N" in the result-row summary with the sidebar.

### Not Doing (Explicitly Rejected)

- Webfonts / icon fonts / icon libraries / CSS frameworks (system fonts + inline SVG + native CSS variables only).
- Glassmorphism, gradient backgrounds, large radii 20+, big blocks of color, flashy motion, mascot/illustration-heavy assets.
- Flow and function changes (this spec only changes visuals and presentation: no change to the "project → session → turn" model, no settings page, no theme editor).
- Custom themes / skin panels, dark-first, fine-grained theme token editor.

---

## 5. Acceptance (How QA / Walkthrough Judges)

1. **Check item by item against the P0 table**: each item writes concrete criteria in its "How to verify" column; walkthrough screenshots are archived in this file's directory or discovery evidence.
2. **Token spot checks**: page primary buttons, borders, primary/secondary text, status colors come from §2.2; spot-check 3 gray-text spots against white ≥ 4.5:1 contrast (contrast tool allowed).
3. **No debug leftover words**: site-wide `Ctrl+F` finds none of "Old prototype", "Permission profile", "Overview", "Non-OS sandbox", "No approval popups", "Diff comes from git", "Final reply (shown above)", "approval:", "View details", "run_id", "run_2026", "Exit code".
4. **1 primary button per screen**: take one screenshot each of no projects / project has no sessions / new session / running / completed / stopped / failed; count solid Primary buttons = 1.
5. **Menus / empty states / skeletons / errors**: take one screenshot each of the four screens; judge against §3.4–3.5.
6. **No flow changes**: walk through the 13-step checklist in `docs/experience.md`; behavior and copy unchanged (except explanatory sentences this spec explicitly removes or changes).
