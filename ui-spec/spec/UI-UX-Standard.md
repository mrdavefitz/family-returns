# Home UI/UX Standard — v3

**Status:** v3, replaces the v2 "Home Dashboard" design system and its paste-in prompt
**Date:** 7 December 2026
**Applies to:** every app Dave builds — Home Assistant dashboards, Node-RED dashboards, web apps (Family Wishlist, Return Center, Card Table Scorekeeper and others), Claude artifacts

**Apps and dashboards are different.** This document describes the dashboard. Apps a person opens to get something done (Family Wishlist, Return Center, House Rules, Card Table Scorekeeper, Home Solar Planner) keep its colours, spacing, depth and motion, and follow `spec/APPS.md` for layout, menus, buttons and words. Where they differ, `APPS.md` wins for apps.

This document has three parts:

1. **Each upload, one at a time:** what it was, what I kept and dropped, and an example of the idea in this system.
2. **How the uploads were combined:** the order of priority, the conflicts, how each was settled, and what changed from v2.
3. **The combined standard:** the full specification that code follows. It covers tokens, layout, every component and state, patterns, charts, writing, accessibility, platform notes, the QA checklist and a paste-in prompt for agents.

### What's in the package

| Path | What it is |
|---|---|
| `UI-UX-Standard.md` | This document |
| `reference/standard.css` | The standard as one stylesheet: every token and component. Apps load this file. |
| `reference/standard.js` | Small helpers (icons, sparkline, arc meter, tick strip) used by the reference pages |
| `reference/home-desktop.html` | Combined result: Home hub, desktop. Add `?theme=dark` or `?state=caution` / `?state=fault` to the address. |
| `reference/energy-desktop.html` | Combined result: an L2 system screen (Energy) |
| `reference/home-phone.html` | Combined result: phone Home with the collapsing header |
| `reference/components.html` | Every component and state on one sheet |
| `images/` | Source frames from each upload and rendered examples used below |
| `source-pages/` | The Emil Kowalski showcase page and the spacing diagram |

Every example image was rendered from working code (the reference pages, the showcase page and the spacing diagram), not mocked up. The combined-result images come straight from the reference pages, so they always match `standard.css`.

---

# Part 1 — The uploads, one at a time

## Upload 1 · Emil Kowalski's skills (screenshot `1601.jpg`)

![Source: links to Emil Kowalski and his skills repository](images/01-source-skills.jpg)

**What it is.** The screenshot pointed to `github.com/emilkowalski/skills`, a set of 20 agent skills for UI and animation craft. The skills are `emil-design-eng`, `animate`, `choreograph`, `remove-animations`, `review-animations`, `improve-animations`, `find-animation-opportunities`, `animation-performance`, `gestures`, `apple-design`, `fix-layout-shift`, `mobile-native`, `break-ui`, `learn-taste` and `ask-emil`. The repository also has a UI cheatsheet and a performance cheatsheet.

**What I kept** (these became motion, data and phone rules):

| Rule from the skills | Where it lands in this standard |
|---|---|
| Ask "should this animate at all?" first. Anything seen many times a day, and anything keyboard-driven, gets no animation. | §3.6 Motion: the default is no motion |
| Strong ease-out `cubic-bezier(0.23, 1, 0.32, 1)`, under 300 ms. Never ease-in, never `scale(0)`, never `transition: all`. | `--ease-out`, `--duration-press` 160 ms, `--duration-overlay` 200 ms |
| Popovers grow from their trigger: `scale(0.95)` plus opacity, with `transform-origin` at the trigger | `.ui-sheet` with `--origin` |
| Press feedback: `scale(0.97)` on `:active` | `.ui-button--secondary`, `.ui-tile`, `.ui-list-row` |
| Use transitions, not keyframes, for anything that can be interrupted | Every state change in `standard.css` |
| `font-variant-numeric: tabular-nums` so live numbers don't jitter | Set on `html, body` |
| Tooltips: a delay once, then instant on neighbours | §3.8 Tooltip rule |
| `break-ui`: design for unavailable, long names, zero and huge counts, plurals and old timestamps | §3.9 Data states |
| `mobile-native`: no tap highlight, 16 px inputs, `dvh` instead of `vh`, safe areas | §3.7 Phone, §3.8 Forms |
| `fix-layout-shift`: reserve space for values that load later | `.ui-loading` reserves space; there is no shimmer |

**What I dropped:** any animation for its own sake, including springs and gesture physics. Those suit apps with drag interactions, not your dashboards.

**Example: easing.** Default ease-in compared with the standard's ease-out, with the curves drawn underneath:

![Example: dropdown with ease-in versus ease-out](images/01-example-dropdown-easing.png)

**Example: worst-case data.** The same rows before and after the `break-ui` rules are applied:

![Example: worst-case data before and after](images/01-example-worst-case-data.png)

```css
/* Motion tokens taken from Emil Kowalski's rules */
:root {
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);  /* moves immediately, settles gently */
    --duration-press: 160ms;                      /* press feedback */
    --duration-overlay: 200ms;                    /* tap-opened sheets and popovers */
}
.ui-sheet[data-closed] { transform: scale(0.95); opacity: 0; } /* never scale(0) */
```

---

## Upload 2 · "Admin Dashboard V15", purple (recording `1582.mp4`)

![Source: purple glass admin dashboard](images/02-source-v15-purple.jpg)

**What it is.** A Framer Motion and Tailwind admin dashboard. It has a navy rail with an active dot, glass cards on a purple gradient, stat cards whose numbers count up from `000` on load, a splash intro and a product grid.

**What I kept:**
- A **dark, full-height navigation rail** where the active screen is a lighter square, not a dot. This became `.ui-rail`, `--rail` and `--rail-active`.
- **Icon-led navigation** with labels only for screen readers.

**What I dropped, and why:**
- Glassmorphism, blur and gradient backgrounds, because you dislike gradients and visual noise.
- Numbers that count up on every load. That's decorative motion, and the numbers are wrong while they animate.
- The splash intro. You'd wait for it every time you open the dashboard.

**Example: the rail.** Neutral, with a lighter square for the active screen and a teal count of waiting items on Home:

![Example: the rail in this standard](images/02-example-rail.png)

```html
<nav class="ui-rail" aria-label="Screens">
  <button class="ui-rail__item" aria-current="page" aria-label="Home">
    <svg class="ui-svg">…</svg>
    <span class="ui-rail__badge">2</span>   <!-- things waiting on you -->
  </button>
  <button class="ui-rail__item" aria-label="Energy"><svg class="ui-svg">…</svg></button>
</nav>
```

---

## Upload 3 · "Dashboard V22", green (recording `1579.mp4`)

![Source: green glass profile dashboard](images/03-source-v22-green.jpg)

**What it is.** The same author's green glass dashboard. It has a profile cover banner, tooltips that appear when hovering the rail, stat cards that count up, an "Available" status chip, a "Focus this week" chart of rounded capsule bars, and a dense bento layout at the end.

**What I kept:**
- **Capsule bars.** Each day is a sunk rounded track with the value filling it from the bottom, and today is highlighted. This became `.ui-capsules`, used for "Solar this week".
- **A status chip next to a name** became `.ui-pill`, with the rule that a healthy status is quiet and never a filled chip.
- **Bento density:** many small, related cards on one screen without scrolling.

**What I dropped, and why:**
- The cover banner, which is pure decoration.
- Rail tooltips on hover. Hover doesn't exist on phones or wall panels, and labels you need belong on the screen.
- Glass, gradients and count-up numbers, for the same reasons as Upload 2.

**Example: capsule bars**

![Example: capsule bars for a week of solar](images/03-example-capsule-bars.png)

```html
<div class="ui-capsules">
  <div class="ui-capsule">
    <span class="ui-meta">31.2</span>
    <div class="ui-capsule__track"><div class="ui-capsule__fill" style="height: 87%"></div></div>
    <span class="ui-capsule__day">Tue</span>
  </div>
  <!-- … one per day; the last one gets .is-today -->
</div>
```

---

## Upload 4 · "Fieldnote" operations dashboard (recording `1592.mp4`)

![Source: Fieldnote overview](images/04-source-fieldnote.jpg)

**What it is.** A calm, near-monochrome operations dashboard. It's the strongest source, and its layout patterns are the backbone of this standard.

**What I kept (almost all of it):**
- **One huge, light-weight hero number** ("340") with a small delta chip and a plain explanation under it.
- **A column chart in ink** with a dark **NOW marker**, future hours faint, and one short mono note pinned to the moment that matters.
- **A one-sentence anomaly line** with its cause and numbers ("Invoice recon is 3.1× slower since 09:40…") and **one action button**.
- **The "Needs you" queue:** items waiting on a person, each with its id and age in mono and its actions inline, plus keyboard hints.
- **Table rows with a 24-hour tick strip** instead of a chart in every row.
- **Status shown only when it isn't healthy.** "Healthy" is grey text with a dot; problems get filled pills.
- **Mono type** for ids, times and units; a **breadcrumb** and a **mono context line** under the title; a **segmented range control** (Today / 7 days / 30 days).
- **Colour discipline.** Fieldnote is almost entirely neutral, with one accent for "waiting on you". The 60-30-10 video (Upload 8) gave this a rule.

**What I changed:** Fieldnote's accent is lime. Yours was **magenta**, chosen on 3 December; on 8 December you changed it to **teal**, with amber for due soon and true red for late.

**Example: hero, chart and Needs you**

![Example: hero number, NOW chart and Needs you queue](images/04-example-hero-queue-chart.png)

**Example: tick strips and quiet status**

![Example: integrations table with tick strips](images/04-example-tick-strips.png)

```html
<p class="ui-anomaly__text"><b>Battery is charging 2.5× slower since 07:40.</b>
   Victron reports 28 A of its 70 A limit while 2.1 kW of solar is spare.</p>
```

---

## Upload 5 · Spacing tutorial (recording `1602.mp4`)

![Source: spacing tutorial, "Three values."](images/05-source-spacing.jpg)

**What it is.** A short lesson in five rules:
1. Use one spacing scale.
2. Group with space.
3. Three values do most of the work.
4. Padding follows type size.
5. Every edge lands on an 8 px grid.

It ends with an advert for the "UX Engine" Claude Code plugin, which you don't need: the rules are in this standard.

**What I kept (all five rules):**
- **One scale:** 4, 8, 16, 24, 32, 48. No 10, 12, 14, 18, 20 or 28 anywhere.
- **Group with space:** 8 inside a group and 16 or 32 between groups. Things that belong together are closer to each other than to anything else.
- **The three workhorses:** 8 tight, 16 default, 32 section.
- **Padding follows type:** a 32 px title gets 32 below it; a 13 px button gets 8 vertical and 16 horizontal padding.
- **Grid alignment:** card heights are content plus padding from the scale.

The one exception is the 44 px minimum tap target, which isn't on the scale and wins whenever the two conflict.

**Example: the scale applied to a Needs you card**

![Example: spacing scale drawn over a Needs you card](images/05-example-spacing.png)

```css
:root { --space-4: 4px; --space-8: 8px; --space-16: 16px; --space-24: 24px; --space-32: 32px; --space-48: 48px; }
.ui-card { padding: var(--space-16); gap: var(--space-8); }
.ui-header { margin-bottom: var(--space-16); }   /* plus the main area's 16 = 32 under the title */
```

---

## Upload 6 · Lit buttons (recording `1603.mp4`)

![Source: lit button CSS](images/06-source-lit-button.jpg)

**What it is.** It explains why flat buttons look cheap: real objects are lit. Four shadow layers fake the light: a highlight on the top edge, shade on the bottom edge, a tight contact shadow and a soft glow in the button's own colour. On press, the light flips. The original uses a blue-violet gradient fill.

**What I kept:** all four light layers and the light flip on press.

**What I changed:**
- **Flat fill instead of a gradient.** The four layers do the work on their own, and gradients are on your never list.
- **Only primary buttons get the light.** There's one ink primary per screen, and the teal accent button appears only inside Needs you. Secondary buttons, chips and pills stay flat, so the lit button is always the obvious thing to press.
- **Disabled buttons lose the light entirely,** so "can't press" reads at a glance.

**Example: every button state**

![Example: primary, accent, secondary, quiet, disabled and pressed](images/06-example-buttons.png)

```css
.ui-button--primary {
    background: var(--ink); color: var(--surface);
    box-shadow:
        inset 0 1px 0 #ffffff2e,      /* 1. top highlight */
        inset 0 -2px 0 #00000059,     /* 2. bottom shade */
        0 1px 2px #00000040,          /* 3. contact shadow */
        0 8px 20px -8px #18161a8c;    /* 4. glow in the button's colour */
}
.ui-button--primary:active { translate: 0 1px; box-shadow: inset 0 2px 4px #00000066; }  /* light flips */
```

---

## Upload 7 · Scroll-driven header (screenshot from Code with Ania Kubow)

![Source: "every tutorial: a scroll listener … but CSS can: animation-timeline"](images/07-source-scroll-driven.jpg)

**What it is.** CSS scroll-driven animation: `animation-timeline` ties an animation to scroll position in CSS, with no JavaScript scroll listener. It now works by default in every major browser: Chrome 115, Safari 26 and Firefox 159.

**What I kept:** a **collapsing phone header.** The large 40 px title shrinks and fades over the first 64 px of scroll. Between 64 and 112 px, an opaque compact bar slides down, holding the screen title, the hero value and the teal Needs you pill.

**The rule it bends, and why that's acceptable:** your standard bans motion. This motion follows your thumb one-to-one and never plays on its own, so it's input, not decoration. It's phone only, because desktop screens never scroll. With reduced motion turned on, the title doesn't shrink and the bar appears at one point.

**Example: four scroll positions** (0, 34, 92 and 300 px):

![Example: the collapsing header at four scroll positions](images/07-example-collapsing-header.png)

```css
.ui-phone { timeline-scope: --phone-page; }
.ui-phone__scroller { overflow-y: auto; scroll-timeline: --phone-page block; }
@supports (animation-timeline: scroll()) {
    .ui-phone__title   { animation: ui-phone-title-shrink linear both; animation-timeline: --phone-page; animation-range: 0 64px; }
    .ui-phone__compact { animation: ui-phone-compact-drop linear both; animation-timeline: --phone-page; animation-range: 64px 112px; }
}
```

---

## Upload 8 · Colour: 60-30-10 (recording `1698.mp4`, Designmotionhq)

![Source: five colour rules](images/08-source-color-60-30-10.jpg)

**What it is.** Five rules for colour:
1. **60-30-10.** Sixty per cent neutral ground, thirty per cent secondary surface, ten per cent accent, and "ten is for one action."
2. **Same weight looks cheap: shrink the third.** A third colour used as big as the other two cheapens the design, so make it small.
3. **Count your accent: three max.** In one example, the accent count drops from 7 elements to 2.
4. **Tint your grays.** Pure gray `#18181B` becomes `#16201F`, gray with 4% of the brand hue mixed in.
5. **Blur test.** Blur the screen; you should see three flat zones.

The video ends with an advert for the same plugin as Upload 5, now at $79.

**Evaluation of v2 against these rules.** v2 failed them, and I think this is a big part of why the deployed result felt wrong. v2 gave every system its own tint (energy amber, battery teal, climate lavender, security blue, pool aqua) and used those tints as whole-card fills and device-tile fills. That puts five or more accent colours at the same weight on one screen, which is exactly what "same weight looks cheap" warns against. The blur test shows it clearly:

![Example: v2 and v3 side by side, sharp and blurred](images/08-example-before-after-blur.png)

**Measured on the two Home screens** (pixels classified after a blur):

| | Light neutral | Dark neutral (rail, ink) | Coloured | Hue families over 1% |
|---|---|---|---|---|
| v2 (before) | 76% | 7% | 17% | 5: blue, aqua, teal, yellow, orange |
| v3 (after) | 86% | 7% | 7% | 2: blue (camera snapshots, which are content) and magenta |

**What I kept, and how it changes the system:**
- **60%** is `--ground`: a neutral leaning slightly toward teal (`#eef2f1` by day, `#0c0f0f` at night), never slate.
- **30%** is `--surface`, `--surface-sunk` and the rail. They're neutral, and depth comes from light, not colour.
- **10%** is teal, used only for "your turn": the Needs you count, the waiting item, its primary action, camera New tags and the badge on the Home icon.
- **Status colours** (caution amber, fault red) appear only when something is wrong, so a healthy screen is neutral plus teal.
- **System colours are now a data palette.** They live only inside charts and legends, never as card or tile fills.
- **Three colour families at most on screen:** neutrals, the accent, and one status at a time.

**Where the richness comes from now:** you said the fully flat v1 was bland. v3 is neutral without being flat. Richness comes from:
- light (raised cards, sunk tracks, one lit button)
- big light-weight display numbers
- ink charts with a NOW marker
- tick strips and capsule bars
- real camera snapshots

---

# Part 2 — How the uploads were combined

## Order of priority

When two sources disagreed, the higher one won:

1. **Your stated rules.** These are:
   - Home is a hub.
   - A left rail, with no top tabs.
   - L1 to L4 depth.
   - Desktop never scrolls; the phone has its own layout.
   - No gradients, outlines or visual noise.
   - No decorative motion.
   - Not bland.
   - Teal for Needs you.
   - Before-and-after renders before changes.
2. **The colour law (Upload 8).** It's the newest, and it corrects the biggest problem in v2.
3. **Fieldnote's layout patterns (Upload 4):** hero, NOW chart, anomaly sentence, Needs you, tick strips and quiet status.
4. **Emil Kowalski's rules (Upload 1):** motion, data robustness and phone fixes.
5. **The spacing scale (Upload 5).**
6. **Lit buttons (Upload 6),** applied to primary actions only.
7. **Scroll-driven header (Upload 7),** phone only.
8. **The rail and capsule bars from the glass dashboards (Uploads 2 and 3).** Their surface style was dropped.

## Conflicts and how they were settled

| Conflict | Settled as |
|---|---|
| v2's per-system tints vs. "count your accent, three max" | Tints removed from cards and tiles. System colours survive only as the chart data palette. |
| "Ten is for one action" vs. teal meaning Needs you | Teal means **your turn**. It marks the Needs you count and the waiting item, and it fills that item's primary button. Every other primary button is ink, so the accent always points at the one thing waiting on you. |
| The lit button's gradient vs. no gradients | Flat fill with the four light layers. |
| Lit buttons everywhere vs. one obvious action | The light goes on primary and accent buttons only: one per screen, plus the Needs you action. |
| No motion vs. the scroll header | Allowed on the phone only, because it's tied to your input. It switches to a step with reduced motion. |
| Glass dashboards vs. flat, with no outlines | The glass is dropped. Depth comes from three shadow tokens: raised, sunk and lit. |
| Rail tooltips on hover vs. phones and wall panels | Dropped. Rail items carry accessible labels, and the screen title says where you are. |
| Count-up numbers vs. "live numbers never move for no reason" | Dropped. Numbers render at their value, in tabular figures. |
| Spacing scale vs. the 44 px tap target | The tap target wins for interactive heights; everything else stays on the scale. |
| Device "on" shown by colour (v2) vs. the colour law | "On" is raised with a solid ink icon; "off" is sunk. When being on is the problem (garage open), the tile turns caution. |

## What changed from v2 to v3

| Area | v2 | v3 |
|---|---|---|
| Card fills | System tints (amber, teal, lavender, blue, aqua) | Neutral surface; caution or fault tint only when something is wrong |
| Device tiles | On = system tint | On = raised with solid ink icon; off = sunk; caution when "on" is the problem |
| Icon tiles | System tint, solid in system colour | Neutral; solid ink when active; teal for your turn; caution and fault for problems |
| Units next to numbers | System "deep" colour | Muted ink |
| Sparklines | System colour | Ink at 55% with low and high points dotted |
| Charts | Data palette | Single series in ink; multi-series in the data palette, inside the chart only |
| Rail active item | System mid colour | Neutral lighter square; teal badge counts waiting items |
| Neutrals | Warm grey | Leaning slightly toward teal, the accent |
| Teal | Needs you only | "Your turn": Needs you, its primary action, New tags, the Home badge |
| Primary button | Ink, lit | Ink, lit (unchanged); a teal lit button appears only inside Needs you |
| Spacing, type, motion, depth, phone header | As in v2.2 | Unchanged, now written as tokens in one stylesheet |
| Format | Design-system previews and a prompt | `standard.css` that apps load, reference pages, this spec and the prompt |

---

# Part 3 — The combined standard (the spec code follows)

## Combined result

**Home, day:**

![Home, desktop, day](images/09-combined-home-day.png)

**Home, night:**

![Home, desktop, night](images/09-combined-home-night.png)

**Home with a caution.** The alert line appears, the affected card takes the caution tint, and the screen still fits without scrolling:

![Home, desktop, caution](images/09-combined-home-caution.png)

**L2 system screen (Energy).** Multi-series chart in the data palette, tick-strip table and capsule bars:

![Energy, desktop, day](images/09-combined-energy-day.png)
![Energy, desktop, night](images/09-combined-energy-night.png)

**Phone Home, day and night:**

![Phone Home, day and night](images/09-combined-phone-day-night.png)

**Every component and state:**

![Component sheet, day](images/09-combined-components-day.png)
![Component sheet, night](images/09-combined-components-night.png)

---

## 3.1 Principles

1. **Your turn is teal.** If nothing is waiting on you, there's almost no colour on the screen. If something is, you see it first.
2. **Calm by default, loud by exception.** Neutral when healthy. Caution and fault colours appear only when something is wrong, and they colour the whole affected card or line.
3. **One number first.** Every screen leads with one large number that answers its main question.
4. **Say the problem.** An anomaly is a sentence with its cause and numbers, plus one action. Never a bare red tile.
5. **Depth from light, never lines.** Raised, sunk and lit. No outlines, borders, gradients or glass.
6. **Nothing moves unless you moved it.** No motion on load, refresh, live values or keyboard actions.
7. **One screen.** Desktop screens never scroll. The phone gets its own layout.
8. **Information on demand.** L1 shows the status line; tap to go deeper.
9. **Design for the worst data,** not the demo data.

## 3.2 Colour

All colours are CSS custom properties in `standard.css`. Light is the default; `[data-theme="dark"]` (or the system setting) switches to night.

### Neutrals (60% and 30%)

| Token | Light | Night | Use |
|---|---|---|---|
| `--ground` | `#eef2f1` | `#0c0f0f` | Page background (the 60%) |
| `--surface` | `#ffffff` | `#141818` | Cards, raised controls, on-state tiles (the 30%) |
| `--surface-sunk` | `#e3e8e8` | `#0f1212` | Tracks, segmented controls, inputs, off-state tiles |
| `--secondary-fill` | `#e3e8e8` | `#222a2a` | Secondary buttons. In night it sits a step above `--surface`, so the button shows on the ground and on cards (P-0007) |
| `--selected-fill` | `#ffffff` | `#222a2a` | The chosen segment of a segmented control. In night it sits a step above the sunk track so you can see which one is on (P-0010) |
| `--ink` | `#18161a` | `#efecef` | Text, icons, primary button fill, single-series chart marks |
| `--ink-muted` | `#625d64` | `#a59fa6` | Labels, timestamps, units, secondary text |
| `--ink-faint` | `#a8a3a9` | `#4a454b` | Decoration only (empty ticks, axis lines). Never text. |
| `--divider` | `#dde3e2` | `#222827` | Hairlines between rows. Never a card outline. |
| `--rail` | `#18161a` | `#0b0a0c` | Navigation rail |
| `--on-rail` | `#9b969d` | `#8d878e` | Inactive rail icons |
| `--rail-active` | `#343036` | `#2a262b` | Active rail item background (icon `--on-rail-active`, white) |

### Accent (10%): teal means "your turn"

| Token | Light | Night | Use |
|---|---|---|---|
| `--accent` | `#00a697` | `#4ac8ba` | Counts, badges, New tags, "Waiting on you" pill, accent icon tile. Text on it: `--on-accent` (`#18161a`). |
| `--accent-strong` | `#007f73` | `#4ac8ba` | Fill of the lit accent button inside Needs you. Text on it: `--on-accent-strong` (white by day, `#18161a` at night). |
| `--accent-tint` | `#dcf7f2` | `#072a26` | Fill of the first (waiting) Needs you item |
| `--accent-deep` | `#00574e` | `#a1dfd6` | Entity id and age written on the tint |

**Teal is used only for:** the Needs you count, the first queue item and its primary button, camera New tags, the badge on the Home rail icon, the "Waiting on you" pill and the Needs you icon tile.

### Status: only when something is wrong

| Token | Light | Night | Use |
|---|---|---|---|
| `--caution-tint` / `--caution` / `--caution-deep` | `#feecd1` / `#efb146` / `#734d00` | `#2f210c` / `#ebb353` / `#eec78a` | Thresholds crossed, slow states, "open too long". Tint = card or line fill; mid = ticks, icon tiles; deep = text on tint. |
| `--fault-tint` / `--fault` / `--fault-deep` | `#ffd7d0` / `#e8282a` / `#8c0007` | `#431613` / `#ff655a` / `#ffb1a6` | Failures, drops, no data when data is expected |
| `--healthy` | `#48a260` | `#6fc884` | The small healthy dot only. Healthy is never a filled pill. |

### Data palette: charts and list groups only

| Token | Light | Night | Series |
|---|---|---|---|
| `--data-solar` | `#f2c94c` | `#e8c14a` | Solar production |
| `--data-battery` | `#5fbfa9` | `#5fc5ae` | Battery in or out |
| `--data-load` | `#9b87e0` | `#a895ea` | Home load, forecast use |
| `--data-grid` | `#6f9be6` | `#7aa5ef` | Grid import or export |
| `--data-water` | `#4fb3d1` | `#5cc0de` | Pool, water |
| `--data-generator` | `#d6c3a0` | `#cdb991` | Generator |

Rules:
- A single-series chart uses ink. The data palette appears only when a chart has two or more series, and always with a legend.
- Data colours never fill cards, tiles, icon tiles or text, except as group colours in a grouped list.

### Group colours: levels in a list (P-0001)

| Class | Colour | |
|---|---|---|
| `.ui-group--1` | `--data-water` | First group |
| `.ui-group--2` | `--data-grid` | Second group |
| `.ui-group--3` | `--data-load` | Third group |
| `.ui-group` | `--ink-faint` | Neutral: a fourth group, or anything unsorted |

- Levels step in 16 at a time and get lighter: head 26% colour, section 12%, rows plain surface. The colour runs down the left edge.
- A late or due-soon row still takes its whole fault or caution tint inside the group.
- A group keeps the same colour everywhere in the app. The head always has an icon and words, so colour is never the only signal.

### Colour law

- **No more than three colour families visible at once:** neutrals, teal, and one status. Group colours don't count.
- Never use colour as the only signal. Every colour has a word or icon beside it.
- Text on any mid colour (`--accent`, `--caution`, `--fault`) is `#18161a`, never white. The exception is `--accent-strong` by day, which takes white.
- **Contrast** (all checked, all pass 4.5:1):

| Pair | Day | Night |
|---|---|---|
| ink on ground | 16.0 | 16.2 |
| muted on ground | 5.7 | 7.3 |
| muted on surface | 6.4 | 6.7 |
| muted on sunk | 5.3 | 7.1 |
| muted on accent tint | 5.3 | 6.3 |
| muted on caution tint | 5.5 | 5.9 |
| text on accent | 5.1 | 6.6 |
| text on accent-strong | 5.1 | 6.6 |
| accent-deep on accent tint | 7.2 | 9.0 |
| caution-deep on caution tint | 5.9 | 9.2 |
| fault-deep on fault tint | 6.5 | 8.1 |

## 3.3 Typography

| Role | Family token | Size / line height | Weight | Tracking | Notes |
|---|---|---|---|---|---|
| Hero number | `--font-display` (Inter Tight) | 88 / 0.9 (phone 64) | 300 | −0.045em | One per screen. Unit at 36 px in `--ink-muted`. |
| Metric | display | 48 / 1 | 300 | −0.03em | Arc meter centres, secondary numbers |
| Screen title | display | 32 / 1.1 (phone 40 / 1.05) | 500 | −0.025em | One per screen |
| Card title | display | 15 / 1.3 | 600 | 0 | Beside a 36 px icon tile |
| Body | `--font-sans` (Inter) | 14 / 1.45 | 400 | 0 | Sentences, reasons, anomaly lines |
| Label | sans | 12 / 1.35 | 500 | 0 | Stat labels, legends, field labels, pills |
| Value | `--font-mono` (JetBrains Mono) | 13 / 1.35 | 500 | 0 | Values in stat rows and tables |
| Meta | mono | 11 / 1.35 | 400 | 0 | Entity ids, timestamps, axis ticks, keyboard hints |

Rules:
- `tabular-nums` everywhere.
- Sentence case, never all caps.
- Full names in labels ("Front door", not "Front").
- Data keeps scalable ids (`weather_station_01`) with a human display name.
- Nothing smaller than 11 px.

## 3.4 Spacing, radius and size

| Token | Value | Use |
|---|---|---|
| `--space-4` | 4 | Inside controls only: icon to label, chip padding |
| `--space-8` | 8 | Tight: inside a group, between stat rows, between tiles, between queue items |
| `--space-16` | 16 | Default: card padding, gap between cards, between controls |
| `--space-24` | 24 | Phone page padding, sheet padding |
| `--space-32` | 32 | Section: desktop page padding, under a screen title, between card groups |
| `--space-48` | 48 | Rare: wall panels, the top of the phone header |
| `--radius-8` / `12` / `16` / `24` / `pill` | 8 / 12 / 16 / 24 / 999 | Chips · buttons, inputs, icon tiles · cards, tiles · sheets · pills, badges, tracks |
| `--tap-target` | 44 | Minimum height of anything tappable (48 for phone queue rows, 64 for phone list rows) |
| `--rail-width` | 72 | Desktop rail |

## 3.5 Depth

| Token | Light value | Use |
|---|---|---|
| `--shadow-raised` | `inset 0 1px 0 #ffffffcc, 0 1px 2px #18161a14, 0 6px 16px -8px #18161a29` | Every card, on-state tile, list row, selected segment |
| `--shadow-sunk` | `inset 0 1px 2px #18161a1f` | Tracks, inputs, segmented controls, off tiles |
| `--shadow-lit` | `inset 0 1px 0 #ffffff2e, inset 0 -2px 0 #00000059, 0 1px 2px #00000040, 0 8px 20px -8px #18161a8c` | The one primary button |
| `--shadow-lit-accent` | `inset 0 1px 0 #ffffff40, inset 0 -2px 0 #00000040, 0 1px 2px #00000040, 0 8px 20px -8px #007f7399` | The accent button inside Needs you |
| `--shadow-pressed` | `inset 0 2px 4px #00000066` | Lit buttons while pressed (with `translate: 0 1px`) |
| `--shadow-overlay` | `0 1px 2px #18161a1f, 0 16px 40px -12px #18161a59` | Sheets, popovers, toasts |

Night values are in `standard.css`. Nothing else may cast a shadow or draw an outline.

## 3.6 Motion

| Allowed | How |
|---|---|
| Press feedback on secondary buttons, tiles and list rows | `transform: scale(0.97)`, `--duration-press` 160 ms, `--ease-out` |
| Press feedback on primary and accent buttons | `translate: 0 1px` and `--shadow-pressed`, 160 ms |
| Switch thumb | `translate` 160 ms |
| A sheet or popover that a tap opened | From `scale(0.95)` and opacity 0, 200 ms, `--ease-out`, origin at the trigger |
| Phone collapsing header | Scroll-driven, see §3.7 |

**Never:**
- motion on page load, data refresh or live value changes
- keyboard actions, count-ups, fades, skeleton shimmer or looping motion
- ease-in, `scale(0)`, `transition: all`, or keyframes for anything that can be toggled

Toasts and alerts that the system raises appear instantly. With `prefers-reduced-motion`, all of the above stop.

**Tooltips** (desktop only, never needed to use the app): the first one appears after 500 ms. Once one is open, its neighbours open instantly with no animation. After 300 ms away from the group, the delay returns.

## 3.7 Layout and navigation

### Levels (every system)

| Level | What it is | Where |
|---|---|---|
| L1 | One status line or card | On Home |
| L2 | Live status: hero, chart, sources | The system's own screen (example: Energy) |
| L3 | One screen per job's controls | Opened from L2, laid out in task order |
| L4 | Tuning, help, sensor diagnostics, tick-strip tables | Opened from L3; admin level by default |

### Desktop (1024 px and wider)

- App shell `.ui-app`: a 72 px rail, a 16 px gap and the main area. Page padding is 16 plus 16, giving 32 around the content.
- **The screen never scrolls.** When an anomaly line appears, the flexible row (the one holding the chart) gives up height. Charts shrink; cards never get cut off.
- Header (`.ui-header`): the breadcrumb (12 px muted), the title (32 px), the context line (mono: date · time · scope), then 32 px of space. On the right sit at most one segmented control and at most one primary button.
- Home grid: the top row holds the hero card and Needs you (about 1.35 : 1). The bottom row holds devices, the climate or arc card and cameras.
- Rail: Home is always first, Settings is last, and nothing comes between them that isn't a system. Every screen has a breadcrumb that goes back to Home.
- **No top tab bars anywhere.**

### Tablet (600 to 1023 px)

The rail stays; grids drop to two columns. A screen may scroll here only if it can't fit in two columns, and then the hero and Needs you stay in the first screenful.

### Phone (under 600 px)

- Its own layout, not the desktop squeezed down. The order is: header, hero card, Needs you, then one `.ui-list-row` per system. A row opens that system's L2.
- Page padding is 16 at the sides and 24 inside the header. Rows are 64 px tall with 8 between them.
- **Collapsing header.**
  - The large title (40 px) shrinks to 80% and fades over the first 64 px of scroll.
  - An opaque compact bar (ground fill, raised shadow) slides down between 64 and 112 px.
  - The bar holds the screen title, the hero value as a small chip, and the teal Needs you pill (or "All clear"). Inner screens show "← Home" instead.
  - It's built with CSS scroll-driven animation: `scroll-timeline` on the scroller, `animation-timeline` on the title and the bar, and `timeline-scope` on their shared parent.
  - A passive scroll listener is allowed only as a fallback, where `CSS.supports("animation-timeline: scroll()")` is false.
- **Tab bar (`.ui-tabbar`, 3.3.0).** The rail's places along the bottom: Home first, at most five items, the fifth "More" holding the rest. Each item is a 22 px line icon over a 14 px label (readable for grandparents), at least 52 px tall; the current item has a sunk pill behind its icon; the Home item may carry the teal Needs you badge. Labels shorten with an ellipsis on narrow phones ("Shopping" below 375 px).
- Inputs are 16 px. Use `dvh`, never `vh`. Respect `env(safe-area-inset-*)`. No hover-only information. No tap highlight.

### Permissions

There are three levels: admin (Dave), parents and kids. Hide controls a level can't use rather than disabling them. L4 is admin only unless stated.

## 3.8 Components

Class names are from `standard.css`. "States" lists every state a component must render.

**Card · `.ui-card`**
- Anatomy: a head (`.ui-card__head`: an icon tile, the title, and an aside or link on the right), then the content.
- Padding 16, gap 8, radius 16, `--shadow-raised`, `--surface` fill.
- States: default; `.ui-card--caution` and `.ui-card--fault`, where the whole card fill becomes the tint and the icon tile turns to that status.
- Never outlined, never tinted for decoration.

**Icon tile · `.ui-icon`**
- 36 px (small 28 px), radius 12, a 20 px icon with 1.8 strokes.
- Variants: neutral (sunk fill, ink icon); `--solid` (ink fill, for the active system or the hero card); `--accent` (Needs you only); `--caution` and `--fault`.

**Hero number · `.ui-hero`**
- The number, then a unit (`.ui-hero__unit`), then a delta chip (`.ui-delta__chip`, with `--down` for an unwanted direction) with its comparison text, then one plain explanation line (`.ui-hero-explain`).
- One per screen.

**Stat row · `.ui-stat`**
- A label, a 72 × 24 px sparkline with its lowest and highest points dotted, and a mono value. A hairline sits above it.
- Values that can be stale show "as of 06:12" (`.ui-stale`) after the value.

**Buttons · `.ui-button`**
- Variants:
  - `--primary`: ink, lit. One per screen.
  - `--accent`: teal, lit. Only for the first Needs you item's main action.
  - `--secondary`: `--secondary-fill` (sunk in day, a step above the card in night).
  - `--quiet`: text only, for Dismiss and Undo.
- Sizes: default 44 px tall; `--small` 36 px (desktop only, inside cards).
- States: rest; hover (no change); pressed (lit buttons flip their light, others scale to 0.97); focus (2 px focus ring, 2 px offset); disabled (no light, sunk fill, muted text); loading (label stays, the button is disabled, a "…" is appended; no spinner animation).

**Segmented control · `.ui-segmented`**
- Ranges (Today / 7 days / 30 days) and modes (Home / Away / Night). The selected segment is raised on `--selected-fill` (white in day, a step above the track in night, 3.4.0).
- Two to four options; more than four means it should be a select.
- Text is 14 px (3.3.0, was 13 px) so grandparents can read it. On a 320 px phone a four-option control shortens its longest labels with an ellipsis.

**Pills and counts · `.ui-pill`, `.ui-count`**
- Pills: `--healthy` (dot plus muted text, no fill), `--neutral`, `--caution`, `--fault`, and `--accent` ("Waiting on you").
- `.ui-count` is the teal number badge.

**Needs you · `.ui-queue`**
- Newest or most urgent first.
- The first item (`.ui-queue__item--first`) has the accent tint, its id and age in mono, a title, a one-line reason, and actions: an accent button for the main action and a secondary button for the alternative.
- Further items are compact rows (`.ui-queue__compact`); tapping one opens it.
- Keyboard: ↵ runs the first item's main action and Esc dismisses it. The hint line at the card's foot reads "↵ approve · Esc dismiss · average wait 9 min".
- Empty state: `.ui-empty`, "Nothing needs you", with a healthy dot.
- On the rail, the Home icon carries the count (`.ui-rail__badge`). On a phone, the Home tab carries it (`.ui-tabbar__badge`).

**Anomaly line · `.ui-anomaly`**
- Full width under the header, `--caution` or `--fault`.
- Contents: a small status icon tile, then one sentence (`.ui-anomaly__text`) whose bold part says what changed, by how much and since when. The rest says why, with numbers. Then one primary or secondary action, and a quiet Dismiss.
- It appears without animation. The affected card takes the same status tint.

**Tick strip · `.ui-ticks`**
- 24 ticks of 5 px, one per hour, newest on the right.
- Ink at 70% means ok, caution or fault mean what they say, and faint means no data.
- Tapping a tick shows "Name · 08:00 · dropped" in a readout.

**Column chart · `.ui-chart`**
- A single series is in ink: past at 80%, the current hour at 100%, future at 18%.
- Multi-series (`--stacked`) uses the data palette with a legend, and the future at 30%.
- The NOW marker (`.ui-chart__now`) is a 2 px ink line with a dark mono label.
- One note (`.ui-chart__note`) may mark the moment that matters, for example "● 10:20 · charge rate 2.5× slower".
- Tapping a column shows its value in a readout.
- The axis is mono, 11 px, with ticks every 6 hours.

**Capsule bars · `.ui-capsules`**
- Seven days, 28 px sunk tracks, an ink fill, today at full ink.
- Values sit above in mono and day names below.

**Arc meter · `.ui-arc`**
- A 270° arc: a 12 px sunk track, an ink fill, and a short ink mark at the threshold. The metric number sits in the centre with a label below.
- Below the threshold, the whole card becomes `--caution`.

**Device tile · `.ui-tile`**
- States:
  - off: sunk, muted icon
  - `.is-on`: raised, solid ink icon tile
  - `.is-caution`: when being on is the problem, such as a door left open
  - `.is-unavailable`: faded, with "Unavailable · since 02:14"
- Tapping toggles. A toggle that can't be undone safely (garage, locks) opens a confirming sheet instead.

**Camera snapshot · `.ui-camera`**
- A real snapshot with the name at top left, a teal "New" pill when an event is unseen, and the last event time at bottom left in mono on a dark chip.

**Forms · `.ui-field`, `.ui-input`, `.ui-select`, `.ui-switch`, `.ui-check`**
- The label sits above (12 px). Inputs are 44 px tall, sunk, 16 px text, with no border.
- A hint goes under the field in muted text. An error replaces the hint in `--fault-deep`, and the input fill becomes the fault tint. Validate on blur, not while typing.
- A box that is empty but should be filled (a missing price, say) takes `.ui-input--caution`: the fill becomes the caution tint, with a caution line above the form saying what is missing. It goes as soon as the box has a value. Caution means missing, never wrong; a wrong value is the fault state, which wins (P-0011).
- Switches: ink when on. Checkboxes: ink when checked.

**Table · `.ui-table`**
- A CSS grid with a hairline between rows. The name sits above its id in mono.
- Long ids are truncated in the middle, so the distinctive end stays visible. Status sits on the right.

**List row (phone) · `.ui-list-row`**
- 64 px tall, raised, with an icon tile, a title, a one-line status and a chevron. The whole row is the tap target.

**Sheet / popover · `.ui-sheet`**
- Radius 24, padding 24, `--shadow-overlay`. It opens from the tap point (`--origin`) at 200 ms.
- Use it for confirmations: one primary button, plus a secondary Cancel.

**Toast · `.ui-toast`**
- An ink pill at the bottom centre with one quiet action (Undo). It appears instantly and stays 5 seconds, longer while hovered.
- Never use a toast for something that needs action; that goes to Needs you.

## 3.9 Patterns and data states

| State | How it renders |
|---|---|
| Healthy | Quiet: healthy dot and muted text, no fill |
| Caution | Caution tint on the whole affected card or line, a caution icon tile, and a sentence with numbers |
| Fault | Fault tint, a fault icon tile, a sentence with numbers and one action |
| Waiting on you | Into Needs you (teal), with the count on the Home rail icon |
| Loading | The value's space is reserved (`.ui-loading`), with no shimmer and no spinner |
| Stale | The value plus "as of 06:12" in caution-deep mono, shown once a value is older than twice its expected refresh |
| Unavailable | The word "Unavailable" in muted text in place of the value; tiles fade to 60% and add "since 02:14" |
| Unknown | "Unknown" in muted text; never 0 |
| Zero | "0" plus its unit, never blank |
| Empty list | One line saying so ("Nothing needs you", "No events today"), with a healthy dot if that's good news |
| Error loading a card | The card stays, its body says "Couldn't load · Retry" (quiet button), and the cause goes into the L4 log |
| Very long name | Wraps to two lines at most, then truncates. Ids truncate in the middle. Nothing pushes another column off. |
| Plurals | "1 event", "2 events" (`Intl.PluralRules`) |
| Time | Relative under 7 days ("22 min", "2 days"), absolute after ("3 Nov 2026"). 24-hour clock. |
| Irreversible action | A confirming sheet first (locks, garage, deletes, announcements) |
| Announcements and alerts | Never sent from a dashboard without a confirmation step |

## 3.10 Charts and data display

- Choose a chart by the question it answers:
  - a big number for "how much now"
  - a sparkline for "which way"
  - columns with NOW for "today so far and what's coming"
  - capsule bars for "this week"
  - a tick strip for "was it healthy all day"
  - an arc meter for "how full, and how close to the limit"
- **No pies, donuts, gauges with needles, 3D or radar charts.**
- Few gridlines (usually none), direct labels, and one note per chart at most.
- A chart's title or note states the finding, not the metric name alone.
- Units are always shown: kW for power, kWh for energy, °F, %, GPM, A.

## 3.11 Content and writing

- Sentence case. Plain words. Lead with what changed, then why.
- Name things fully and consistently: "Front door", "Pool pump", "Victron inverter/charger".
- Button labels are verbs for what happens: "Close", "Start return", "Open charger". Never "OK" or "Submit".
- Anomaly sentences follow this template: **"<Thing> is <how much> <worse> since <time>."** then **"<Cause with numbers>."**
- Numbers carry their unit and, where it helps, a comparison ("↑ 18% vs last Monday").

## 3.12 Accessibility

- Text contrast is at least 4.5:1 in both themes (table in §3.2). Icons and focus rings are at least 3:1.
- Every interactive element is reachable by keyboard and shows the focus ring.
- Rail buttons have `aria-label`, and the current screen has `aria-current="page"`.
- Segmented buttons use `aria-pressed`, switches use `role="switch"` with `aria-checked`, and invalid inputs use `aria-invalid`.
- Colour is never the only signal.
- Tap targets are at least 44 px.
- `prefers-reduced-motion` and `prefers-color-scheme` are honoured.

## 3.13 Platform notes

**Web apps** (Family Wishlist, Return Center, Scorekeeper):
- Load `standard.css` and build with its classes.
- Put the app's own layout in a small page stylesheet that uses only tokens.
- Don't copy colours as literal values; use the variables.

**Home Assistant:**
- Translate the tokens into an HA theme (`ground`, `surface`, `ink`, `accent`, status colours and the shadows), and apply components with the card stack already installed.
- Ask before adding card-mod, button-card or any custom card.
- The page header belongs to Home Assistant, so the phone collapsing header needs either a custom card with its own scroller or theme or card-mod styles. Ask first.
- Before-and-after renders come first for any dashboard change.

**Node-RED dashboards:** apply the tokens through the dashboard's theme and a template node stylesheet; the same component rules apply.

**Claude artifacts:** link `standard.css`, or inline its token block and the components a page uses.

## 3.14 QA checklist (run before calling any screen done)

- [ ] Desktop fits one screen with no scroll, including when an anomaly line appears. The phone has its own layout.
- [ ] Home is the hub; there's a rail, a breadcrumb and a route back to Home; no top tabs.
- [ ] The blur test shows three zones: neutral ground, neutral surfaces, and teal only where it's your turn.
- [ ] No more than three colour families on screen. No card or tile is filled with a system or data colour.
- [ ] Caution and fault colours appear only on what's actually wrong, and the whole card or line takes the tint.
- [ ] One hero number and at most one lit primary button per screen (plus the accent button inside Needs you).
- [ ] Depth comes only from the shadow tokens; no outlines, borders, gradients, glass or blur.
- [ ] Every margin, padding and gap is 4, 8, 16, 24, 32 or 48. Tap targets are at least 44 px.
- [ ] Nothing animates on load, refresh, live values or keyboard. Press feedback and tap-opened sheets only. Reduced motion is honoured.
- [ ] `tabular-nums` on numbers; mono for ids, times and units.
- [ ] Loading, stale, unavailable, unknown, zero, empty, error, long-name and plural cases all render cleanly.
- [ ] Contrast is checked in day and night.
- [ ] Every value comes from a real entity or source, or is marked as sample.
- [ ] Irreversible actions and announcements ask for confirmation first.

## 3.15 Paste-in prompt for agents

```text
HOME UI/UX STANDARD v3. Apply to every dashboard, screen or page you design or build for me (Home Assistant, Node-RED, web apps, artifacts). The full spec is UI-UX-Standard.md and the implementation is reference/standard.css. Use its tokens and classes; never hard-code colours.

PROCESS
1. Before changing an existing screen, show me a before-and-after render and wait for approval. Show a render before building a new one.
2. Use my real entities and data; never invent ids. Ask if something is missing.
3. Use the stack the project already has; ask before adding libraries, custom cards or card-mod.
4. Run the QA checklist (spec §3.14) before calling it done, and list anything you couldn't meet.

COLOUR (60 · 30 · 10)
- 60% ground #eef2f1 / night #0c0f0f. 30% surface #ffffff / #141818 and sunk #e3e8e8 / #0f1212. Ink #18161a / #efecef. Muted #625d64 / #a59fa6.
- 10% accent is teal and means "your turn" only: Needs you count, its first item (tint #dcf7f2 / #072a26) and that item's lit accent button (#007f73 with white text / night #4ac8ba with dark text), camera New tags, the badge on the Home rail icon. Badge teal #00a697 / #4ac8ba with #18161a text.
- Status only when something is wrong: caution #feecd1 / #efb146 / #734d00, fault #ffd7d0 / #e8282a / #8c0007. The whole affected card or line takes the tint. Healthy is a small #48a260 dot with muted text, never a filled pill.
- System colours (solar #f2c94c, battery #5fbfa9, load #9b87e0, grid #6f9be6, water #4fb3d1) are a data palette for multi-series charts only, never card, tile or icon fills.
- Never more than three colour families on screen. Never colour alone. No gradients, glass, blur, outlines or borders.

DEPTH (light, not lines)
- Raised (cards, on tiles): inset 0 1px 0 #ffffffcc, 0 1px 2px #18161a14, 0 6px 16px -8px #18161a29.
- Sunk (tracks, inputs, off tiles): inset 0 1px 2px #18161a1f.
- Lit primary button (one per screen, ink fill): inset 0 1px 0 #ffffff2e, inset 0 -2px 0 #00000059, 0 1px 2px #00000040, 0 8px 20px -8px #18161a8c. Pressed: translate 0 1px; inset 0 2px 4px #00000066.

TYPE AND SPACING
- Inter Tight for numbers and headings, Inter for text, JetBrains Mono for ids, times and units. Hero 88/300, metric 48/300, title 32/500, card title 15/600, body 14, label 12/500, value mono 13/500, meta mono 11. tabular-nums everywhere. Sentence case.
- Spacing only 4, 8, 16, 24, 32, 48: 8 inside a group, 16 card padding and gaps, 32 between sections and under titles. Tap targets 44px or more.

STRUCTURE
- Home is a hub (hero, Needs you, devices, climate, cameras). Left rail, no top tabs, breadcrumb and a way back to Home on every screen. Levels: L1 status on Home, L2 live screen, L3 controls per job, L4 tuning and diagnostics.
- Desktop never scrolls; when an anomaly line appears the chart row shrinks. Phone has its own layout: hero, Needs you, one 64px row per system; collapsing header with CSS scroll-driven animation (title shrinks over 0–64px, opaque compact bar slides in 64–112px), scroll listener only as a fallback.

COMPONENTS (classes in standard.css)
- One hero number per screen with a delta chip and one explanation line. Stat rows with ink sparklines. Column charts in ink with a NOW marker and faint future. Tick strips (24 hourly ticks). Capsule bars for a week. Arc meters with a threshold mark. Device tiles: off sunk, on raised with a solid ink icon, caution when "on" is the problem. Needs you queue with ↵ and Esc. Anomaly line: one sentence with cause and numbers, one action.

MOTION
- None on load, refresh, live values or keyboard. No count-ups, fades or shimmer. Press only: scale(0.97) at 160ms cubic-bezier(0.23,1,0.32,1); lit buttons flip their light instead. Tap-opened sheets may grow from scale(0.95) at 200ms. Honour prefers-reduced-motion.

DATA
- Render loading (reserved space), stale ("as of 06:12"), unavailable, unknown, zero, empty and error states. Truncate long ids in the middle. Correct plurals. Relative time under 7 days, absolute after. Confirm irreversible actions and announcements first.
```
