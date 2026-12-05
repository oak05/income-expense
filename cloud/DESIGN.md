# DESIGN.md — สมุดรายรับรายจ่าย, cloud app (v3, "passbook")

Single source of truth for `cloud/vercel/public/style.css`. Every component value comes from the custom
properties in `:root`; change a token there and here, never one component at a time.
(The local Python app in `app/static` still follows the v2 doc in the repo root `DESIGN.md`.)

Direction: a Thai bank passbook (สมุดบัญชี). A pale sage page, flat paper sheets with ruled heading lines,
ledger rows separated by hairlines, numbers printed large in tabular figures. One bold element per view:
the deep-green "cover" (`.hero`) with a fine security-print line pattern. Everything around it stays quiet:
no drop shadows on content, no decorative gradients.

## Color

| Token | Light | Dark | Use |
|---|---|---|---|
| `--color-bg` | `#EBF0EA` | `#0D1512` | page (sage) |
| `--color-surface` | `#FCFDFB` | `#131E1A` | paper sheets, bars, dialogs |
| `--color-surface-2` | `#F3F6F2` | `#18251F` | inputs, hover fills |
| `--color-surface-3` | `#E2E9E2` | `#213029` | segmented tracks, meters, skeletons |
| `--color-text` | `#142019` | `#E3ECE6` | ink |
| `--color-text-muted` | `#4B5A51` | `#A9BAB0` | labels (≥ 4.5:1) |
| `--color-text-subtle` | `#5B6A61` | `#8C9E93` | meta, hints (≥ 4.5:1 on paper) |
| `--color-border` | `#D6DFD6` | `#25352D` | rules between rows and sections |
| `--color-border-strong` | `#B2C0B4` | `#384B41` | input borders, heading rules |
| `--color-primary` | `#1B5B52` | `#74CDB7` | actions, focus, active nav, daily bars |
| `--color-primary-hover` | `#144840` | `#93DBC8` | |
| `--color-primary-contrast` | `#FFFFFF` | `#0D1512` | text on primary |
| `--color-primary-soft` | `#DCEAE4` | `#163A31` | active nav, selected chip |
| `--color-accent` | `#C98A1E` | `#E2AE52` | "near budget" meter, new-row stamp (non-text) |
| `--color-income` / `-soft` | `#187A3E` / `#DFF0E3` | `#72DB9B` / `#123222` | income amounts |
| `--color-expense` / `-soft` | `#B42F2F` / `#F7E3E0` | `#FF8F86` / `#3A1C1B` | over budget, negative, danger |
| `--color-warning` / `-soft` | `#835400` / `#FAEFD5` | `#EDC067` / `#33290F` | OCR flags, notices |
| `--color-hero` / `-2` | `#143D33` / `#1D5246` | `#163A30` / `#1F4C3F` | the cover |
| `--color-hero-text` / `-muted` | `#FFFFFF` / `#BCD5CA` | same | text on the cover |
| `--color-hero-good` / `-bad` | `#93E4B8` / `#FFAAA2` | same | meter, negative balance on the cover |

Rules: expense amounts use ink with "−"; income uses `--color-income` with "+". Red is only for
over-budget, negative balances, errors and destructive actions. Category colours (user data) appear only
as dots, icon tints and chart segments, never as text.

## Typography

One family: IBM Plex Sans Thai (bundled, offline; fallback Leelawadee UI / Noto Sans Thai). Plex Mono only
for raw OCR text. Numbers always `.num` (tabular figures). No uppercase or letter-spaced labels.

| Token | Size / line-height | Weight | Use |
|---|---|---|---|
| `--text-xs` | 12 / 1.5 | 500 | badges, meta |
| `--text-sm` | 14 / 1.55 | 400–500 | labels, secondary rows |
| `--text-base` | 16 / 1.6 | 400 | body, inputs |
| `--text-md` | 18 / 1.5 | 600 | sheet headings |
| `--text-lg` | 20 / 1.4 | 600 | dialog titles |
| `--text-xl` | 24 / 1.3 | 600 | stat values |
| `--text-2xl` | 30 / 1.2 | 600 | page title (desktop), amount input |
| `--text-3xl` | 44 / 1.1 | 600 | cover balance |

## Spacing

4px base: 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 · 48 · 64 (`--space-1` … `--space-16`).
Gutter 16 / 24 (≥768) / 32 (≥1280). Sheet padding 16 / 20 (≥768).

## Shape & depth

Radii by hierarchy, not one radius everywhere: `--radius-sm` 6 (inputs inside rows, thumbnails) ·
`--radius-md` 10 (buttons, inputs) · `--radius-lg` 14 (sheets) · `--radius-xl` 20 (cover, dialogs) · pill
(chips, segmented, switch). Content has no shadow: sheets are separated by the sage page and a 1px rule.
Shadows only for things that float: `--shadow-2` (FAB, menus, toast), `--shadow-3` (dialogs).

## Layout

- Breakpoints 640 · 768 · 1024 · 1280, mobile first. Content max 1120px.
- `< 1024`: top bar (logo · month · more) + bottom tab bar with centred FAB.
- `≥ 1024`: sidebar sits on the sage page (no panel), grouped: views · settings · your account
  (delete account is last, red, after a rule).
- Overview on desktop: cover (2fr) beside income and expense stacked (1fr), so no empty card space.
- Category breakdown shows the top 5; "ดูอีก N หมวด" reveals the rest.
- Transactions: filters on one horizontally scrolling line on phones; the month summary is one ruled
  strip, not four cards.
- Touch targets ≥ 44px.

## Components

- **Sheet** `.card`: paper, 1px rule, radius-lg, no shadow. `.card-head` is a ledger heading: a rule under it.
- **Cover** `.hero`: hero colours, fine diagonal security-print lines, balance in `--text-3xl`.
- **Ledger row** `.tx-row`: 36px round category-tinted icon, title, one-line meta that truncates as a whole,
  right-aligned amount. Rows ruled full width. Day header = passbook date line with the day-end balance.
- **Separators in meta** `.sep`: a short vertical rule (ledger column), not a dot.
- **Button** `.btn` primary / secondary / ghost / danger; 44px (`.btn-sm` 36); focus = 2px primary ring offset 2.
- **Input**: 44px, surface-2 fill, border-strong; focus = primary border + 3px primary-soft ring.
- **Segmented, chip, switch, dropzone, slip card, banner, toast**: as v2, re-tokenised.
- **Empty budget**: dashed outline "slot" instead of a full sheet, signalling something to set up.

## Motion

150ms hover, 220ms sheets/toast, 300ms meters; easing `cubic-bezier(.2,.8,.2,1)`. One entrance only (the
view fade). All off under `prefers-reduced-motion`.

## Voice

Thai, short, direct ("จดรายการ", "ยังไม่มีรายการ — เริ่มจดรายการแรกได้เลย"). No emoji as UI. Icons: one SVG
sprite (`/icons.svg`), 24 grid, 2px stroke, round caps. The logo is a passbook with ruled lines.
