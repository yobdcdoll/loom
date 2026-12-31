# LOOM UI Craft Specification (Second Round: Dark Near-Monochrome, Aligned with T3 / Orca Look and Feel)

Date: 2026-12-30 | Author: product | Status: Living document (maintained by product) · Visual layer only; no flow / function changes  
Prerequisite: `docs/ui-polish.md` (first-round P0 done). This document addresses "better than before but not yet refined" — **change the character, not add items**.  
Reference screenshots: T3 `D:/workspace/t3code/.github/readme/hero.webp`; Orca `git show HEAD:docs/assets/readme-hero.jpg` and `chat-or-terminal.poster.jpg` (exported as hero.jpg / chat.jpg); current-state comparison `loom-spike-d1d3/experiments/shell/ui-polish/after/01–14*.png`.

---

## 0. One-Line Direction

**LOOM should feel like a dark near-monochrome workbench in the style of Orca / T3: near-black layered surfaces + hairline borders + bright ink text + a single low-saturation amber used only for small markers.**  
Primary reference: **Orca itself** (project/session tree on the left + session in the main area; closest to LOOM in density and information structure); **T3 Code supplies only the composer area and collapsed status row** (`Worked for 2m 14s ›`, large-radius composer, `3 changed files +71 −2 · Open diff` summary card, right-side popover menus). **No marketing-style large whitespace**, no gradients / glass / rainbow / large color blocks.

Common character observed in the reference screenshots (follow it):

- **Near-black layers**: canvas #0B0C0E, sidebar #101113, card/surface #15161A, overlay/selected #1E2024; **hierarchy relies on 3–6% lightness differences + 1px low-contrast hairline border #222429**, not colored borders.
- **Near-monochrome**: body copy is bright gray-white, secondary 13px gray, meta 12px darker; **accent color is sparse and low-saturation** (Orca's amber asterisk / T3's warm orange), appearing only on the running spinner, brand mark, and focus ring; primary buttons are **neutral bright surfaces** (near-white background with dark text, like T3's send button), not colored buttons.
- **Sidebar = project groups + session cards**: card titles are bright, secondary info (agent / branch / time) uses small gray mono text, time aligned right, small status dots / spinner; **selection is a rounded filled surface (#1E2024), not a left vertical bar, not a purple background**; group headings are small, uppercase with letter spacing.
- **Session area**: top breadcrumb `Project / Session title`; content column **narrow, centered 760px**; user messages = neutral gray rounded bubbles (not stretched full-width); **`Worked for 2m 14s ›` collapsed status row sits above the answer** (click to open the process); answers are plain prose with no bubble, comfortable line height, subtle inline-code background; tables/lists use hairline separators only; file changes use the summary card `3 files +71 −2 · View diff`.
- **Composer area (borrowed from T3)**: large-radius 16 dark composer (min-h 68, padding 16 18 10), short placeholder + bottom tool row distributed left/right: left = agent chip + model selector (changes with agent) + permissions; right = circular send / start button; restrained bottom spacing.
- **Typography**: sans-serif body + monospace code; moderate sizes (body 15, meta 12–13, titles 16–18 semibold); hierarchy comes from weight and brightness; icons are thin-line 16px throughout; motion is sparse and short.

**Dark/light tradeoff (updated 2026-12-31)**: **dark is the default** (owner + the look of both references + near-monochrome best suppresses default component feel + dark shares the same world as code/diff); **a complete light token set is also provided (§2.2) with support for "Follow system / Dark / Light"** (Settings → Appearance, default Dark; selecting "Follow system" switches by the system's `prefers-color-scheme`). Both themes share the same semantic tokens and only swap values.

---

## 1. Typography

**Conclusion: self-hosted open-source Latin fonts Geist Sans + Geist Mono (SIL OFL 1.1, not via CDN), with Chinese falling back to system fonts.** License checked: Geist / Geist Mono, Inter, and JetBrains Mono are all **SIL OFL 1.1**, permitting self-hosting, bundling, and commercial use; ship `OFL.txt` and copyright lines with the bundle, without modifying font names.

| Item | Choice | Size / Approach |
| --- | --- | --- |
| Latin UI / body | Geist Sans 400 / 500 / 600 (Latin subset woff2, or variable) | Total < 120 KB; `@font-face` points to local `assets/fonts/`; `font-display: swap` |
| Code / diff / secondary mono info | Geist Mono 400 (+500 optional) | < 40 KB; used for commands, diffs, paths, branch names; time numerals optional (use tabular sans for numbers) |
| Chinese | `"PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", sans-serif` | Do not bundle CJK (5–15 MB / weight not worthwhile); Chinese uses only 400 / 600, with `font-synthesis-weight: none` to prevent faux bold |
| Alternatives | Inter (OFL 1.1) / JetBrains Mono (OFL 1.1) | Either is fine; do not mix two Latin families |

### Type Scale (fixed 6 steps; build hierarchy with brightness + weight in dark mode)

| Token | Size / line height | Weight | Letter spacing | Usage |
| --- | --- | --- | --- | --- |
| `--type-display` | 20 / 28 | 600 | -0.01em (Latin only) | Empty-state title, project name |
| `--type-title` | 18 / 26 | 600 | -0.01em (Latin only) | Session title (max 2 lines) |
| `--type-section` | 15 / 22 | 600 | 0 | Group/panel headings, final reply h2/h3 stepped down |
| `--type-body` | **15 / 24** (1.6) | 400 (500 for emphasis) | 0 | Body, final output, input box, bubbles |
| `--type-body-sm` | 13 / 20 | 400 / 500 | 0 | Sidebar, buttons, helper text, secondary info |
| `--type-meta` | 12 / 18 | 400 (500 for numbers) | 0 | Time, turn count, result rows, pills (**only for time/counts/badges, no more full-screen 12px gray text**); group headings 11/16 600 + `letter-spacing: .06em` for uppercase feel |
| `--type-mono` | 13 / 21 | 400 | 0 | Code, diff, commands, paths, branch names |

Rules: ≤ 4 type steps per screen; weights only 400 / 500 / 600; no negative letter spacing for Chinese; no italics; tabular numerals; buttons 13/20 500.

---

## 2. Color Tokens (Dark Default; Replaces the Entire #4F46E5 Set)

### 2.1 Dark Tokens (Sole Theme in v0)

```css
:root {
  /* Near-black layered surfaces (3–6% lightness difference) */
  --bg-app: #0B0C0E;          /* Canvas */
  --bg-sidebar: #101113;      /* Sidebar */
  --bg-surface: #15161A;      /* Session cards, composer, surface outside bubbles */
  --bg-surface-2: #1B1D21;    /* Code block background, process panel, input background, queue cards */
  --bg-raised: #1E2024;       /* Popover menu / overlay / selected fill */
  --bg-hover: #191B1F;
  --bg-active: #22252A;
  --bg-selected: #1E2024;     /* Selected = rounded fill; no colored background / left bar */

  /* Hairline borders */
  --border: #222429;
  --border-strong: #2E3137;
  --border-subtle: #1A1C20;

  /* Bright ink text (hierarchy via brightness) */
  --text: #ECEDEF;            /* Primary text (≈ 15:1 against #0B0C0E) */
  --text-2: #A9ACB3;          /* Secondary (≈ 7:1) */
  --text-muted: #7C8088;      /* Meta / time (≈ 4.6:1 against surface) */
  --text-placeholder: #6A6E76;
  --text-disabled: #4E525A;

  /* Low-saturation accent: amber (only small markers: running spinner, brand mark, focus ring, 2px left edge of current session) */
  --accent: #D08A4B;
  --accent-hover: #E09A5A;
  --accent-soft: rgba(208, 138, 75, .14);
  --accent-border: rgba(208, 138, 75, .34);
  --accent-text: #E3A567;

  /* Primary button = neutral bright surface (T3 style), not a colored button */
  --btn-primary-bg: #E9E9EC;
  --btn-primary-hover: #FFFFFF;
  --btn-primary-active: #D9D9DE;
  --btn-primary-text: #141518;

  /* Semantic colors (low-saturation; only on dots / pills / result rows / errors / diffs) */
  --success: #5FB98A;  --success-bg: rgba(95,185,138,.13);  --success-border: rgba(95,185,138,.30);  --success-text: #7ECDA3;
  --warn: #D4A049;     --warn-bg: rgba(212,160,73,.13);     --warn-border: rgba(212,160,73,.30);     --warn-text: #E0B36A;
  --danger: #E0705F;   --danger-bg: rgba(224,112,95,.13);   --danger-border: rgba(224,112,95,.32);   --danger-text: #EC8B7D;
  --stopped: #8A8E96;  --stopped-bg: #1A1C20;               --stopped-border: #2A2D33;               --stopped-text: #9FA3AB;

  /* Diff (dark translucent backgrounds, not harsh) */
  --diff-add-bg: rgba(63,143,95,.22);  --diff-add-gutter: rgba(63,143,95,.30);  --diff-add-text: #86D3A6;
  --diff-del-bg: rgba(196,86,74,.20);  --diff-del-gutter: rgba(196,86,74,.28);  --diff-del-text: #F0958A;
  --diff-hunk-bg: #17191D; --diff-gutter-text: #5E626A;

  /* Shadows (in dark mode almost only hairlines; only overlays get large shadows) */
  --shadow-xs: 0 1px 2px rgba(0, 0, 0, .35);
  --shadow-md: 0 12px 32px rgba(0, 0, 0, .55), 0 0 0 1px #2A2D33;
  --shadow-composer: 0 -1px 0 var(--border), 0 -12px 28px rgba(0, 0, 0, .35);

  /* Focus: 2px dark base + 2px amber ring */
  --focus-ring: 0 0 0 2px var(--bg-app), 0 0 0 4px rgba(208, 138, 75, .65);
}
```

Rules: **amber (accent) pixels < 2% of the screen**; semantic colors only on 6px status dots, pills, result-row status text, error banners, diff lines; **no more whole-card red/green fills, no more left-bar green boxes**; failed cards use only a 2px left `--danger` edge; selection uses `--bg-selected` rounded fill; primary buttons are always neutral bright surfaces.

### 2.2 Light Tokens (Same Semantics as Dark, Switches with Theme)

```css
:root[data-theme="light"] {
  --bg-app: #F4F5F6; --bg-sidebar: #FAFAFA; --bg-surface: #FFFFFF; --bg-surface-2: #F6F7F8;
  --bg-raised: #FFFFFF; --bg-hover: #F1F2F4; --bg-active: #E9EBEF; --bg-selected: #E9F3F0;
  --border: #E4E6EA; --border-strong: #D2D5DB; --border-subtle: #EFF0F3;
  --text: #17191C; --text-2: #4B5563; --text-muted: #6B7280; --text-placeholder: #8A919C; --text-disabled: #B5BAC3;
  --accent: #B06A2C; --accent-hover: #965A24; --accent-soft: rgba(176,106,44,.12); --accent-border: rgba(176,106,44,.34); --accent-text: #8A5322;
  --btn-primary-bg: #1D1F23; --btn-primary-hover: #111214; --btn-primary-active: #2B2E34; --btn-primary-text: #FFFFFF;
  --success: #1F7A4D; --success-bg: #E7F4EC; --success-border: #B7DCC6; --success-text: #1C6B45;
  --warn: #9A620E; --warn-bg: #FBF1E3; --warn-border: #EBD1A8; --warn-text: #8A5A12;
  --danger: #B4422F; --danger-bg: #FBEDEA; --danger-border: #EFC7BF; --danger-text: #A33D2C;
  --stopped: #6B655E; --stopped-bg: #F0EEEA; --stopped-border: #DDD9D1; --stopped-text: #6B655E;
  --diff-add-bg: #EAF5EE; --diff-add-text: #1F6B45; --diff-del-bg: #FBEDEA; --diff-del-text: #A33D2C;
  --diff-hunk-bg: #F4F3EF; --diff-gutter-text: #8B857D;
  --shadow-xs: 0 1px 2px rgba(28,25,23,.05); --shadow-sm: 0 1px 2px rgba(28,25,23,.05), 0 2px 6px rgba(28,25,23,.04);
  --shadow-md: 0 2px 4px rgba(28,25,23,.05), 0 10px 28px rgba(28,25,23,.10);
  --focus-ring: 0 0 0 2px var(--bg-app), 0 0 0 4px rgba(176,106,44,.55);
}
```

**Theme switching (owner request, 2026-12-31)**: `html[data-theme="dark|light"]`; Settings → Appearance has three choices: **Follow system (switches in real time by `prefers-color-scheme`) / Dark / Light**; **default = Dark** (not Follow system); selection persists locally; switching takes effect immediately with no flicker (set the theme before first paint on startup); in light mode, §0's principles hold — "near-monochrome + a single amber + neutral bright primary button becomes a dark bright surface" — and contrast still passes (body ≥ 4.5:1).

### 2.3 QA Second-Pass Light Values → Dark Token Mapping

| QA light suggestion | Dark implementation |
| --- | --- |
| Background `#f3f4f6`, white cards + hairline borders + light shadows | `--bg-app #0B0C0E`, `--bg-surface #15161A` (about 4% lightness difference) + 1px `--border #222429` + `--shadow-xs` |
| Semantic tokens, 8px radius, 2px edges | See §2.1; radii only 4/6/8/12; failed/paused cards use a 2px left `--danger` / `--warn` edge |
| Consolidate status colors | The four semantic color sets above (success / warn / danger / stopped), each only used as a set on dots/pills/result rows/errors |
| Body 15 / 1.65, titles 16–18 | `--type-body 15/24` (1.6), `--type-title 18/26`, `--type-section 15/22` |

---

## 3. Other Tokens

```css
--space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px;
--space-5: 20px; --space-6: 24px; --space-8: 32px;
--radius-xs: 4px;   /* Inline code, badge, pill (no more 999 capsules) */
--radius-sm: 6px;   /* Result row hover, menu items, small buttons */
--radius-md: 8px;   /* Cards, diff, process panel, queue cards, md buttons, input box, example chips */
--radius-lg: 12px;  /* Composer, popover menus, overlays, empty-state icon circle */
--radius-full: 999px; /* Only for 6px status dots and circular icon buttons */
--dur-fast: 120ms; --dur-base: 180ms; --ease: cubic-bezier(.2,.8,.2,1);
```

Sizes are unified: **button heights only two steps, 28 (sm) / 32 (md)** (empty-state CTA also uses 32; delete 36); inputs 32; composer radius 12; sidebar **272**; main content column **760** centered; top bar 56.

---

## 4. Per-Screen Craft Checklist (Orca Main Area + T3 Composer Area; Dark; Baseline 1280×800, Also Verified at 1440/960/640)

### ① Empty-State Home (No Projects / Project Has No Sessions)

- Sidebar as usual (272, dark `--bg-sidebar`); main area canvas `--bg-app`; empty-state block width 380, **horizontally centered in the main area, vertical optical center ≈ 44% of the main area** (neither stuck at the top nor offset left).
- Icon circle 44×44: `--bg-surface-2` background + 1px `--border` + 20px amber line icon; 20px below.
- Title `--type-display` "No projects yet" / "This project has no sessions yet"; 8px below, description `--type-body-sm` `--text-2`, max two lines: "Add a local code directory and I'll remember it." / "Describe one task and let the agent get to work.".
- Primary button = neutral bright md (height 32, padding 0 14, radius 8, icon 16); 16px below, three example chips (height 28, radius 8, `--bg-surface-2`, 1px `--border`, 13/20 `--text-2`, hover `--bg-hover`).
- **Remove** all developer notes (`%USERPROFILE%\.loom-trial…`, etc.); no decoration beyond the visual focal point.
- Loading: 44 circle skeleton + 60%/40% two skeleton lines.

### ①b New Session Page (Owner 2026-12-31: composer anchored at page bottom, like Orca / T3; content area above)

- **Layout (two vertical sections)**: upper content area (accordion/scrollable, generous whitespace) — centered 760 column: small project name at top `12/18 --text-muted`, below it 20/28 600 "New session" or a light one-line hint (optional; don't pile up descriptions); in the middle, **3 example chips** (height 28, radius 8, `--bg-surface-2` + 1px `--border`) positioned lower-middle in the content area; leave the rest empty. **The lower composer is anchored to the bottom of the main area** (sticky bottom 0, 24px from the bottom, 760 wide centered, same control as ④) — placeholder "What needs to be done? Describe the result, not the steps."; **no longer floating vertically centered**.
- When the composer is empty, **all configuration is tucked into the bottom tool row + summary line**: bottom tool row (height 36, left/right distribution) left = agent chip + **model selector** (`Model name ▾`, T3 style, changes with the selected agent, see ④) + permission summary; right = **"Start" button** (md 32, neutral bright, icon 16). **One-line compact summary** (8px below, outside the composer, 12/18 `--text-muted`, centered): `Claude Code · Can edit files and run commands · Default model ›`.
- **No longer expands a large "Advanced (agent and permissions)" card by default**; no flat large agent card, large permission card (three tabs), or explanatory paragraphs.
- **Summary / agent chip opens a compact popover** (width 340, `--bg-raised`, 1px `--border`, radius 12, `--shadow-md`, padding 8, opens upward flush against the composer's bottom edge):
  - Section 1 `Agent`: row height 32–36, left 20 icon + name 13/20 + status 12/18 `--text-muted` (e.g. `Available`); selected row has a 16px `✓` on the right (`--accent`), **selected state = `--bg-selected` rounded fill, no large amber block**; not installed is grayed out + one line "Not detected. Install and sign in first.".
  - Section 2 `Permissions`: row height 32–36, single choice: `Read-only view` / `Can edit files and run commands` (default, with a 12/18 `--text-muted` description: edit code, run commands) / `Full access (caution)` — **Full access is tucked inside a "Risks" collapsible section** (click to expand; when expanded shows one line of `--warn-text` 12/18 risk copy "No approval prompts; Bash can reach outside the project directory"), hidden by default.
  - Bottom line 11/16 `--text-muted`: "Choose the model in the input box at the bottom of this page; switching agents resets the model list."
  - Switching agent: the model selector list immediately switches to that agent's available models and returns to that agent's default model; if the selected model is not in the new list → return to default. Switching permissions does not reset the model.
- The summary line updates live with selections (`Claude Code · Can edit files and run commands · Opus 5.5 ›`); the fixed bottom area (composer + summary line) occupies roughly the lower 1/3 of the main area, and the upper content area is not obscured; in small viewports (640×427 wide) the content area scrolls and the composer remains visible.

### ② Sidebar "Projects → Sessions" Tree (Orca Style)

- Width **272** (draggable within 240–280, collapsible to 56 icon-only); background `--bg-sidebar`; 1px `--border` on the right; padding 12 8.
- Brand row height 36: 20px radius 5 brand mark (`--accent` background + two white vertical bars) + `LOOM` 14.5/20 600; right Secondary sm "Add project" (icon 16 + text; clicking **opens the "Add project" dialog**, see ②b, no more inline input); far right ghost 28 gear "Settings" (tooltip, opens settings, see ⑧).
- Group heading: 11/16 600 `--text-muted` + `letter-spacing: .06em` ("Projects"); 12 top, 4 bottom; 8 left.
- Project row height 32 (padding 0 8, gap 6, radius 6): chevron 16 `--text-muted` + folder 16 + name 13.5/20 500 truncated (full name in tooltip); hover `--bg-hover`, right side shows "New session" button (icon+text sm, or icon button with tooltip) + ⋯; selected `--bg-selected`, name `--text`.
- **Session card** (height 52, padding `6 8 6 28`, two lines, radius 6): line 1 = 6px status dot + title 13.5/20 500 bright truncated (hover tooltip full name; unviewed completed = 600); line 2 = 11.5/16 `--text-muted` mono-ish: `5 turns · 11:55` (time/count), left-indented to the title; current session = `--bg-selected` rounded fill + 2px left `--accent` thin bar (y 8–44, radius 1); hover `--bg-hover`.
- Status dots: running = 6px stroked ring `--accent`, 900ms rotation; failed `--danger`; stopped `--stopped`; completed `--success`.
- Menu (right-click / ⋯): width 224, `--bg-raised`, 1px `--border`, radius 12, `--shadow-md`, padding 4; item height 32, padding 0 8, radius 6, 13/20, icon 16 `--text-muted`, right-side shortcut 11/16 `--text-muted`; hover `--bg-hover`; danger item `--danger-text`; separator 1px `--border-subtle`.
- List scrollbar 6px `#2E3137`; virtualize > 50 items; no-project empty state: brand row remains at top of sidebar + 64-high dashed box "Add project" below (1px dashed `--border-strong`, radius 8, 13/20 `--text-muted`).

### ②b "Add Project" Dialog (Owner 2026-12-31: opens as a dialog)

- Triggers: sidebar brand row "Add project", no-project empty-state primary button, project row menu "Add project" — all open a **modal dialog** (no more inline input / no more popping the system directory picker and calling it done).
- Specs: width 480, `--bg-raised`, 1px `--border`, radius 12, `--shadow-md`; scrim `rgba(0,0,0,.55)` (light theme `rgba(28,25,23,.35)`); padding 20; Esc closes = cancel; focus enters the path input; Tab cycles within the dialog (focus trap).
- Content (top to bottom, spacing 12):
  1. Title 16/24 600 "Add project" + top-right ghost 24 close ×; subtitle 13/20 `--text-muted`: "Choose a local code directory or paste a path. It only works inside this directory."
  2. Path input (h36, radius 8, 1px `--border`, focus border `--accent` + focus ring; placeholder `e.g. D:\work\my-project`; mono 13/21 or 15/24 mono? Use body-sm 13/20 regular; horizontally scroll long paths) + right Secondary sm "Choose folder…" (opens the system directory picker, fills the path).
  3. One-line error slot (empty by default; on error 12/18 `--danger-text` + 16 alert icon): `Could not find this directory; check the path` / `This directory cannot be read; check permissions` / `This project has already been added` / `Path cannot be empty`.
  4. Bottom row (right-aligned, gap 8): Secondary "Cancel" + Primary "Add project" (spinner only after 200ms of submitting, labeled "Adding…" and disabled).
- Success: dialog closes → project row appears in the sidebar and automatically expands and is selected; focus returns to the main area.

### ③ Session Page (Orca Main Area + T3 Session Elements)

- Top bar 56 sticky `--bg-app/95` (adds a 1px `--border-subtle` bottom edge after scrolling): left ghost 28 back + breadcrumb `Project name / Session title` (project 12/18 `--text-muted`, `/` darker, title 12/18 `--text-2` truncated); right Secondary sm "Export patch" (icon 16) + ghost 28 "⋯".
- Content column **760 centered** (equal left/right whitespace; at 1440 left blank == right blank; no more 250px empty on the right).
- Title block: title **18/26 600**, max 2 lines (line-clamp 2; hover ghost 24 pencil for inline editing: h32 input, focus border `--accent` + focus ring, Enter saves / Esc cancels); 6px below, **summary line** 12/18 `--text-muted`: `Claude Code · 5 turns · 12-30 11:55` (**no status badge** — status appears globally in only one place, see below); directory / permissions / run info live in "⋯ → Details".
- **Turn blocks (continuous document flow, no white cards, no color bars)**: padding `20 0 24`; 1px `--border-subtle` hairline between turns; no line before the first turn.
  - User message: right-aligned bubble? **Orca-style right-aligned** (bubble `--bg-surface-2`, 1px `--border-subtle`, radius 12, padding 10 14, max-width 560, 15/24 `--text`; bottom caption 11/16 `--text-muted`, right-aligned "11:55").
  - **`Worked for 7s ›` collapsed status row above the answer** (T3 `Worked for 2m 14s ›`): 12/18 `--text-muted`, whole row is a button, hover `--bg-hover` radius 6, height 28; **while running** this position is replaced by the running status bar (see ④, the single global status); **when ended** clicking expands → directly below shows this turn's "View process" panel + "Changes in this turn" diff card; collapsed by default.
  - Agent identity row: 20px circle `--bg-surface-2` 1px `--border` + letter 10/600 `--accent-text` (or 6px amber dot) + `12/18 --text-muted` "Claude Code · 11:55".
  - Final output: **plain prose with no bubble**, 15/24 `--text`; Markdown: h2 18/26 600 (18 top, 8 bottom), h3 15/22 600 (14 top, 6 bottom), paragraph spacing 10, list indent 20, line height 24, inline code mono 13 (`--bg-surface-2` + 1px `--border-subtle` + radius 4 + padding 1 5px, `--text` slightly warm), blockquote left 2px `--border-strong` + `--text-2` + left 12, table header 13/20 `--text-2` + 1px `--border-subtle` between rows (no vertical lines), links `--accent-text` underlined.
  - Result row (**sole status outlet, only for ended turns**): height 32, hover `--bg-hover` radius 6; left 6px status dot + 12.5/18 `--text-2` (status word 500): `Turn 5 · Completed · Worked for 7s · No changes` (zero items omitted: no changes shown as "No changes", 0 commands omitted); failed turns write directly here: `Turn 5 · Failed · Worked for 35s · <plain-language reason>` (`--danger-text`); right ghost `View process (6 steps · 1 command)` + chevron 16; zero-value parenthetical omitted (just `View process`).
  - View process panel: `--bg-surface` 1px `--border` radius 8 padding 8 10, 8 top margin; work run row height 28 13/20 500 + chevron 16 + count 12/18 `--text-muted` (failure count `--danger-text`); tool row mono 13/21 `--text-2` padding 4 2, hover `--bg-hover` radius 4; command output block `--bg-app` 1px `--border-subtle` radius 6 padding 8 10, max-h 240 internal scroll, copyable; **run_id / exit code / raw commands appear only here**.
  - **Status appears in exactly one place**: while running → running status bar; after end → result row. Page header, tray header, and turn header no longer repeat status words.

### ④ Composer + Queue Tray + Running Status Bar (T3-Style Composer Area)

- **Running status bar** (sticky at the top of the content column, 8px below the top bar, height 36): `--bg-surface` 1px `--border` radius 8 `--shadow-xs`, 2px left `--accent` thin bar; left 14px amber spinner + `Running · Turn 4 · Worked for 0:42` 13/20 500 + `· 3 queued` 12/18 `--text-muted`; right **Stop** = neutral secondary button `--bg-surface-2` 1px `--border-strong`, text `--danger-text` (icon 10px square + Stop, h28 radius 6, hover `--danger-bg`); **no solid red background, no full-width blue strip**.
- **Queue tray** (above the composer, same width 760, gap 8; **max height 220, internal scroll, at most 2 cards visible**):
  - Header row height 28: left 12/18 500 `--text-2` "3 waiting to send" / "Queue paused · 5 not sent"; right: when paused, Secondary sm "Resume sending"; "Expand all" and "Clear" go into the header's ghost "⋯" menu.
  - Card: `--bg-surface-2` 1px `--border` radius 8 padding 10 12, 6 between cards; **no floating shadows**; draft/waiting cards have no tint (rely on borders); failed cards have only a 2px left `--danger` thin bar + `--danger-text` text (no whole-card red fill).
  - Card first line: message text 13/20 `--text`, max 2 lines truncated; second line 11.5/16 `--text-muted`: `11:58 · #1` + status pill (height 20, padding 0 6, **radius 4**, 11/16 500): `Waiting to send` (`--bg-surface`/`--border`/`--text-2`), `Queued` (`--accent-soft`/`--accent-border`/`--accent-text`), `Send failed` (`--danger-bg`/`--danger-border`/`--danger-text`), `Delivered` (`--success-bg`/`--success-border`/`--success-text`), `Paused` (`--stopped-bg`/`--stopped-border`/`--stopped-text`).
  - Actions: **one icon button for the primary action** (h26 28×26 radius 6: waiting → send icon "Send now"; failed → retry icon), **secondary actions tucked into the "⋯" menu** (Edit / Delete / Send now); "⋯" appears only on hover and is visible on keyboard focus; no row of 4 text buttons.
- **Composer** (owner 2026-12-30: the input should be generous, model selection at the bottom of the input box; same control on the new session page and the session page): width 760, `--bg-surface`, 1px `--border-strong`, **radius 16**, `--shadow-sm` (no heavy double shadow); **padding `16 18 10`**; textarea borderless 15/24, **min-h 68** (68 when empty, one line; auto-grow up to 200), placeholder `--text-placeholder` short phrase (new session page "What needs to be done? Describe the result, not the steps." / session idle "Say something else…" / running "This turn is still running — you can keep typing (queued by default; switch to direct send if needed)").
  - **Bottom tool row** (height 36, 10 top margin, **left/right distribution**):
    - **Left group** (gap 6, can wrap to a second line without breaking text within a line):
      1. **Agent chip**: h28, `--bg-surface-2`, 1px `--border-subtle`, radius 8, padding 0 8, 12/18 `--text-2` + 16px agent icon + `▾` (on the new session page, clicking opens the same popover as ①b; on the session page it is read-only, and switching agent requires a new session);
      2. **Model selector** (T3 style, next to the agent chip): h28, transparent background, hover `--bg-hover`, radius 8, padding 0 8, `Model name ▾` 13/20 `--text-2` (`▾` uses a 16 chevron-down, not a character); **changes with the selected coding agent** — Claude Code lists friendly names for SDK-available models / aliases (e.g. `Default (Opus 5.5)`, `Sonnet`, `Haiku`, subject to what the provider actually returns; do not hard-code model names), Codex / DSH each list their own available models; **switching agent immediately resets to the new agent's list and selects its default model**; clicking opens a compact popover (width 260, `--bg-raised`, radius 12, `--shadow-md`, row height 32–36, selected row has a right `✓` `--accent`, selected state `--bg-selected`, current item labeled "Default" at the top); agents with no available model list show read-only `Default`;
      3. Extra on the session page: read-only permission chip (12/18 `--text-muted`, plain-language profile; click to view details; cannot be changed mid-session).
    - **Right group**: mode hint (while running, shows `Queue/Direct` segmented control h28; hidden when idle) → `↵` hint 11/16 `--text-muted` → **circular send button 32×32 `--radius-full` `--btn-primary-bg` background, `--btn-primary-text` 16px arrow**; on the new session page the same position is replaced by **"Start" md (h32, icon 16 + text)**; while running the main send button remains available (append), Stop is on the status bar.
  - **Model memory**: the new session selection is written to the session upon creation; follow-ups / reopening the session use the same model (tool row shows `Claude Code · Opus 5.5`); change the model in the session's bottom selector, effective next turn; new session default = that agent's default model. LOOM only displays and passes the model name selected by the user, without parameter tuning (temperature / reasoning effort, etc.) — that is v0.1 work.
  - No large explanatory blocks; keyboard shortcut hints appear only as tooltips on hover at the bottom.
- **Bottom avoidance (QA point 1)**: composer outer wrapper sticky bottom 0, gradient `linear-gradient(to top, var(--bg-app) 72%, transparent)` height 28; content scroll area `padding-bottom: 156px`; **when scrolled to the bottom, the last result row / diff card bottom is ≥ 24px above the composer top**. **Remove the large floating jump-to-bottom pill over content** — "↓ Jump to latest" when detached becomes a small circular icon button outside the composer's top-right corner (28, appears only when detached, does not cover text; shows a small dot when there is new content).
- Switching away / minimizing does not interrupt; Enter during IME composition does not submit.

### ⑤ Results Area: Diff Card / File Rollup / Code Blocks

- **Changes in this turn card** (collapsed by default; the only nested card): `--bg-surface` (not pure white) 1px `--border` radius 8 overflow hidden; card header height 36 padding 0 10: chevron 16 + `Changes in this turn` 13/20 500 + `1 file` 12/18 `--text-muted` + right `+7` `--success-text` / `−1` `--danger-text` (12.5/18 500 tabular). Not rendered for turns without changes.
- **File row** (T3 `3 changed files +71 −2` style): height 32 padding 0 10 border-top 1px `--border-subtle`; left: verb badge (height 18 padding 0 5 **radius 4** 11/16 500: Modified = warn set / Added = success set / Deleted = danger set) + filename mono 13/21 `--text` + `+N −M` colored 12/18; right ghost 24 copy path; hover `--bg-hover`; click opens that file's diff.
- **Diff body**: **do not show raw `diff --git / index / --- / +++` headers** (start from the first `@@`; for the raw patch use "Copy patch"); hunk row height 24 `--diff-hunk-bg` mono 12/18 `--text-muted` padding 0 10; code line min-h 20 mono 13/21 (dark-mode light backgrounds per §2.1): line-number gutter 36 right-aligned tabular `--diff-gutter-text`, sign gutter 16 (`+` `--diff-add-text` / `−` `--diff-del-text`); added `--diff-add-bg`, deleted `--diff-del-bg`, no hard-edge splicing (full-row background); max-h 360 internal scroll; clipped corners.
- **Card footer** height 36 border-top 1px `--border-subtle` padding 0 10: left ghost sm "Copy patch" (icon 16); **no second "Export patch"** (session-level export exists only in the top bar).
- **Code blocks** (fenced in final output): 1px `--border` radius 8 `--bg-app` background overflow hidden; header row height 28 `--bg-surface-2` border-bottom 1px `--border-subtle` padding 0 10: left language 11/16 500 `--text-muted`, right ghost 12/18 "Copy" "Wrap lines" (icon 16); code area mono 13/21 padding 10 12 horizontal scroll.

### ⑥ Menus / Details Popover / Error Banner / Skeletons

- **Menus**: see ② (`--bg-raised` + 1px `--border` + radius 12 + `--shadow-md`); open 120ms fade-in + 2px upward move; close instantly; submenus use the same spec.
- **"⋯ → Details" popover** (width 300): `--bg-raised` 1px `--border` radius 12 `--shadow-md` padding 12 14; title 13/20 600 + close ghost 24; row height 28: left label 12/18 `--text-muted` (width 56), right value 12.5/18 `--text` (path mono 13 middle-truncated + copy icon 16); 1px `--border-subtle` between rows; bottom ghost sm "Export patch" "Copy path".
- **Tooltip**: `--bg-raised` background, 1px `--border-strong`, white text 12/18, radius 6, padding 4 8, `--shadow-md`, 400ms delay.
- **Error banner**: `--bg-surface` background + 1px `--border` + 2px left `--danger` thin bar (**no more 4px left or whole-card red fill**) + radius 8 + padding 10 12; icon 16 `--danger-text`; title 13/20 600 `--text` + body 13/20 `--text-2` (≤ 2 lines); right Secondary sm "Retry", ghost "Details".
- **Skeleton**: color `#1A1C20`, radius 4 (line) / 6 (block) / 12 (card), 1.6s pulse (.55→1 opacity); sidebar 5 rows (32/52/32/52/32), content column: title 60%×26 + two lines 80%/50%×24 + one block 100%×120; no skeleton in the composer position; static under `prefers-reduced-motion`.
- **Toast** (if any): bottom-centered, 72px from the composer, `--bg-raised` 1px `--border-strong` white text 13/20 radius 8 padding 8 12 `--shadow-md`, 2.5s; not used for copying.

### ⑦ Icon Consistency and the 16 / 20 Rule

- **Only two sizes: 16 (almost everywhere) and 20 (inside empty-state icon circles, before overlays/titles, agent identity)**; no more mixing 14/12/18; chevrons are always 16.
- Single line-SVG set: `stroke="currentColor"`, `stroke-width="1.5"`, round cap/join, `fill="none"`; **no solid icons or emoji** (except status dots, brand mark, and the circle send button's arrow).
- Color: `currentColor` default; subdued `--text-muted`; hover/selected `--text`; danger `--danger-text`.
- Alignment: icon vertically centered within 0.5px of 13/20 text; icon-to-text gap 6 (in buttons) / 8 (menus); icon button hit area ≥ 28×28.
- Required icons: plus, send (line arrow), stop (rounded square), back, chevron-{down,right,left,up}, folder, folder-open, message-square, copy, check, x, alert-triangle, info, download, pencil, trash, more-horizontal, rotate-ccw, clock, file, diff, wrap-text, arrow-down, loader-ring (CSS), gear, sun, moon, monitor, search, external-link.
- Brand mark: 20×20 radius 5, solid `--accent` + two 2×10 white rounded vertical bars (loom baton motif); no purple four-dot mark.

### ⑧ Settings Page (Minimal Scope; Owner 2026-12-31: there may be a settings page later)

- Entry: sidebar brand row ghost 28 gear "Settings"; also in the session page's "⋯" menu. Form: **modal panel** (width 560, `--bg-raised`, 1px `--border`, radius 12, `--shadow-md`; header height 48: title 15/22 600 "Settings" + right ghost 24 close ×; content padding 16 20; section spacing 20; section title 12/18 600 `--text-muted` + row height 40, left label 13/20 `--text`, right control).
- **Required in v0 (four sections)**:
  1. **Appearance · Theme**: three-choice segmented control (Follow system / Dark / Light), **default Dark**; takes effect immediately; "Follow system" follows `prefers-color-scheme`. One 12/18 muted description line: `Follow system switches automatically when the system changes between dark and light`.
  2. **Defaults · Default agent and default model**: preset agent dropdown for new sessions (Claude Code / Codex / DSH; not detected is grayed out and noted) + that agent's default model dropdown (changes with default agent, resets on agent switch — same semantics as the composer model selector); one description line: `New sessions use these defaults; you can temporarily change them at the bottom of the input box.`
  3. **Data · Data directory**: show the archive / configuration directory (mono 13 path, middle-truncated + ghost copy) + Secondary sm "Open directory" (opens in the system file manager); changing the directory is not offered in v0.
  4. **About**: `LOOM <version>`; open-source license entry (including OFL.txt for Geist / Geist Mono); no update check.
- **Not in v0 / deferred**: per-agent configuration (expand after Codex / DSH integration: executable path, default permissions, environment variables), model parameters (temperature / reasoning effort), custom shortcuts, notification toggle, account / login, language switching, data export / cleanup, changing the data directory, checking for updates.
- Interaction: all settings save immediately with no "Save" button; per-row controls are visible on hover / focus; Esc closes and returns focus to the trigger.

---

## 5. What Still Feels Rough After Round One + QA Second-Pass 10 Points → Where This Spec Lands

| QA second-pass point | Where it lands / how it changes |
| --- | --- |
| 1 Bottom bar covers diff / message tail → reserve 24px bottom distance, remove jump-to-bottom button | ④: content `padding-bottom 156px`, last element ≥ 24px above composer top; remove the large floating pill over content; move jump-to-bottom to a 28 circle icon outside the composer's top-right corner |
| 2 Card headers expose runId · exit 0 + full command lines → hide runId, turn exit 0 into success, collapse commands | ③⑤: by default show only plain-language status and result row; run_id / exit code / raw commands only in View process; tool rows collapsed by default |
| 3 Status repeated in page header / tray / card headers → one global status, cards only show turn number | ③: page header summary line has no status badge; tray header has no status; turn header has no status; **running = only the status bar; ended = only the result row** (result row includes turn number) |
| 4 At 1440, 250px empty on the right; huge empty state + developer copy → constrain width and center | ③ content column 760 centered (equal left/right whitespace); ① empty state 380 wide centered, optical center 44%, remove developer notes |
| 5 Background #fafafa as bright as white cards → background #f3f4f6, hairline cards + light shadow | Dark mapping: `--bg-app #0B0C0E` vs `--bg-surface #15161A` (~4% lightness difference) + 1px `--border` + `--shadow-xs` |
| 6 Too much 12px gray text → body 15/1.65, titles 16–18, unified md | §1: body 15/24, title 18/26, section 15/22, secondary 13/20; 12/18 only for time/counts/pills |
| 7 Green left frames / green pills / red cards / purple buttons / mixed 999 radii → semantic tokens, 2px edges, 8px radii | §2: remove per-turn green left frames, remove whole-card red fills, primary buttons become neutral bright surfaces, pill radius 4, card radius 8, composer 12, 999 only for status dots |
| 8 Tray with 3 layers of floating cards + 4 small buttons → max height, icon primary action, secondary in ⋯ | ④: tray max-h 220, at most 2 cards; card `--bg-surface-2` with no floating shadow; 1 icon button for the primary action, secondary actions in ⋯ menu |
| 9 Sidebar 240 truncates → 272px, two-line sessions, full name on hover | ②: width 272; session card height 52 two lines; title truncated + tooltip full name (same for project rows) |
| 10 Mixed 32/36 buttons, inconsistent icon weights → unified heights + 16px line icons | §3: buttons only 28 / 32; icons only 16 / 20, stroke 1.5 |

Direct visual issues in the round-one after screenshots (corresponding to after/01–12):

| Screenshot | Still feels rough | How this spec changes it |
| --- | --- | --- |
| 01-empty | Empty state stuck at y≈70 and offset left; developer copy `%USERPROFILE%\.loom-trial` still hanging below | ① centered optical 44%, remove developer notes |
| All | Bright background + default indigo buttons / pale purple selection / pale green pills, default-component feel | §0 §2 dark near-monochrome + amber small markers + neutral bright primary buttons |
| 04-session | Each turn has a white card + 2px left color bar = stacked boxes; "Completed" appears twice and turn number twice within one turn; 40px empty at card bottom | ③ continuous document flow + hairlines; status/turn number only once; 20/24 rhythm |
| 04/06 | Zero values read aloud: `0 files changed · 0 commands`, `View process (1 step · 0 commands)` | ③ omit zero values; show "No changes" when none |
| 04 | User gray block + weak 12px gray "C" avatar; title 16 looks small in an 820 column | ③ title 18/26, Orca-style right-aligned bubbles, avatar 20 circle `--bg-surface-2` + letter |
| 08-running-tray | Tray information overload (timestamp + #1 + pill + 4 text buttons + red delete); failed card whole-card red fill and border; card shadows stacked like patches; "Expand all / Clear" plain text; jump-to-bottom pill covers content | ④ tray max height 2 cards, only 2px left edge, icon primary action + ⋯ menu, header items move into ⋯, jump-to-bottom moves outside composer |
| 06-diff | Exposes `diff --git/index/---/+++` raw headers; "Export patch" duplicated in top bar and card footer; mono uses fiddly Consolas; composer covers last two lines | ⑤ start at `@@`; only top-bar export; mono 13/21 Geist Mono; ④ bottom 156 padding + 24 gap |
| All | Weights too heavy without 400 breathing room; no Latin font; inconsistent spacing between Chinese and Latin | §1 Geist 400/500/600 + Chinese 400/600 + tabular numerals + unified rule "no space before/after numbers, no manual spaces between Chinese and English" |
| Sidebar | Selected row pale purple too prominent; logo purple four-dot placeholder; "Projects" and "Add project" cramped on the same row | ② selection `--bg-selected` rounded fill + 2px amber thin bar; amber loom brand mark; brand row hosts "Add project" |
| All | Icons mix solid/line and sizes 14/16/20 | ⑦ only 16 / 20, line stroke 1.5 |
| All | Radii 12/10/8/6, inconsistent shadow weights | §3 radii 4/6/8/12, shadows in three steps xs/sm/md |

---

## 6. "What Counts as Refined" Acceptance Criteria (Checkable)

1. **Dark theme consistency**: no old light/indigo `/4F46E5|2563EB|EEF2FF/` residue site-wide (source grep = 0); canvas `#0B0C0E`, sidebar `#101113`, surface `#15161A`, selected/overlay `#1E2024` have measurable four-step lightness differences (adjacent ≥ 3% relative lightness); 0 bare hex colors outside `:root`.
2. **Near-monochrome ratio**: in any screenshot, amber (accent) pixels < 2%; semantic color pixels < 5%; primary buttons are neutral bright surfaces (not colored); status colors appear as sets on 6px dots / pills / result rows / errors / diffs.
3. **Fonts in place**: `document.fonts.check('15px Geist')` and `13px Geist Mono` are true; no CDN/external fonts; `OFL.txt` bundled; weights ∈ {400,500,600}; (size,line-height) pairs on the page ≤ 6 and all in the §1 table; body 15/24; no full-screen 12px gray text (12px only on time / counts / pills / group headings).
4. **Grid and centering**: sidebar 272±1; main content column ≤ 760 and horizontally centered in the main area (left/right whitespace difference ≤ 4px at 1440); top bar 56; empty-state block width ≤ 380 and vertical center ∈ 40–48% of the main area; button height ∈ {28,32}; input 32; all spacing multiples of 4.
5. **Status uniqueness and copy**: status word appears exactly once per turn (running → status bar; ended → result row); turn number only in the result row; no status words in page header / tray header; zero values omitted; default UI contains none of `run_id|run_2026|Exit code|approval:|%USERPROFILE%|Old prototype|Permission profile|Non-OS sandbox|diff --git`.
6. **Bottom bar does not overlap**: when scrolled to the bottom, the last message / result row / diff card bottom is ≥ 24px above the composer top (scripted measurement at 1440/1280/960/640); no large floating pill covers text; "Jump to latest" appears only when detached, as a 28px circular icon outside the composer.
7. **Card and radius discipline**: turn blocks have no white cards; cards only for diff / process panel / queue cards / menus / overlays; radii ∈ {4,6,8,12,full (only dots/circular buttons)}; failed / paused cards use only a 2px left semantic edge, no whole-card color fill; cards have 1px border + at least `--shadow-xs`, overlays `--shadow-md`; no double borders or hard-edge splicing.
8. **Tray and composer**: visible tray cards ≤ 2, total height ≤ 220; each card ≤ 1 icon primary action + 1 ⋯; composer dark large radius 12 + circular send button 32; placeholder is one short phrase.
9. **Icons**: all 16 or 20, line stroke 1.5, no solid/emoji/character icons; gap 6 between button icon and text; visual centering error ≤ 1px.
10. **Interaction states and motion**: each interactive element shows hover / active / focus-visible (2px dark base + 2px amber ring) / disabled four states; motion ≤ 180ms; 0 motion under `prefers-reduced-motion`; no layout shift.
11. **Walkthrough method**: capture 12 states (no projects / project with no sessions / new session / running / queue tray / paused tray / failed / stopped / completed collapsed / View process expanded / diff expanded / details popover) × 4 viewports (1440 / 1280 / 960 / 640), run DOM measurements + contrast (body ≥ 7:1 against dark background is better, meta ≥ 4.5:1, placeholder ≥ 3:1) + copy grep; passing 1–10 = refined threshold.
12. **New session page simplicity**: first screen **does not show flat large agent / permission cards** (choice cards, explanatory paragraphs, version lists must not be laid out flat); theme = large input box (width 760, min-h ≥ 68, radius 16) + example chips + **one summary line** (`agent · permissions · model ›`) + Start button; clicking the summary opens only a compact popover (width ≤ 340, row height 32–36, selected `--bg-selected` + ✓, not a large amber block); "Full access" is collapsed inside a Risks section by default; explanatory text on the whole screen ≤ 1 line.
13. **Model selector**: on the left of the composer's bottom tool row, next to the agent chip (`Model name ▾`, 16px chevron, not a character); **changes with the selected agent** — switching agent immediately resets to that agent's available model list and returns to the default model (script/walkthrough: switch Claude Code→Codex→DSH; list items change and no models from the previous agent remain); same control on the new session page and the session page; the session remembers the model after creation and uses it for follow-ups and reopening (tool row shows the same model name); default = that agent's default model; when there is no model list, show read-only "Default".
14. **Composer is the visual focus**: input boxes on the new session page and the session page are width 760, height ≥ 68 when empty (no large advanced configuration exposed), radius 16, padding 16 18 10, bottom tool row 36 high with left/right distribution (left: agent/model/permissions; right: send/start circular button or button); the input box is the largest, brightest surface block on the first screen (area ≥ empty-state block / list block).
15. **New session composer anchored at bottom**: on the new session page, the composer is **anchored to the bottom of the main area** (24px from the bottom, sticky bottom 0, 760 wide centered), with the content area above (project name + example chips + whitespace); no longer floating vertically centered; in small viewports (640×427) content scrolls and the composer and summary line remain visible; keep the agent chip + model selector + summary line + Start button.
16. **Add project dialog**: clicking "Add project" opens a modal dialog (width 480, radius 12, `--shadow-md`, scrim) with path input + "Choose folder…" + Cancel / Add project; three error messages (directory not found / cannot read / already added) as inline `--danger-text` copy; Esc = cancel, focus enters the input box, focus is trapped inside; **no more inline input or popping the system directory picker and finishing directly**; on success it closes and expands the new project.
17. **Theme**: dark by default; Settings → Appearance offers Follow system / Dark / Light; after switching to light, all tokens (§2.2) apply — canvas #F4F5F6, surface #FFFFFF, text #17191C, primary button dark bright surface, body contrast ≥ 4.5:1; under "Follow system", changing the system `prefers-color-scheme` switches immediately; selection persists; refresh has no white flash; both themes pass the same screenshot check with no residual hard-coded colors.
18. **Settings page**: openable from the sidebar gear or session "⋯ → Settings"; minimal four sections = Appearance (theme) / Defaults (default agent + default model; model changes with agent) / Data (data directory path + open directory) / About (version + licenses); saves immediately with no Save button; excludes agent configuration, shortcuts, notifications, account, language, update checks (listed as deferred).

---

## 7. Implementation Order (Suggested: One Day)

1. **Swap the theme**: §2 dark tokens + §1 fonts (global look immediately takes on the T3/Orca character).
2. **Bottom-bar avoidance + status uniqueness** (QA leverage points ①③): content padding-bottom 156, remove jump-to-bottom pill, status only in the status bar / result row, remove zero values.
3. **Sidebar 272 + two-line session cards** (②); center empty state + remove developer notes (①).
4. **Session page to continuous document flow**: remove per-turn cards / color bars, title 18/26, `Worked for Xs ›` collapsed row, right-aligned user bubbles, prose 15/24 (③).
5. **Simplify composer + tray** (④): large-radius composer + circular send; tray max height 2 cards + icon primary action + ⋯.
6. **Diff / code blocks / menus / errors / skeletons** (⑤⑥) and **unify icons to 16/20** (⑦).
7. **Hide technical exposure** (QA leverage point ②): run_id / exit code / raw commands only inside View process / Details; plain-language permission profiles.
8. Run measurements, contrast, copy grep, and 12×4 screenshot acceptance per §6.

### Owner Additions 2026-12-30 (New Session Page / Model Selection / Generous Input Box)

- Remove flat large cards from the new session page; use "large input box + examples + one summary line (agent · permissions · model ›) + Start"; clicking the summary opens a compact popover to choose agent / permissions; Full access is tucked into a collapsible Risks section (①b).
- Put the model selector in the composer's bottom tool row next to the agent chip; it changes with agent and resets on agent switch; same control on the new session page and the session page; session remembers the model and uses it for follow-ups (④).
- Composer large radius 16, min-h 68, padding 16 18 10, bottom tool row 36 high with left/right distribution (④); acceptance in §6 items 12–14.

### Owner Round-4 Trial Feedback 2026-12-31 (Merged)

- New session page composer **anchored at page bottom** (①b, acceptance §6-15); Add project changed to a **dialog** (②b, acceptance §6-16); light token set completed + theme "Follow system / Dark / Light", default Dark (§2.2, acceptance §6-17); minimal four-section settings page and deferred list (⑧, acceptance §6-18). Subagent display and direct-chat boundaries, and the desktop milestone, are in `docs/experience.md`.
