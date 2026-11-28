# DSC 界面设计规范

The side panel and the options page share one stylesheet, `src/ui/theme.css`. This document covers its tokens and class vocabulary.

Design canvas (mockups): https://claude.ai/artifact/RUksryKqioV6HdxT5dkSVd
It has six artboards: the side panel 动态, 待审批, 聊天 (dark) and 文件 tabs, plus the options page sections 模型与API and 作息与激活. The link is private until it is shared from the page's Share menu.

## 1. Direction: "DeepSeek + Apple"

- Modelled on macOS/iOS system UI. Uses generous whitespace, grouped inset containers (iOS Settings), hairline separators, frosted bars, segmented controls and iOS switches.
- **One accent only**: DeepSeek blue `#4D6BFE`. Semantic colours (ok, warn, danger) appear only for status, never for decoration.
- **No coloured side stripes** (`border-left` accents) on cards, callouts, feed items or approvals. Kinds are told apart by a small monochrome glyph, a short label and a soft background tint.
- Calm and warm, like a companion app. The 动态 feed and tool calls still pack in a lot of information.
- Light and dark follow `prefers-color-scheme`. Every colour is a token on `:root`.

## 2. Colour tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `--accent` | `#4D6BFE` | `#6B84FF` | primary buttons, active nav, switches, links |
| `--accent-hover` | `#3F5DF5` | `#8297FF` | hover |
| `--accent-pressed` | `#3350E0` | `#5A75FB` | active / pressed |
| `--accent-soft` | `rgba(77,107,254,.10)` | `rgba(107,132,255,.16)` | tints (info callout, sent-message feed item, ghost hover) |
| `--accent-soft-2` | `rgba(77,107,254,.18)` | `rgba(107,132,255,.26)` | selection, stronger tint |
| `--bg` | `#F2F2F7` | `#000000` | window background (iOS grouped) |
| `--surface` | `#FFFFFF` | `#1C1C1E` | cards, lists, feed items, tiles |
| `--surface-2` | `#F7F7F9` | `#242426` | secondary surface (tool results, row hover) |
| `--fill` | `rgba(118,118,128,.12)` | `rgba(118,118,128,.24)` | inputs, default buttons, chips, segmented track |
| `--fill-2` | `rgba(118,118,128,.20)` | `rgba(118,118,128,.36)` | hover fills, switch off |
| `--separator` | `rgba(60,60,67,.16)` | `rgba(84,84,88,.55)` | 0.5px hairlines |
| `--glass` | `rgba(249,249,251,.78)` | `rgba(28,28,30,.72)` | frosted topbar / footer / composer / toast (+ `backdrop-filter: saturate(180%) blur(20px)`) |
| `--text` | `#1C1C1E` | `#F5F5F7` | primary text |
| `--text-2` | `#48484E` | `#C7C7CC` | secondary text, thoughts |
| `--muted` | `#6E6E73` | `#98989F` | meta, hints, section headers (passes 4.5:1 on surface) |
| `--ok` / `--ok-soft` | `#248A3D` / green 13% | `#30D158` / green 16% | ok badge |
| `--warn` / `--warn-soft` | `#B25000` / orange 13% | `#FFB340` / orange 16% | warn badge, guard feed item, warn callout |
| `--danger` / `--danger-soft` | `#D70015` / red 10% | `#FF6961` / red 16% | errors, destructive buttons |
| `--dot-ok/warn/danger/idle` | `#34C759 #FF9F0A #FF3B30 #AEAEB2` | `#30D158 #FF9F0A #FF453A #636366` | status dots, tab count bubble |
| `--bubble-agent` | `#E9E9EB` | `#2C2C2E` | agent chat bubble |

The `--ok`, `--warn` and `--danger` values are dark enough to use as text. The `--dot-*` values are the bright iOS system colours and are only for small filled marks.

## 3. Typography

Font stack: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", …`. Mono: `ui-monospace, "SF Mono", Menlo, Consolas`. No web fonts.

| Token | Size | Use (weight) |
|---|---|---|
| `--fs-2xl` | 28px | `.page-title` (700, −0.022em) |
| `--fs-xl` | 22px | stat values in cards (700) |
| `--fs-lg` | 17px | large headings |
| `--fs-md` | 15px | topbar name (600), `.field-inline` labels (400), chat bubbles, approval titles (600) |
| `--fs-base` | 13px | body, buttons (500), tabs (500 / active 600), section headers (500, muted) |
| `--fs-sm` | 12px | hints, code, chips, file names |
| `--fs-xs` | 11px | feed meta, badges (600), stat labels |

Hierarchy comes from weight and colour (text → text-2 → muted) more than from size.

## 4. Spacing, radius, elevation

- Spacing is on a 4px grid: `--sp-1…--sp-10` = 4, 8, 12, 16, 20, 24, 32, 40.
- Radius:
  - `--r-xs` 6: small buttons
  - `--r-sm` 8: inputs, buttons, nav items, code
  - `--r-md` 10: feed items, callouts, tiles
  - `--r-lg` 14: cards, lists, approvals
  - `--r-xl` 18: chat bubbles, composer
  - `--r-full`: chips, badges, icon buttons
- Elevation:
  - `--shadow-1` is a near-invisible lift for cards, lists, feed items and tiles.
  - `--shadow-2` is for approval cards, hovered or selected tiles, and the toast.
  - Dark mode replaces shadows with a 0.5px white ring.
- Hairlines are 0.5px (`--hairline`). Separators in lists and week rows are inset from the left, as in iOS.

## 5. Component notes

- **Side panel** (`.app.app-sidepanel`) is a full-height flex column: `.topbar` → `.tabs` → `.scroll` (content) → optional `.composer` → `.footer`. The topbar, footer and composer are frosted.
  - Header: `.avatar` (can hold a `.status-dot` for the overlay ring) + `.topbar-title` (first child = name, second = status line with dot and next wake time) + `.btn.sm.primary` 立即唤醒 + `.btn.sm.icon` pause/resume.
- **Tabs** are an iOS segmented control. Use `.tab.active` for the selected segment and `.tab .count` for the red pending bubble on 待审批. The tabs are 动态 / 聊天 / 待审批 / 记忆 / 文件.
- **Options page** (`.app.app-options`) is a grid of `.nav` (macOS source list; the active item is accent-filled with white text) and `.main > .page`. A `.topbar` placed directly inside spans both columns and loses its glass.
- **Grouped sections**: `.section > .section-title` (small muted header, inset 16px) + `.card` (rounded white container). Inside a card, stacked `.field` or iOS rows `.field-inline` (label and hint left, control right, 44px min height, hairline between rows). `details.advanced` is a disclosure row inside the card: accent label with a chevron on the right.
- **Inputs** are filled (no border) and turn white with a blue focus ring. `.number` is right-aligned and 96px wide. `.textarea.lg` is the persona editor.
- **Buttons**:
  - default: gray fill
  - `.primary`: accent fill
  - `.ghost`: accent text, used like an iOS plain button
  - `.danger`: red text on a red tint
  - `.danger.solid`: red fill
  - `.icon`: round
  - `.sm`: compact
- **Callouts** are soft-tinted rounded boxes with a leading inline `<svg>` that picks up the kind colour. Use the warn callout for "仅支持具备视觉能力的模型（deepseek-flash）".
- **Feed**: `.feed-item.{thought|tool|result|message|error|guard|system}`.
  - A monochrome glyph is drawn automatically before `.feed-meta` with a CSS mask: sparkle, wrench, return arrow, paper plane, alert circle, shield.
  - Put the kind label in `<b>` and the time in `<time>`, which right-aligns.
  - Thought items are untinted secondary text. Result items are gray. Message items have an accent tint. Guard items have an orange tint and error items a red tint. System items are a centred muted line.
  - Wrap tool results in `details.collapse`. `.thumb` is for screenshots.
- **Chat** is iMessage-like: `.bubble.me` (accent, right), `.bubble.agent` (gray, left), and `.small` inside a bubble for the time. `.composer` holds a pill textarea and a round send `.btn.primary.icon`.
- **Approvals**: an `.approval-card` holds a row of badges (risk + domain), an `h4` summary, `pre.code` args, and a `.callout` with the reviewer's reason. `.approval-actions` holds 允许 (primary), 拒绝 (danger) and 总是允许 (ghost). Risk is shown by the badge and callout colour, never by a stripe.
- **Memory / KB lists**: `.list > .list-item` is an inset grouped list with indented hairlines. Put a `.badge` in each row for the memory type.
- **Files** (agent's own storage):
  - `.file-grid` is an auto-fill grid with 108px minimum tiles (3 columns at 400px).
  - `.file-tile` (a `<button>`) contains `.preview` (1:1, or `.preview.wide` for 4:3; holds an `img` or `video` set to `object-fit: cover`), then `.name` and `.meta`.
  - `.preview .tag` is a frosted overlay (video duration, kind). `.preview .excerpt` previews a text file.
  - `.file-tile.selected` adds an accent ring and a check badge.
- **Schedule**: `.week-grid` children are rows laid out as day (`.week-day`), ranges, and an add button. Each range is a `.time-range` (time input "至" time input, then an × `.btn.ghost.icon.sm`).
- **Misc**:
  - `.chips > .chip` with a `.x` remove button, and an optional `.input` at the end for adding a domain.
  - `.kv` is a dt/dd grid.
  - `.stat` contains `.stat-value` and `.stat-label`.
  - `.empty` is a centred placeholder: icon + `strong` + text.
  - `.toast` is a frosted pill fixed near the bottom.

## 6. Iconography

- Use inline SVG only. Draw strokes with `stroke="currentColor"` on a 24×24 viewBox, at stroke-width 1.6–2 with round caps and joins. Size icons at 16px in buttons and nav, 18px in callouts and 28–44px in empty states and file previews.
- No emoji and no icon fonts. Glyphs are monochrome and inherit the text or kind colour. The accent colour is reserved for interactive or "agent acting" glyphs (tool, message).
- Suggested set: bolt (唤醒), pause/play, gear, send arrow, search, shield (审核), alert triangle/circle, info circle, sparkle (思考), wrench (工具), paper plane (发送), file / image / film (文件), × (remove), check.

## 7. Class additions beyond the base contract

These classes are in `theme.css` in addition to the agreed list:

- `.textarea.lg`
- `.btn.danger.solid`
- `.toast.danger`
- `.section-hint`
- `.week-day`
- `.feed-meta b|strong` and `time` styling
- `.file-tile .name`, `.file-tile .meta`, `.file-tile .preview.wide`, `.file-tile .preview .tag`, `.file-tile .preview .excerpt`
- `.avatar > .status-dot` (overlay)

Tokens are also available for custom components.
