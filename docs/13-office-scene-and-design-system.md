# 13 — Office scene and design system

Scope: the visual layer of Munder Difflin 0.6.0 — the CSS/TS design tokens, themes, component primitives, icons and logos, and the Pixi.js "office floor" scene (map, characters, behaviours, performance handling), plus an asset and IP inventory.

Conventions used here:

- Paths are relative to the repo root. `design/` = `src/renderer/src/design/`, `scene/` = `src/renderer/src/scene/office/`, `components/` = `src/renderer/src/components/`, `assets/` = `src/renderer/src/assets/`.
- `file:line` references are to the 0.6.0 tree. Line numbers for the largest files (`OfficeFloor.tsx`, `Character.ts`, `portraitArt.ts`) are accurate to within a few lines.
- "Unverified" marks anything not confirmed by reading code or data.
- Nothing in this document was checked by running the app. Behaviour is described from source, the map JSON, the tests' names, and one screenshot (`docs/screenshots/classic/floor.png`).

---

## 1. Summary of what exists

| Area | What it is | Size |
|---|---|---|
| Tokens | CSS custom properties `--cth-*` in `design/tokens.css`, hand-mirrored numerically in `design/tokens.ts` for Pixi | 204 + 91 lines |
| Themes | `light` (default) and `dark`, via `data-cth-theme` on `<html>` | `design/theme.ts` 74 lines |
| Season | `none` (default) and `halloween`, via `data-cth-season` | `design/season.ts`, `season.css` |
| Skin | A third axis `data-cth-skin` (`office` / `professional`) that CSS selects on but nothing in this repo ever sets | see 2.9 |
| Primitives | `PixelPanel`, `PixelButton`, `PixelBadge`, `Icon`, `RoleGlyph`, `SpritePortrait`, `ProviderLogo`, `CharacterPicker` | 78–180 lines each |
| Scene | One Pixi v8 application in one React component, `scene/OfficeFloor.tsx` (2002 lines), plus ~20 helper modules | 7482 lines in `scene/office/` |
| Map | One Tiled JSON map, `assets/maps/office.tmj`, 34 x 22 tiles of 16 px | 14 KB |
| Characters | No sprite images. Every character is painted procedurally from a recipe into an 18 x 32 px buffer | `portraitArt.ts` 956 lines |

There is exactly one floor and one scene theme. There is no "classic" theme in code; `classic` appears only as a screenshot folder name (`docs/screenshots/classic/`) and, by inference, as the name of this edition of the product (unverified).

---

## 2. Design system

### 2.1 Sources of truth and which document is current

Three design documents exist and they disagree with the code:

| Document | Status |
|---|---|
| `DESIGN.md` (repo root, 720 lines) | Describes the app. **Substantially stale.** See 2.10 for the list of mismatches. Do not rebuild from it. |
| `docs/DESIGN.md` (282 lines) | Describes the marketing site (`docs/index.html`), not the app. Out of scope except that it states the product is an "*Office* parody" (line 12) and that the site's look is "intentionally close to cubicle.run" (line 275). |
| `docs/pam-tokens.css` (326 lines) | Token values for a "Professional skin" keyed on `:root[data-cth-skin='professional']`. Not imported by the app. References `DESIGN-PROFESSIONAL.md` and `CONSUMING.md`, neither of which is in the repo. |

The real source of truth is `design/tokens.css`. `design/tokens.ts` is a hand-kept partial mirror ("Any change here must also update tokens.css"). `test/bundled-fonts.test.cjs:103` has a test named "tokens.css and tokens.ts do not drift apart"; what it actually compares was not read (unverified), and the drift listed in 2.8 exists regardless.

### 2.2 Colour tokens — light (`:root`, `design/tokens.css:4-43`)

Surfaces and ink:

| Token | Hex | Used for |
|---|---|---|
| `--cth-cream-50` | `#FFFDF5` | dialog fill, lightest surface |
| `--cth-cream-100` | `#FFF8E7` | default panel fill, body background |
| `--cth-cream-200` | `#F4E9C7` | inset fill, hover fill, scrollbar track |
| `--cth-cream-300` | `#E8D9A0` | disabled fill |
| `--cth-paper-100` | `#FCFAF0` | terminal background |
| `--cth-paper-200` | `#F0EAD2` | subtle panel variant |
| `--cth-ink-900` | `#1A1320` | text, primary button fill, floor canvas background |
| `--cth-ink-700` | `#3D2E4A` | secondary text, scrollbar thumb, input focus ring |
| `--cth-ink-500` | `#6B5878` | tertiary text, dialog border |
| `--cth-ink-300` | `#A899B5` | default 1 px borders, focus outline |
| `--cth-ink-100` | `#D9CFE0` | inset borders, input border |

Accents (`tokens.css:22-27`, commented as a "v0.3.4 recalibration"; the earlier saturated values `#FFD93D`, `#FF6B6B` etc. survive only in root `DESIGN.md` and in hard-coded Pixi colours):

| Name | Base | Light |
|---|---|---|
| coral | `#D96A62` | `#F3D3CD` |
| mint | `#5CA97A` | `#D2E7DA` |
| sky | `#4F9FAF` | `#CFE5E9` |
| lemon | `#DCAB3C` | `#F3E4BC` |
| lilac | `#9482D3` | `#E0DAF2` |
| peach | `#D99168` | `#F3DACA` |

Status (`tokens.css:30-43`):

| Token | Value |
|---|---|
| `--cth-status-idle` | `#A199AB` |
| `--cth-status-sleeping` | `var(--cth-status-idle)` |
| `--cth-status-sleeping-tint` | `var(--cth-status-idle-tint)` — **the referenced token is never defined** |
| `--cth-status-thinking` | `#4F9FAF` |
| `--cth-status-working` | `#DCAB3C` |
| `--cth-status-waiting` | `#6D87D6` |
| `--cth-status-blocked` | `#D96A62` |
| `--cth-status-success` | `#5CA97A` |
| `--cth-status-ghost` | `#D9D3DE` |
| `--cth-status-compacting` | `#8F7CC7` |
| `--cth-status-looping` | `#D6903F` |
| `--cth-status-typing` | `#C89838` |

Semantic accent (`tokens.css:113-121`): `--cth-on-accent: #1A1320`; `--cth-accent` = lemon; `--cth-accent-hover` = `color-mix` lemon 80% with white; `--cth-accent-text` = lemon 55% with ink-900; `--cth-accent-soft` = lemon 20% with cream-50; `--cth-accent-ink`.

### 2.3 Colour tokens — dark (`:root[data-cth-theme='dark']`, `tokens.css:154-204`)

| Token | Hex |
|---|---|
| cream-50 / 100 / 200 / 300 | `#17171B` / `#1D1D22` / `#26262C` / `#313139` |
| paper-100 / 200 | `#1A1A1F` / `#222229` |
| ink-900 / 700 / 500 / 300 / 100 | `#DEDBD6` / `#B3B0AC` / `#96919F` / `#787684` / `#3E3D46` |
| coral / mint / sky / lemon / lilac / peach | `#E08C82` / `#74C096` / `#6FB3C4` / `#CFAA57` / `#A896E3` / `#DFA57F` |
| -light variants (same order) | `#3B2724` / `#1E3227` / `#1F3238` / `#332C1D` / `#2B2740` / `#352822` |
| status idle / thinking / working / waiting / blocked | `#6F6C77` / `#64ACBB` / `#D8B052` / `#8095DC` / `#DF8078` |
| status success / ghost / compacting / looping / typing | `#6FB88B` / `#6C6A76` / `#9D8BD2` / `#D69A55` / `#CBA24A` |
| `--cth-shadow-hard` | `4px 4px 0 rgba(0,0,0,0.45)` |

Dark mode works by inverting the meaning of the names: "cream" becomes near-black and "ink" becomes near-white. Token names therefore describe roles only by convention. ink-300 in dark is chosen so borders reach 3:1 contrast (comment in file).

### 2.4 Typography

Fonts (`tokens.css:61-63`, `design/fonts.css`):

| Role | Token | Stack head | File | Licence |
|---|---|---|---|---|
| Display | `--cth-font-display` | "Press Start 2P" + CJK/Arabic system faces, monospace | `assets/fonts/press-start-2p-latin-400.woff2` (4704 B, weight 400) | SIL OFL 1.1, (c) 2012 Cody "CodeMan38" Boisclair |
| UI | `--cth-font-ui` | "Inter" + system faces | `assets/fonts/inter-latin-var.woff2` (48432 B, variable 400–700) | SIL OFL 1.1, (c) 2016 The Inter Project Authors |
| Mono | `--cth-font-mono` | "JetBrains Mono" + system faces | `assets/fonts/jetbrains-mono-latin-var.woff2` (31340 B, variable 400–700) | SIL OFL 1.1, (c) 2020 The JetBrains Mono Project Authors |

`--cth-font-figures` aliases the mono stack (`tokens.css:80`). Licence text and attributions ship in `assets/fonts/LICENSE.txt` (a test asserts this, `test/bundled-fonts.test.cjs:40`). Fonts are self-hosted, latin subset only, `font-display: swap`; the stated reason is that Google Fonts is blocked in mainland China, and the CSP forbids the Google hosts (`test/bundled-fonts.test.cjs:64`). No CJK or Arabic face is bundled; system fallbacks are named in the stacks. A base64 copy of Inter and JetBrains Mono lives in `src/shared/dropFonts.ts` for a sandboxed iframe (generated by `scripts/gen-drop-fonts.mjs`).

Type scale (`tokens.css:84-100`), px:

| Token | Size | Line height |
|---|---|---|
| display-lg / md / sm | 16 / 12 / 8 | 24 / 20 / 12 |
| body-lg / md / sm | 16 / 14 / 13 | 24 / 20 / 18 |
| mono-md / sm | 14 / 13 | 20 (one value) |

Pixi text does not use these fonts. Name tags and thought bubbles use the generic CSS family `monospace` (`scene/Character.ts`, `scene/ThoughtBubble.ts`), so the on-canvas font depends on the OS.

### 2.5 Spacing, borders, shadows, radius

- Spacing (`tokens.css:46-54`): `--cth-space-0..8` = 0, 4, 8, 12, 16, 24, 32, 48, 64 px.
- Borders are 1 px inset box-shadows, not CSS `border` (`tokens.css:108,123-125`): `inset 0 0 0 1px` in ink-300 (default panel), ink-100 (inset), ink-300 (terminal), ink-500 (dialog).
- Shadow: one token, `--cth-shadow-hard: 3px 3px 0 rgba(26,19,32,0.14)` light, `4px 4px 0 rgba(0,0,0,0.45)` dark. No blur anywhere.
- Radius: **no radius tokens are defined.** `--cth-radius-sm/md/lg/pill` are read with fallbacks (2 px, 999 px) in `design/global.css` and `components/RoleGlyph.tsx`. Effective radius is 0 on primitives and 2 px where the fallback applies.
- `--cth-surface-active` and `--cth-accent-line` are defined only inside `season.css` rules that never match (see 2.9), so they are undefined everywhere in practice.

### 2.6 Motion

There are no motion tokens. Values are literals:

| Where | Value |
|---|---|
| Tooltip `.cth-tip` | opacity 90 ms ease-out, 400 ms delay (`global.css:145-181`) |
| `.cth-settings-btn` hover | 80 ms `steps(2)`; lemon fill, `2px 2px 0` ink-900 shadow, `translate(-1px,-1px)` (`global.css:185-194`) |
| `cth-blink`, `cth-pulse` keyframes | step-based (`global.css:197-204`) |
| `PixelButton` press | `translateY(1px)`, no transition |
| Reduced motion | `prefers-reduced-motion: reduce` disables all animation and transition globally (`global.css:207-209`) |
| Season kit | FLAME 240 ms, BOO 1200 ms, KEYCAP 200 ms, SETTLE 200 ms, STRAND 700 ms, PEEK 300 ms, press scale 0.96 (`components/season/kitPlan.ts`) |

Scene motion constants are in section 4.

### 2.7 Global CSS behaviours worth keeping (`design/global.css`)

- `color-scheme: light` on `:root`, `dark` under the dark theme (lines 10, 17). Workaround: without it the text caret rendered white on light surfaces.
- Body background: cream-100 plus a 45-degree repeating gradient of `rgba(232,217,160,0.20)`, 1 px every 6 px (37-42). The rgba is hard-coded and does not change in dark mode.
- `canvas, img, svg { image-rendering: pixelated }` (77). This applies to every image and SVG in the app, including brand logos.
- Custom SVG I-beam cursor (61).
- Focus ring: 1 px ink-300, offset 2 px (80-83). `.cth-input`: inset 1 px ink-100, focus 2 px ink-700 (96-98).
- Scrollbars 12 px, track cream-200, thumb ink-700 (101-110).
- `.cth-app-overlay` z-index 900. Halloween layer z-index 40.
- xterm ligatures off; RTL rules; `.cth-md-preview` markdown styles.

### 2.8 `design/tokens.ts` (the Pixi mirror) and its drift

- Contains light values only. There are no dark values, so the Pixi scene cannot theme.
- `colors.status` lacks `waiting`, `compacting`, `looping`, `typing`.
- Adds `colors.world` (grassLight `0xd4eab0`, grassDark `0xb5d589`, woodLight `0xe5c896`, woodDark `0xc9a66b`, path `0xe8d8b0`, wall `0x8b6f47`). These describe a code-drawn floor that no longer exists; the floor is a tile map.
- `tileSize = 32` (`tokens.ts:65`, comment "world is built from 32x32 tiles"). **Stale: the map uses 16 px tiles.**
- Exports `AccentColorName`, `accentByName`, `accentLightByName`, `hex()`.

### 2.9 Themes, season, and the missing skin axis

**Theme** (`design/theme.ts`): `AppTheme = 'light' | 'dark'`, default light, persisted in localStorage `cth.theme` (legacy key `cth.ptyTheme` migrated), stamped on `document.documentElement.dataset.cthTheme`. API: `setAppTheme`, `toggleAppTheme`, `adoptAppTheme` (a detached window follows via the `storage` event without writing back), `useAppTheme` (`useSyncExternalStore`). There is no "system" option.

**Season** (`design/season.ts`): `Season = 'halloween' | 'none'`, default `'none'` since 0.5.8, localStorage `cth.season.v2`, also persisted as `config.seasonalTheme`, stamped as `data-cth-season`.

**Skin**: `design/season.css` writes all of its rules under `[data-cth-season='halloween'][data-cth-skin='professional']` (overrides accent tokens: light accent `#F59A3C`, hover `#FFB067`, accent-ink `#1E1208`, accent-text `#A4520A`, accent-soft `#FDE9D3`, accent-line `#F2BD86`, surface-active `#FCEDDB`, cream-50 `#F7F1E8`; dark accent `#FF9F45`) and `[data-cth-skin='office']` (defines `--cth-season-glow rgba(245,154,60,0.45)`, `-ink #2B2238`, `-purple #7B4FB0`, `-bat #2B2238` (dark `#9A7AC6`), `-ghost #FBF8FF`, `-flame #FFE08A`, `-orange #F59A3C`, `-orange-hi #FFB067`, `-orange-sh #A4520A`).

A grep of `src/` finds `cth-skin` only in `season.css` and one comment in `components/ReleaseDrop.tsx`. No code sets `data-cth-skin`. Consequence: **none of the season.css rules can match, and every `--cth-season-*` variable used by the Halloween DOM pieces is undefined.** Whether the pieces carry their own fallbacks was not checked piece by piece (unverified); the Pixi Halloween decor is unaffected because it hard-codes its colours. The likely history is that this repo is the "office"/classic edition split from a codebase that also had a "professional" skin (unverified).

**Derived themes for embedded surfaces** (`design/surfaceTheme.ts`): `readTokens()` reads resolved tokens with `getComputedStyle` and maps them for xterm, Monaco and CodeMirror (background paper-100, foreground ink-900, selection cream-200, border ink-300, dim ink-500, gutter cream-100, line highlight cream-200, cursor coral). ANSI colours are literal tables `OFFICE_LIGHT` / `OFFICE_DARK` (lines 73-89), not tokens. Special case: for the Grok engine in light mode `brightWhite` is set to the background (109-113) — a workaround for that CLI's output.

**Window chrome** (`design/windowChrome.ts`): on non-macOS the app draws its own frame; `.cth-window-bar` elements are measured and the Windows/Linux titlebar overlay colour is synced through `window.cth.windowChrome.setControls({color, symbolColor, height})` with height clamped 24–64, re-run by a `MutationObserver` on the theme and season attributes.

### 2.10 Root `DESIGN.md` versus code

| Topic | `DESIGN.md` says | Code does |
|---|---|---|
| Panel border | three-layer 5 px SNES border (6.1) | single 1 px inset ring; triple ring only on `active` with an accent |
| Accent hexes | `#FF6B6B`, `#FFD93D`, ... (3.3) | recalibrated values in 2.2 |
| Fonts | Press Start 2P, Pixelify Sans, VT323 from Google Fonts (4) | Press Start 2P, Inter, JetBrains Mono, self-hosted |
| Body sizes | 18 / 16 / 14 | 16 / 14 / 13 |
| Weight | "never bold" | variable fonts 400–700 are used |
| Shadow | 4/4 at 25% | 3/3 at 14% (light) |
| Dark mode | "not in v1" (18) | shipped |
| Tile grid | 32 px | 16 px |
| Sprite | 24 x 24, 4 colours, 8 fps, 80 px/s, A* | 18 x 32, shaded ramps, speed 48 px/s, BFS |
| Stations, room labels, mailbox, carried tokens | specified (8.8, 9) | not implemented; agents sit at desks and a thought bubble carries a one-character tool icon |
| Archetypes scientist/wizard/... | specified (8.4) | replaced by The Office cast |
| Copy rule "no emojis" (14) | | board thoughts in the scene contain emoji |
| Token file paths | `src/renderer/design/` | `src/renderer/src/design/` |
| Component list | AgentCard, CommandBar, Toast, ConfigDrawer, Modal... | owned by other docs; only the primitives in section 3 are in scope here |

---

## 3. Component primitives

All primitives style themselves with inline `style` objects reading `var(--cth-*)`. Hover and pressed states are React state, not CSS pseudo-classes.

### 3.1 Pixel-panel construction technique (`components/PixelPanel.tsx`, 78 lines)

A panel is one `div` with a flat background and a 1 px inset box-shadow. There is no nine-slice image, no border image, no SVG and no radius.

Props: `variant` (`default | inset | active | terminal | dialog`), `title`, `accent`, `children`, `style`, `className`, `noPadding`.

| Variant | Fill | Border shadow |
|---|---|---|
| default | cream-100 | `inset 0 0 0 1px` ink-300 |
| inset | cream-200 | 1 px ink-100 |
| active | cream-100 | with `accent`: `inset 0 0 0 1px ink-100, inset 0 0 0 3px <accent>, inset 0 0 0 5px ink-900` |
| terminal | paper-100 | 1 px ink-300 |
| dialog | cream-50 | 1 px ink-500 |

Padding is `--cth-space-3` (12 px) unless `noPadding`. The optional title bar uses the display font at 12 px, sits on the accent colour or cream-200, has a bottom rule `inset 0 -1px 0 ink-900`, and escapes the padding with a hard-coded `-12px` margin (breaks if padding changes).

### 3.2 `PixelButton.tsx` (149 lines)

| Variant | Fill | Hover | Text | Border |
|---|---|---|---|---|
| primary | ink-900 | ink-700 | cream-50 | — |
| secondary | cream-100 | cream-200 | ink-900 | ink-300 |
| ghost | transparent | cream-200 | ink | — |
| destructive | coral | coral-light | — | ink-500 |

Sizes: `sm` 24 px, `md` 32 px, `lg` 40 px high; horizontal padding 8 / 12 / 16. Disabled: cream-300 fill, ink-500 text. Shadow `inset 0 0 0 1px <border>, 0 1px 0 <shadow>`; pressed moves 1 px down. Other props: `fullWidth`, `title`, `dataAttrs`, `icon`.

Gaps: no `type` attribute (defaults to `submit` inside a form), no ARIA props, no own focus style (relies on the global outline), hover tracked in JS so it sticks on touch and re-renders on every pointer enter/leave.

### 3.3 `PixelBadge.tsx` (89 lines)

`StatusKind = idle | thinking | working | waiting | blocked | success | ghost | compacting | looping | typing | sleeping`. Renders an 8 x 8 square dot plus a label with a 1 px inset ring in the status colour. Labels come from i18n keys `badge.*`, except `sleeping`, which is the literal string `'Sleeping'`.

### 3.4 `Icon.tsx` (180 lines)

24 icons, each an SVG path string on a 16 x 16 grid: `gear, plus, x, check, arrow-right, pause, play, bell, folder, terminal, code, web, mcp, sparkle, expand, minimize, clock, mic, ledger, info, sidebar, image, edit, git`. Rendered with `shapeRendering="crispEdges"`, `fill="currentColor"`, `fill-rule: evenodd`. `size` is an integer multiplier of 16. A second "accent" path exists in the data model but only `image` supplies one, so `accentColor` is effectively unused. Icons are original to the project as far as the code shows (no attribution comment; unverified).

### 3.5 `RoleGlyph.tsx` (172 lines) and `assets/glyphs.svg`

`glyphs.svg` (7491 B) is a sprite with symbol ids `g-orchestrator, g-engineering, g-design, g-metrics, g-finance, g-growth, g-community, g-unassigned, g-generic, g-correspondence` and `n-new, n-dashboard, n-inbox, n-check, n-alert`. It is imported `?raw` and injected inline once by `GlyphSprite` (mounted in `App.tsx:32`). Workaround: `<use href="file.svg#id">` across files does not resolve under `file://` in the packaged app. `roleGlyphFor(description, isGod, character)` picks a glyph by regex over the agent description and a `ROLE_BY_CHARACTER` table. `RoleGlyph` props: `role, box = 28, tile, status, haloColor`. Only `GlyphSprite` is imported outside the file; whether `RoleGlyph` itself is rendered anywhere is unverified (grep found no other importer). The file cites "DESIGN-PROFESSIONAL.md section 9", which is not in the repo.

### 3.6 `SpritePortrait.tsx` (101 lines)

A `<canvas>` that paints an 18 x 28 portrait. Props: `character, scale = 2, size, background`. `portraitArt` is loaded with a dynamic import. Scale is snapped to an integer; when the requested size is below native height (28) it paints at 2x and downsamples with smoothing. Repaints when the season or the custom-avatar registry changes.

### 3.7 `CharacterPicker.tsx` (152 lines)

Three groups: built-in cast (15), custom avatars, and presets (`PRESET_COUNT = 24`, collapsed by default). Props: `value, onPick, accent, scale = 2, avatars`.

### 3.8 `ProviderLogo.tsx` (88 lines) and logo assets

Inline 24 x 24 single-path brand marks taken from Simple Icons for `gemini`, `claude`, `codex` (OpenAI mark), `antigravity` (reuses the Gemini mark), `qwen`, `copilot`; fallback is a `>_` glyph. Exports `hasBrandMark`.

Logo files:

| File | Used by |
|---|---|
| `assets/logos/slack.png`, `openai.png`, `monday.png` (128 x 128) | `components/integrations/ServiceLogo.tsx:23-25` |
| `assets/logos/limits/claude-code-logo-slate.svg`, `-ivory.svg`, `claude-code-spark.svg`, `antigravity-icon-full-color.svg`, `opencode-logo-light-square.svg`, `-dark-square.svg`, `openai-blossom.svg`, `grok-mark.svg` | `components/limits/LimitsLogo.tsx:10-16` |

App mark: generated by `tools/make-logo.cjs` (362 lines) from the `michael` scene sprite on a brand-yellow tile `#F1B53D` with an ink `[26,19,32]` or warm `[110,75,12]` border, corner radius 144/800 and stroke 26/800 of the tile. It writes `docs/logo.svg` (declared source of truth), `docs/logo.png` (512), `docs/logo-light.png`, `docs/favicon-32.png`, `docs/apple-touch-icon.png`, `build/icon.svg`, `build/icon.png` (1024), `build/icon.ico`, `build/icon.icns`. The app icon is therefore a likeness of the character named Michael (see section 7).

### 3.9 Sleep and season DOM components

- `SleepOverlay.tsx` (68 lines): DOM overlay on a sleeping agent's terminal, never for the god agent; Wake button calls `window.cth.wakeAgent(id)`; strings under `pro.agentSleep.*`.
- `HalloweenLayer.tsx` + `halloween.css`: fixed layer, z-index 40, `pointer-events: none`, three CSS bats on 26 s / 26 s / 31 s loops that cross during the first 16% of the loop; paused under `:root[data-cth-window='hidden']`; removed for reduced motion.
- `components/season/`: `Kit.tsx` (candle flame on the Send button, "Boo" copied ghost, keycap and settle effects, web tick), `kitPlan.ts`, `seasonCornerPlan.ts` (pumpkin mood surprised/awake/dozing/out from agent status; candle glow 1 to 0.35 with context fill; web 56 px growing to 84 px; spider linger 700 ms; glow change at most once per 1000 ms), `seasonEvents.ts`, `windowHidden.ts`, `pieces/` (Candle, Grave, WebStrands, Ghost, Night, SeasonCorner). `Ghost.tsx`, `Night.tsx`, `SeasonCorner.tsx` and `seasonCorner.css` were only skimmed.

---

## 4. Office scene

### 4.1 Module map

| File (`scene/office/`) | Lines | Role |
|---|---|---|
| `OfficeFloor.tsx` | 2002 | React component; one `useEffect` builds the whole scene and owns all behaviour directors |
| `Character.ts` | 992 | One agent on the floor: movement, sitting, glyphs, glow, cup, confetti, name tag |
| `CharacterSprite.ts` | 144 | Animated sprite wrapper, frame layout, seated crop |
| `portraitArt.ts` | 956 | Procedural painter for portraits and scene frames |
| `costumes.ts` | 500 | Halloween costumes |
| `cast.ts` | 84 | Buffers to Pixi textures, cache |
| `castRoster.ts` | 112 | The 15 built-in characters |
| `avatarRegistry.ts` | 50 | Custom avatar list with subscribe |
| `themeRegistry.ts` | 201 | `OFFICE_THEME`: tilesets, seat names, anchors, errand spots, palette |
| `themeLoader.ts` | 29 | `resolveThemeMap`, `themeTilesetUrls` |
| `TiledMapRenderer.ts` | 261 | Tiled JSON to Pixi sprites, walkability, spawn points, zones |
| `pathfinding.ts` | 122 | BFS and `advanceAlongPath` |
| `Camera.ts` / `easing.ts` | 155 | Fit, clamp, nudge, time-scaled lerp |
| `framing.ts` / `FloorEdge.tsx` | 40 / 35 | Art box constants and the DOM frame |
| `floorPause.ts` | 71 | Pause rules, 30 fps cap |
| `glRecovery.ts` | 157 | WebGL context-loss and init-failure policy |
| `DeskScreen.ts` | 85 | Lit monitor overlay |
| `ThoughtBubble.ts` | 283 | Speech/thought cloud |
| `ToolBubble.ts` | 220 | Only `toolIcon()` is used; the `ToolBubble` class is dead |
| `MessageEnvelope.ts` | 147 | Flying envelope for inter-agent messages |
| `cafeteriaLines.ts` | 237 | Hard-coded English small talk |
| `seasonPlan.ts` / `SeasonDecor.ts` | 205 / 368 | Halloween placement and drawing |
| `scene/graphicsProbe.ts` | 67 | Power preference and renderer name |

Lineage stated in file headers: `Character.ts`, `CharacterSprite.ts`, `Camera.ts`, `TiledMapRenderer.ts`, `ToolBubble.ts` are ported or adapted from `shahar061/the-office`; `pathfinding.ts` says "Ported verbatim". `graphicsProbe.ts` and `src/shared/graphicsMode.ts` are ported from `Prozzta/guppyos` commit `02d0d50b` (MIT).

### 4.2 Pixi application setup (`OfficeFloor.tsx:303-336`)

- Import is from `pixi.js/unsafe-eval` (required under the app's CSP), Pixi `^8.5.1`.
- `app.init({ background: 0x1a1320, antialias: false, roundPixels: true, resolution: Math.max(devicePixelRatio || 1, 2), autoDensity: true, width, height, ...powerPreference })`. Width and height are the host element's client size, or 800 x 600 if zero.
- Minimum resolution 2 is deliberate: text and scaled sprites are drawn at 2x even on 1x displays.
- Textures are loaded by creating an `<img>` and setting `scaleMode = 'nearest'` (`OfficeFloor.tsx:148-159`). Workaround: Pixi `Assets` fails on the extension-less `data:` URLs that Vite produces when it inlines small images.
- `app.ticker.maxFPS = FLOOR_MAX_FPS` (30) (`OfficeFloor.tsx:1897`).
- Async init is guarded by a `mountId` counter so a stale init that resolves after unmount destroys itself.
- The effect's dependencies are `[glGeneration, i18n.language]` (`OfficeFloor.tsx:1976`). Changing the UI language tears down and rebuilds the entire scene, losing all character positions.
- The React output is `<FloorEdge fill=ink-900>` containing a host `div` sized by `fitRect(inner, 512 x 324)` (`OfficeFloor.tsx:1978-1985`).

### 4.3 Layers (scene graph)

```
app.stage
└─ world (Container; camera sets position and scale)
   └─ TiledMapRenderer root
      ├─ floor            (tile layer)
      ├─ walls            (tile layer)
      ├─ furniture-below  (tile layer)
      ├─ furniture-above  (tile layer)
      ├─ code-drawn props (calendar, boards, archive table, ask board; Graphics)
      ├─ season dusk tint (only when halloween; inserted before the character layer)
      ├─ charLayer        (sortableChildren; zIndex = y in px)
      ├─ season glows     (additive)
      └─ season sky       (bats)
```

Z conventions inside `charLayer`: character `zIndex = py`; name tags 50000; thought bubbles 100000; envelopes 1000000.

Note that `furniture-above` is drawn below the characters. Occlusion of seated characters by desks is faked by cropping the sprite with a mask (4.8), not by layering.

### 4.4 Tile map format (`assets/maps/office.tmj`)

Tiled 1.12.0 JSON, map version 1.10, orthogonal, 34 x 22 tiles, 16 x 16 px (544 x 352 px), not infinite, uncompressed integer arrays.

| Layer | Type | Content |
|---|---|---|
| `floor` | tilelayer | 576 tiles |
| `walls` | tilelayer | 267 tiles |
| `furniture-below` | tilelayer | 156 tiles, 12 with flip flags |
| `furniture-above` | tilelayer | 148 tiles, 1 with flip flags |
| `collision` | tilelayer | 448 cells set to 1; non-zero means blocked; never drawn |
| `spawn-points` | objectgroup | 24 named points (below) |
| `zones` | objectgroup | `boardroom` (144,48,144x80 px = tiles 9..17 x 3..7), `cafeteria` (384,192,128x128 px = tiles 24..31 x 12..19) |

Spawn points (tile x,y): `desk-ceo` 3,4; `pc-1`..`pc-6` at y=13, x=2,6,10,14,18,22; `desk-team-lead` 2,18; `desk-backend-engineer` 6,18; `desk-product-manager` 10,18; `desk-data-engineer` 14,18; `desk-project-manager` 18,18; `desk-market-researcher` 22,18; `desk-agent-organizer` 20,7; `warroom-seat` 23,7; `desk-chief-architect` 27,5; `desk-ui-ux-expert` 30,5; `entrance` 16,20; `cafe-seat-1` 27,14; `cafe-seat-2` 27,16; `cafe-seat-3` 28,14; `cafe-seat-4` 28,16; `cafe-stand-coffee` 26,20; `cafe-stand-vending` 29,13.

GID handling (`TiledMapRenderer.ts`): flip flags `0x80000000` (H), `0x40000000` (V), `0x20000000` (diagonal), mask `0x1fffffff`. Spawn points whose names start with `desk-`, `pc-`, `warroom-` or equal `entrance` are forced walkable regardless of the collision layer. Helpers: `gidAt(layer,x,y)`, `textureForGid`, `getSpawnPoint(name)`, `getZone(name)`.

The map file references two external `.tsx` tilesets (`A5 Office Floors & Walls.tsx`, `interiors.tsx`) that are not in the repo. The runtime ignores the map's `tilesets` array and uses the table in `themeRegistry.ts` instead.

### 4.5 Tilesets (`themeRegistry.ts`, about lines 120-140)

| File | firstgid | Image | Grid | Tiles | Placements in `office.tmj` |
|---|---|---|---|---|---|
| `tilesets/office-tileset.png` (18602 B) | 1 | 256 x 512 | 16 px, 16 columns | 512 | 735 |
| `tilesets/a5-office-floors-walls.png` (3751 B) | 513 | 256 x 512 | 16 px, 16 columns | 512 | 839 |
| `tilesets/interiors.png` (134462 B) | 1025 | 256 x 1424 | 16 px, 16 columns | 1424 | 21 |

`interiors.png` is 134 KB and supplies 21 tile placements.

Semantically important GIDs: chair/seat tiles 289 and 305 (walkable furniture, `tools/mapgen/build_map.py:21`); monitor off top-left 365 with companions 366, 381, 382; monitor on 367, 368, 383, 384 (`themeRegistry.ts`); floor checker 783/784/799/800; wall pieces 514, 517, 522, 530, 533, 554, 570, 578, 579, 581, 611, 643.

### 4.6 Map generation (`tools/mapgen/`)

`office.tmj` is generated, not hand-edited. `tools/mapgen/build_map.py` (239 lines):

1. Loads `tools/mapgen/original-office.tmj`, a 28 x 21 map with extra object layers (`monitor-glow`, `interactive-objects`, `war-room-objects`) — the map vendored from `shahar061/the-office`.
2. Copies rectangular multi-tile "stamps" of furniture out of it (`PC` 3x4 with seat at (1,2), `EXEC` 3x4 with seat at (1,0), `CONF` 7x4, `KITCHEN` 6x3, `COPIER`, `BOXES`, `COFFEE`, `PLANT2`, `WINDOW`, `COOLER`; lines 47-56).
3. Fills a checker floor, an outer wall shell and interior walls with door gaps, then places stamps: boss office top-left, conference room top-centre, annex top-right with two desks, a 6 x 2 bullpen grid (seat columns 2,6,10,14,18,22; rows 13 and 18), two desks in the bay, kitchen bottom-right, copier and boxes.
4. Derives collision: any wall or any furniture tile other than GIDs 289/305 is solid; the door at column 16 of the bottom row and all seat tiles are cleared.
5. Emits spawn points and zones and writes the file.

The script's docstring and comments name the layout after the show ("Dunder Mifflin (The Office) styled", "Michael's corner office", "Annex ... Ryan / Kelly / Toby", "accounting nook", "show-accurate layout"; lines 2-8, 122, 136).

**The shipped map is not the generator's output.** The generator emits zones `boardroom` and `open-work-area` and no `cafe-*` points; the shipped file has a `cafeteria` zone, six `cafe-*` spawn points, and (per the screenshot) cork boards, a kitchen counter and a vending area. It was hand-edited in Tiled 1.12.0 after generation, or the generator is out of date. Re-running `build_map.py` would overwrite the cafeteria. `tools/mapgen/render_map.py` rasterises a map to PNG with collision and spawn labels for offline checking (uses PIL; hard-codes a macOS Arial path with a fallback).

### 4.7 Desk and seat assignment (`OfficeFloor.tsx:396-461`)

- `seatTiles` = the spawn points named in `theme.primarySeatNames`, in this order: `desk-ceo`, `pc-1`..`pc-6`, `desk-chief-architect`, `desk-product-manager`, `desk-team-lead`, `desk-backend-engineer`, `desk-ui-ux-expert`, `desk-data-engineer`, `desk-project-manager`, `desk-market-researcher`, `desk-agent-organizer` (16 seats), followed by every walkable tile inside the `boardroom` zone as overflow. `warroom-seat` is in the map but not in the list, so that desk is never assigned.
- Seat index 0 (`desk-ceo`) is reserved for the agent with `isGod`. Other agents take the first free index from 1.
- With no free seat the agent gets `null` and stands at the entrance (fallback tile 2,2 if the entrance is missing).
- Seat assignment is in-memory and order-dependent: it is not persisted, so an agent's desk can change between launches and after any scene rebuild.
- `waitTiles`: up to 16 walkable tiles found in Chebyshev rings of radius up to 6 around `entrance`; an agent's wait tile is `waitTiles[seatIndex % length]`.
- `facingForSeat` looks for a non-walkable neighbour in the order N, S, W, E and faces it.
- A `DeskScreen` is created for a seat only when `gidAt('furniture-above', seat.x, seat.y - 2) === 365`. The cup position is `top.x*16 + 18, top.y*16 + 23` (`OfficeFloor.tsx:1494-1500`).

### 4.8 Sprite format and character composition

There are no character image files. `portraitArt.ts` paints RGBA buffers; `cast.ts` turns them into canvases and Pixi textures (`scaleMode` nearest).

**Frame grid** (`CharacterSprite.ts`): 3 rows x 7 columns. Rows: 0 down, 1 up, 2 right; left is row 2 with `scale.x = -1`. Columns: `walk1, walk2, walk3, type1, type2, read1, read2`. Animations: walk, type and read cycle `[0,1,2,1]`-style sequences; idle is frame `[0]`. `animationSpeed`: walk 0.15, idle 0.08, others 0.06. `CHAR_SCALE = 1.08` (a non-integer scale on pixel art). Anchor (0.5, 1). `autoUpdate = false` and frames are advanced manually with `advance(dt)`; this avoids `Ticker.shared` running a second rAF loop.

What `cast.ts` actually supplies: the "right" row reuses the **front** row (there is no side-view art), and the type and read columns all reuse the standing frame. Net result: a character has a front walk cycle of three frames and a back view. Walking left or right shows the front-facing sprite; typing and reading do not animate.

**Sizes**: portrait 18 x 28 (`PORTRAIT_W/H`, `castRoster.ts`), scene frame 18 x 32 (`SCENE_W/H`, `portraitArt.ts:51-52`).

**Recipe** (`src/shared/avatars.ts`, 332 lines): `AvatarRecipe` with skin (6 ramps: pale, light, tan, brown, dark, deep; each hi/base/shadow/line, `portraitArt.ts:103-108`), face shape (6), eyes (6), brows (6), nose (4), mouth (6), facial hair (4), hair style (13) and colour, clothing (20 garments: 6 drawn in `drawClothing`, 14 in `GARMENT_ART`), tie, glasses, build. Palettes: 15 hair, 20 cloth, 7 tie, 4 eye, 3 lip colours. Shading uses `shades(rgb, 1.22, 0.68)`. Outline colour `[38,34,46]`.

**Layer order — portrait** (`portraitArt.ts:807-821`): clothing, garment art, collar/neck, head, face shape, face features, facial hair, hair, glasses, garment "over" pieces, costume overlay, then a 1 px outline pass over 4-neighbour transparent edges.

**Layer order — scene frame** (`portraitArt.ts:824-840`): torso, garment, legs (columns 5–7 and 10–12; the walk phase lifts one foot 1 px), skirt, head (front or back), costume, outline.

**Custom avatars**: `CustomAvatar {id, name, recipe, createdAt, updatedAt}` stored in `config.json` under `avatars`; ids `custom:<id>`; limits `MAX_CUSTOM_AVATARS = 48`, `MAX_AVATAR_NAME = 24`. Presets are ids `preset:<n>` generated by `randomRecipe(PRESET_SEED_BASE + n)` with `PRESET_SEED_BASE = 1000`, `PRESET_COUNT = 24`, even indices using the men's wardrobe and odd the women's. `normalizeRecipe` / `migrateRecipe` handle legacy fields (`heavy`, `lashes`). `resolveRecipe` falls back to `jim` for unknown ids.

**Caches**: `portraitArt` buffer caches are capped at 512 entries and cleared wholesale when full. `cast.ts` `frameCache` is keyed `name|recipeKey|costume` and is never evicted and its textures are never destroyed.

**Determinism**: buffer output is pinned byte-for-byte by `test/avatar-recipes.test.cjs`. Any rebuild that wants the same faces must port the painter exactly or regenerate the golden data.

**Costumes** (`costumes.ts`): active when `document.documentElement.dataset.cthSeason === 'halloween'`. 15 costumes; `costumeRecipe` changes clothing only and `paintCostume` overlays extras. Custom avatars and presets pick one of a pool of 8 by FNV-1a hash of the recipe key. The palette comment says "no red" (lines 60-85). Mapping in 7.2.

### 4.9 Cast list (`castRoster.ts:57-73`)

| id | Display name | Shirt hex | Blurb |
|---|---|---|---|
| michael | Michael | `#5a6b8c` | World's best boss |
| jim | Jim | `#6fa8dc` | Salesman, prankster |
| pam | Pam | `#9caf88` | Receptionist, artist |
| dwight | Dwight | `#b89b3e` | Assistant (to the) RM |
| kevin | Kevin | `#4a7ab5` | Accounting |
| angela | Angela | `#8a86a6` | Head of accounting |
| oscar | Oscar | `#7a4b6b` | Accountant |
| stanley | Stanley | `#8c5a4b` | Sales, crossword |
| phyllis | Phyllis | `#b08bbf` | Sales |
| andy | Andy | `#6fae6f` | Cornell, a cappella |
| kelly | Kelly | `#d16ba5` | Customer service |
| ryan | Ryan | `#3a3a44` | The temp |
| toby | Toby | `#9a8c5a` | Human resources |
| creed | Creed | `#6b7a4b` | Quality assurance |
| meredith | Meredith | `#b5544a` | Supplier relations |

`DEFAULT_CHARACTER = 'jim'`. Recipes are in `CAST_RECIPES` (`portraitArt.ts:757-771`). The agent's on-floor name tag shows the agent's own name (for example "Researcher" in the screenshot), not the character name, except for the god agent which is named Michael by default.

### 4.10 Pathfinding and movement

- `pathfinding.ts`: breadth-first search, 4-neighbour, no diagonals, uniform cost, on the 34 x 22 walkability grid. Visited set uses string keys and the queue uses `Array.shift()`; fine at this size.
- `advanceAlongPath` spends the frame's whole pixel budget across successive waypoints. This is a fix for frame-rate dependence (at low fps a character used to stop at each waypoint).
- Speed: `SPEED = 48` px/s (3 tiles/s) (`Character.ts`).
- Characters do not collide with each other and paths are not re-planned around occupied tiles.
- Seated offsets: `SIT_OFFSET 5`, down 12, up 5, side 4 px; seated crop removes 8 px of legs and 2 px at the back (`SEAT_LEG_CROP`, `SEAT_BACK_CROP`) with a Graphics mask.

### 4.11 Camera (`Camera.ts`, `framing.ts`)

- Art boxes: `OFFICE_ART = {x 4, y 0, w 536, h 348}`, `OFFICE_FLOOR = {x 16, y 12, w 512, h 324}`. The camera frames `OFFICE_FLOOR`.
- Fit zoom = `min(viewW / artW, viewH / artH)`; the host element is pre-sized to the 512:324 aspect by `fitRect`, so the floor fills it.
- Smoothing: `LERP_SPEED = 0.08` per frame at a 60 Hz reference, converted with `timeScaledLerp(f, dt) = 1 - (1 - f)^(dt * 60)` so it is frame-rate independent.
- `nudgeToward(x, y)`: strength 0.4 for 1200 ms; called when the selected agent changes. At fit zoom the clamp to the art box leaves almost nothing to move, so the nudge is close to invisible (unverified by running).
- `focusOn` (max zoom 4) exists and is never called. There is no user pan, zoom, drag or wheel handling.
- DOM frame (`FloorEdge.tsx`): `OFFICE_EDGE` line 2 px colour `#302a28`, band 6 px colour `#ffffff`, both hard-coded and not themed.

### 4.12 Agent state to visuals (`applyState`, `OfficeFloor.tsx:1530-1664`)

| Agent status | Position | Animation | Glow | Glyph | Bubble |
|---|---|---|---|---|---|
| ghost | stays | idle | none | none | none; alpha 0.5 |
| working, thinking | own desk, seated | type frame (static) | accent glow | none | activity text with tool icon |
| waiting | own desk, seated | idle | none | none | — |
| blocked | walks to wait tile near the entrance | walk then idle | none | red `!` blinking every 0.4 s | — |
| compacting | own desk, seated | — | glow | violet box `0x9b7ede` | — |
| looping | own desk, seated | — | — | spinning 4 dots `0xff9f43` / `0x6b5878` | — |
| success | wanders | walk | none | yellow 4-point sparkle `0xffd93d` for 0.9 s | — ; confetti cheer if it had been busy at least 60000 ms |
| idle | wanders (see 4.14) | walk/idle | none | none | idle thought |
| typing | no case in `applyState` | | | | |
| sleeping | no case in `applyState` | | | | |

The god agent is always seated at `desk-ceo` regardless of status, with a thought bubble, and shows the blocked glyph when blocked.

Thought text (`liveActivity`, `OfficeFloor.tsx:165-182`): the i18n "floor action word" for the current action, else the raw action string, else the first 6 words or 42 characters of the last prompt, else a fallback.

Details:

- Work glow: circle radius 14 in the agent's accent colour (`colors.accent[agent.accent]`, falling back to the shirt colour), alpha pulsing 0.18–0.45 with period 1.2 s, scale 0.95–1.10.
- Glyphs are drawn at y = −34 above the feet.
- Cheer: 14 confetti pieces, 1.6 s of hops, colours `0xffd93d, 0xff6b6b, 0x6bcb77, 0x4d96ff, 0xf6a6ff`.
- Name tag: 6 px bold `monospace`, cream-50 text with 1 px ink-900 stroke, plate ink-900 at alpha 0.82 with radius 2, offset y −4.
- Fade in 0.5 s on add; fade out 0.6 s on remove, destroyed after 700 ms.
- Desk screen (`DeskScreen.ts`): swaps monitor tiles to the "on" GIDs and draws scrolling lines and a cursor inside rect `{3, 5, 25, 12}`.
- Tool icon (`toolIcon` in `ToolBubble.ts`): Read `<`, Edit/Write `>`, Bash `$`, Grep/Glob `?`, WebFetch/WebSearch `@`, TodoWrite `=`, MCP `*`, default `*`.

Thought bubble (`ThoughtBubble.ts`): cream-50 rounded cloud (radius 5) with 1 px ink-900 outline and a two-puff tail; text `#3d2e4a`, 12 px bold `monospace` rendered at scale 0.5; max width 150; offset y −38; fade in 0.15 s, out 0.3 s, linger 1.2 s; empty text shows animated dots cycling every 0.45 s; max 160 characters; counter-scales when zoom is below 1 and clamps inside the view. A resolver in `OfficeFloor.tsx:1756-1785` pushes overlapping bubbles apart each tick.

Message envelopes (`MessageEnvelope.ts`, wiring `OfficeFloor.tsx:1711-1751`): on `window.cth.onHiveMessage`, one 14 x 10 envelope per recipient flies from sender to target; at most 16 alive; recipient `human` flies to the entrance. Colour by speech act: request sky, query lilac, propose lemon, inform/note cream-200, agree/done mint, refuse coral, needs-human coral. Flight height 22, arc lift 38, speed 230 px/s, duration clamped 0.8–2.0 s, fade in 0.14 s, out 0.22 s, landing burst 0.34 s lemon ring. A DOM event `cth:demo-handoff` triggers a demo envelope.

### 4.13 Interactions

Only `pointertap`:

| Target | Geometry | Effect |
|---|---|---|
| Character | sprite | select that agent in the store |
| Wall calendar | drawn at anchor tile (4,1) + (8,5) px | select god agent and `requestCommandCenterTab('triggers')` (`OfficeFloor.tsx:361-391`) |
| Clock | invisible 16 x 32 hit area at tile (1,1) | `window.close()` (`OfficeFloor.tsx:1179-1189`) — closes the window with no confirmation |
| Task boards and archive table | anchor (6,10) + 15 px | open the `tasks` tab (`OfficeFloor.tsx:1081-1172`) |
| ASK ME board | tile (14,10) + 25 px | open the `human` tab (`OfficeFloor.tsx:1197-1236`) |

No hover states, tooltips, keyboard access, focus handling or ARIA exist for anything on the canvas.

Board rendering: BLOCKERS and TODO cork boards 30 x 22 px with up to 12 notes each, 4 per row; archive table with up to 6 green sheets; ASK ME board fill `0xcdb4e8`, up to 8 notes, pulsing stroke. Note colours: todo `0xf2df8a`, doing `0x9ecbf0`, blocked `0xf0a3a3`, done `0xa8e0b0`.

### 4.14 Idle behaviours

All directors live as closures inside the `OfficeFloor` effect and run from one `onTick` (`OfficeFloor.tsx:1857-1881`).

**Base idle loop** (`Character.startWandering`): linger 30 s wandering, then rest at the desk 30 s, repeat. A wander step picks a random walkable tile within ±6 tiles every 1–3 s (14 attempts).

**Cafeteria director** (`OfficeFloor.tsx:463-855`): first run after 5 s, then every 6–12 s; at most 4 occupants; 70% chance per run; eligible agents are non-god, status idle or success, not seated and not in another activity. Seats are the four `cafe-seat-*` points (paired when they share x and differ by 2 in y) and two stands (coffee, vending). 55% prefer a social seat. Walk watchdog 20 s; linger 8–16 s; solo quip every 4–8 s; paired chat alternates every 2.4 s; 35% of chats are "gossip" lines, allowed only when the god agent is more than 96 px away.

**Coffee economy** (`OfficeFloor.tsx:500-661`): 4 cups. Tray tile (29,15) with stand (29,16); machine stand (26,20) with the machine effect drawn at a hard-coded (26,17) (`OfficeFloor.tsx:556`); sink (28,18) with stand (28,20). Phases: to tray, take 0.8 s, to machine, brew 2.6 s, to sink, wash 2.4 s, back to tray, place 0.6 s. On ending a break: with a cup, 60% refill and 40% wash; without, 75% fetch one. A removed character's cup is reclaimed.

**Errands** (`OfficeFloor.tsx:857-994`): first after 18 s, then every 14–32 s, 65% chance. 14 spots in `themeRegistry.ts:164-183` of kinds water, window, dispenser, fridge, shelf, bin, smoke. Spots flagged `godOnly` are skipped by an early return (`OfficeFloor.tsx:962-964`), so the smoking animation (`Character.startSmoking`) and the god's plant watering never run. Dead code.

**Boss aura** (`OfficeFloor.tsx:996-1049`): every 1.5 s, workers who are idle or success and within 44 px of the god agent, with a 25 s per-agent cooldown and 60% chance, say a flattering line that includes the real count of completed tasks from `window.cth.hiveTasks()` (refreshed every 30 s).

**Desk life** (`OfficeFloor.tsx:1052-1072`): small seated variations.

**Task-board choreography** (`OfficeFloor.tsx:1238-1436`): polls `window.cth.hiveTasks()` every 5000 ms (skipped while paused), diffs against the previous snapshot and sends an agent to act it out: pin at stand (8,11), take at (9,11), archive at (12,11) — coordinates hard-coded in the component, not in the theme. The action is a 900 ms beat on `setTimeout`, with a 30 s watchdog. The actor is never the god agent. Thought strings are hard-coded English with emoji: `'pinning a new task 📌'`, `'grabbing my task'`, `'filing it as done ✔'`, `'this one is stuck 😤'`.

**Small talk** (`cafeteriaLines.ts`): hard-coded English, not i18n. `pickSoloLine` uses a character-specific line 60% of the time; `pickExchange` uses a character-keyed exchange 25% of the time. Content in 7.3.

### 4.15 Sleeping

Agents have `sleeping` and `waking` flags and a `sleeping` badge status. The only visual is the DOM `SleepOverlay` over the agent's terminal (3.9). **The floor does not represent sleep**: `applyState` has no sleeping case, there is no Zzz glyph, and a sleeping agent looks like whatever its underlying status maps to.

### 4.16 Seasonal layers

One season, Halloween, on three surfaces:

1. Pixi decor (`seasonPlan.ts` placement, `SeasonDecor.ts` drawing, wired at `OfficeFloor.tsx:1792-1855`): dusk tint `0x2b2238` at alpha 0.4 under the characters; up to 5 desk pumpkins (every other desk) and 4 floor pumpkins (room corners) with additive glow of 10 rings; up to 6 cobwebs; up to 5 red lamps (`0xc8322e` / `0xff6a5a`, radius 22, minimum gap 3 tiles); a candy bowl between the coffee machine and sink; 3 bats (omitted for reduced motion). Placement is deterministic (`tileNoise`, farthest-point `spread`). Candle flicker via `candle()`. Colours hard-coded (orange `0xf59a3c`).
2. Character costumes (4.8, 7.2).
3. DOM layer and kit (3.9), whose CSS variables are undefined because of the skin gap (2.9).

Toggling the season updates the decor through `setOn` without rebuilding the scene.

### 4.17 Performance

**Pause** (`OfficeFloor.tsx:226-276`, `floorPause.ts`): the floor is paused when an agent terminal is fullscreen, the IDE view is open, `document.hidden` is true, or the main process reports the window hidden. The last is needed because the window is created with `backgroundThrottling: false` (`src/main/index.ts:4252`), which makes `document.hidden` unreliable; the main process sends `onWindowVisibility` and answers `getWindowVisibility`. Pausing stops both `app.ticker` and `Ticker.system` (`applyFloorPause`). `drawOnceWhilePaused` lifts `maxFPS` for a single tick to render one frame; `drawSettledWhilePaused` repeats until settled. Pointer move, key down or resize while "hidden" triggers a re-check (guards against a missed visibility event).

**Frame cap**: `FLOOR_MAX_FPS = 30`. Measurements recorded in `floorPause.ts` (renderer % / GPU %): uncapped at 120 Hz 26.7 / 16.9; 60 fps 19.7 / 9.3; 30 fps 15.1 / 6.6; 20 fps 12.7 / 5.8. Even at 30 fps an idle office costs about 15% of a core by the authors' own numbers.

**Graphics mode** (`src/shared/graphicsMode.ts`, `src/main/graphics.ts`, `scene/graphicsProbe.ts`): `GraphicsMode = auto | gpu | cpu`, default `auto`, read once at startup from `config.json`; changing it needs a restart. `cpu` calls `app.disableHardwareAcceleration()` before `ready`. `gpu` passes `powerPreference: 'high-performance'` to Pixi; the other modes pass nothing. `isSoftwareRenderer`, `gpuNameOf`, `renderingLabel`, `renderingState` produce the status text; `logGraphicsWhenKnown` waits up to 10000 ms for GPU info.

**WebGL context loss** (`glRecovery.ts`, wiring `OfficeFloor.tsx:330-336`, init failures `1921-1953`): Chromium allows about 16 WebGL contexts per renderer process and evicts the oldest. The floor is the oldest, and each xterm terminal with the WebGL addon takes one, so opening many agents blanks the floor. The handling:

- `installContextLossRecovery(canvas, { onRebuild, onGiveUp, maxRebuilds = 3, delayMs = 1500 })` listens for `webglcontextlost`, calls `preventDefault()` (without it the context cannot be restored), waits 1500 ms so the rebuild does not race the eviction burst, then calls `onRebuild`, which increments React state `glGeneration` and so re-runs the whole effect with a new canvas.
- `isContextUnavailableError` recognises Pixi's "does not support WebGL"-style errors as a busy GPU; `planInitFailure(err, attemptsUsed)` returns retry (1500 ms, up to 3), give-up, or report (a real bug is reported at once and not retried).
- The rebuild budget is **per installation**: each rebuild creates a new canvas and a new installation with a fresh counter. `test/office-gl-recovery.test.cjs:199` names this as intended ("one budget per install"). In practice the cap of 3 never accumulates, so under sustained context pressure the floor rebuilds indefinitely every 1.5 s or more, and each rebuild re-seats and re-spawns every character.
- Failure messages shown on the floor are hard-coded English.

The underlying cause — competing with the terminals for contexts — is not addressed.

**Rendering cost**: one `Sprite` and one newly constructed `Texture` per map tile (1147 sprites), no texture cache per GID, no baking of static layers to a render texture. `textureForGid` allocates on every call. Board, glyph and glow `Graphics` are redrawn each tick in places (not profiled; unverified which).

**Resize**: a `ResizeObserver` on the host resizes the renderer and refits the camera (`OfficeFloor.tsx:1905-1915`).

**Cleanup** (`OfficeFloor.tsx:1955-1975`): unsubscribe handlers and timers are stashed on the app as `(app as any).__*` properties and read back in the effect's cleanup.

### 4.18 Multi-floor support

None. `themeRegistry.ts` exports one theme, `OFFICE_THEME`, and `OfficeFloor.tsx` uses it directly. Residue of an attempted second floor:

- `tools/gen-b99-map.cjs` (176 lines) generates `assets/maps/brooklyn99.tmj`, a 36 x 24 "precinct" with "Captain Holt's glass office" as `desk-ceo`, zones boardroom / cafeteria / holding, placeholder art from the office tileset, and a flood-fill reachability check (a useful validator that the office generator lacks). Its header calls this "TV-show offices Phase 2" and mentions "B99 tileset + cast likenesses" to be added later.
- `assets/ATTRIBUTION.md` states that `maps/brooklyn99.tmj` exists and is imported by `themeRegistry.ts`. **Neither is true in this tree**: the file is absent and nothing imports it.
- Comments mention "StationFloor" (`scene/graphicsProbe.ts`) and "the precinct" (`seasonPlan.ts:170`).

The theme object (`tilesets`, `primarySeatNames`, `cafeSeatNames`, `cafeStands`, coffee tiles, `anchors`, `errandSpots`, monitor GIDs, `palette`, `cast`, `art`) is a reasonable seam, but `OfficeFloor.tsx` bypasses it with hard-coded tile coordinates: coffee machine effect (26,17), ASK ME board (14,10), board stands (8,11), (9,11), (12,11).

### 4.19 React and store coupling

- The component subscribes to the app store imperatively inside the effect (`OfficeFloor.tsx:1698-1708`): on `agents` change it runs `syncAgents` (add, remove, `applyState`); on `selectedId` change it nudges the camera.
- `addCharacter` (`1450-1503`) is async (textures) and uses a `pendingAdds` set to stop duplicate characters when two store updates arrive before the first add resolves — a fix for a real duplicate-sprite bug.
- The scene calls preload APIs directly: `window.cth.hiveTasks()`, `window.cth.onHiveMessage`, `window.cth.onWindowVisibility`, `window.cth.getWindowVisibility`, and `window.close()`.
- The scene calls UI navigation directly: `requestCommandCenterTab(...)` and store selection.
- The scene reads i18n for action words, which is why the language is an effect dependency.

---

## 5. Hard-coded colour and string inventory in the scene

The Pixi scene uses literal hex values rather than tokens, and never reads the theme. The floor looks identical in light and dark mode. Known literals: background `0x1a1320`; glyphs `0xff6b6b`, `0xffd93d`, `0x9b7ede`, `0xff9f43`, `0x6b5878`; confetti five colours; boards `0xcdb4e8`, `0xf2df8a`, `0x9ecbf0`, `0xf0a3a3`, `0xa8e0b0`; season `0x2b2238`, `0xf59a3c`, `0xc8322e`, `0xff6a5a`; bubble text `#3d2e4a`; frame `#302a28` and `#ffffff`. Several are the pre-0.3.4 accent values, so floor glyph colours no longer match the badge colours for the same status.

Untranslated strings: all of `cafeteriaLines.ts`; board-choreography thoughts; init-failure notes; board titles "BLOCKERS", "TODO", "ASK ME"; the `Sleeping` badge label.

---

## 6. Asset inventory and licence status

| Family | Files | Origin | Licence / status |
|---|---|---|---|
| Tilesets | `assets/tilesets/office-tileset.png`, `a5-office-floors-walls.png`, `interiors.png` | "Modern Interiors - RPG Tileset [16X16]" by LimeZu, vendored via `shahar061/the-office` | LimeZu "Complete Version" licence, stated as purchased 2026-08-20 (`assets/tilesets/LIMEZUASSETS-LICENSE.txt`). Allows editing and commercial use. **Forbids redistributing the asset to others. Requires credit with a link to limezu.itch.io.** Carved out of MIT by `LICENSE-ASSETS`. Proof of purchase is not in the repo (unverified). |
| Map | `assets/maps/office.tmj` | Generated from `tools/mapgen/original-office.tmj`, which comes from `shahar061/the-office` | `ATTRIBUTION.md` says that project's code is ISC; the map layout is a derivative of it. Upstream licence not checked here (unverified). |
| Source-map copy | `tools/mapgen/original-office.tmj` | `shahar061/the-office` | as above |
| Ported code | `Character.ts`, `CharacterSprite.ts`, `Camera.ts`, `TiledMapRenderer.ts`, `pathfinding.ts`, `ToolBubble.ts` | `shahar061/the-office` | Stated ISC in `ATTRIBUTION.md`; ISC requires the copyright notice to be kept. No upstream copyright notice is present in these files or in `LICENSE`. README credits the project only "for the office tileset and map vendoring" (line 179). |
| Ported code | `graphicsMode.ts`, `graphicsProbe.ts` | `Prozzta/guppyos` 02d0d50b | MIT per file header; MIT requires the notice to be kept; no notice file found (unverified whether one exists elsewhere). |
| Cast art | none (procedural, `portraitArt.ts`, `costumes.ts`) | original code | MIT as code. Earlier versions recoloured LimeZu character sheets (`Adam/Alex/Amelia/Bob`), deleted 2026-08-20 per `ATTRIBUTION.md`. Likeness issue in section 7. |
| Fonts | three woff2 files | Press Start 2P, Inter, JetBrains Mono | SIL OFL 1.1, notice shipped in `assets/fonts/LICENSE.txt`. Compliant. |
| Role glyphs | `assets/glyphs.svg` | appears original | no attribution; unverified |
| UI icons | `Icon.tsx` paths | appears original | no attribution; unverified |
| Engine brand marks | inline paths in `ProviderLogo.tsx` | Simple Icons | Simple Icons data is CC0, but the marks are trademarks of Google, Anthropic, OpenAI, Alibaba, GitHub. No permission recorded. |
| Service logos | `assets/logos/slack.png`, `openai.png`, `monday.png` | the brands' own logo files | trademarks; brand-guideline compliance unverified |
| Limits logos | `assets/logos/limits/*.svg` (Claude Code, Antigravity, opencode, OpenAI blossom, Grok) | the brands' own files | trademarks; unverified |
| App icon / logo | `build/icon.*`, `docs/logo*.png|svg`, favicons | generated by `tools/make-logo.cjs` from the `michael` recipe | MIT as code output; likeness issue in section 7 |
| Marketing art | `docs/art/**`, `docs/media/**`, `docs/screenshots/**` | project | out of scope; `docs/art/shared/avatars.js`, `office.js`, `brands.js` duplicate scene art for the site (not read) |

Compliance gaps found:

1. **LimeZu redistribution.** The licence says "YOU CAN'T RESELL OR DISTRIBUTE THE ASSET TO OTHERS". The three tileset PNGs are committed to a public MIT-licensed GitHub repository as raw files. Shipping them inside a built app is the normal permitted use; publishing the raw sheets in a public repo is plausibly redistribution. This needs a decision by someone with authority to read the licence, not an engineering guess.
2. **LimeZu credit in the app.** `ATTRIBUTION.md` says the credit link "must stay in the README acknowledgements, in the app's about/credits surface, and on the website". A grep for "limezu" in `src/` finds only `ATTRIBUTION.md`, the licence file and two code comments. There is no in-app credits surface containing it. README has it (lines 169-178). The website was not checked (unverified).
3. **Upstream notices** for the ISC and MIT ports are missing, as noted in the table.
4. **`ATTRIBUTION.md` is inaccurate** about `brooklyn99.tmj`.

---

## 7. IP risk: references to the TV show "The Office"

README line 174 states: "*Munder Difflin* is a parody and is not affiliated with NBC's *The Office* or Dunder Mifflin." Line 181 thanks "*The Office* (US), for Munder Difflin, Inc." A disclaimer does not by itself settle trademark or publicity questions. What follows is a factual record of what is used; it is not legal advice.

### 7.1 Names

- Product name "Munder Difflin" is a letter-swap of "Dunder Mifflin", the fictional company (an NBCUniversal trademark, also licensed for real merchandise). Domain `munderdiffl.in` (`docs/CNAME`).
- `cafeteriaLines.ts` header: "The Office edition ... The cast ARE Dunder Mifflin". Lines use the real name: "Dunder Mifflin, this is Pam".
- Fifteen character first names matching the show's principal characters: Michael, Jim, Pam, Dwight, Kevin, Angela, Oscar, Stanley, Phyllis, Andy, Kelly, Ryan, Toby, Creed, Meredith (`castRoster.ts:57-73`). The orchestrator ("god") agent is Michael and sits at `desk-ceo`.
- Role blurbs paraphrase the show: "World's best boss", "Assistant (to the) RM", "The temp", "Cornell, a cappella", "Sales, crossword".
- In-repo author personas use cast names (for example "Pam" as the author of `docs/pam-tokens.css` and in tool comments).

### 7.2 Likenesses

- `CAST_RECIPES` (`portraitArt.ts:757-771`) encode recognisable traits per character: for example michael — light skin, short parted dark-brown hair, dark suit, red tie; dwight — receding hair, mustard dress shirt, glasses, angry brows; kevin — bald, polo, heavy build; stanley — dark skin, receding hair, glasses, moustache, heavy build. These are pixel caricatures of the characters and therefore of the actors who played them.
- The app icon, favicon and README header are the Michael portrait (`tools/make-logo.cjs:3`, "Michael's portrait on the brand yellow tile").
- Halloween costume assignments (`costumes.ts:32-46`): michael vampire, jim skeleton, pam witch, dwight scarecrow, kevin pumpkin, angela cat, oscar scientist, stanley undertaker, phyllis fortune teller, andy pirate, kelly bat queen, ryan werewolf, toby mummy, creed reaper, meredith bride. Some echo costumes from the show's Halloween episodes (unverified which).

### 7.3 Quotes and references in shipped strings (`cafeteriaLines.ts`)

Catchphrases and episode references include: "World's Best Boss mug"; "I DECLARE... BANKRUPTCY!"; "that's what she said" (plus roughly 50 set-up/response exchanges, lines 160-211); "bears. beets. Battlestar Galactica."; "identity theft is not a joke"; "Schrute Farms"; "Pretzel Day"; "did I stutter?"; "Cornell, ever heard of it?"; "Big Tuna"; "Bob Vance, Vance Refrigeration"; "why waste time say lot word"; "the chili is NOT ready"; "mung beans"; "three-hole-punch Jim"; the Jello stapler; "party planning committee". These also name third-party properties (Battlestar Galactica, Twilight).

### 7.4 Map and layout

- `office.tmj` contains no show names. Spawn-point names are generic job titles.
- `tools/mapgen/build_map.py` describes the layout as a "show-accurate" Dunder Mifflin floor plan and names rooms after characters (see 4.6).
- `tools/gen-b99-map.cjs` targets a second show (Brooklyn Nine-Nine, "Captain Holt") and says cast likenesses are planned. Not shipped.

### 7.5 Assessment for the rebuild

The cast, the name and the dialogue are separable from the engine. Names and recipes are data (`castRoster.ts`, `CAST_RECIPES`, `CAST_COSTUMES`), the lines are one file, and the icon is generated from one recipe. The engine already supports arbitrary recipes, presets and custom avatars. Replacing the show-derived content is a data change plus a rename; it does not require engine work. Whether to do so is a business and legal decision that should be made before the rebuild, because it determines the product name, icon, default orchestrator name, and all marketing assets.

---

## 8. Problems and rebuild notes

### 8.1 The 2000-line scene component

`OfficeFloor.tsx` is one component whose single effect closes over the Pixi app, the map, seat tables, six behaviour directors, three hit-test props, two polling loops, the envelope system, the season decor and the recovery logic. Nothing in it can be unit-tested; the existing tests cover only the extracted pure modules (`glRecovery`, `seasonPlan`, avatar bytes). State shared between setup and cleanup travels on `(app as any).__*`.

Do differently:

- Make the scene a plain TypeScript class or module with no React import: `createOfficeScene(canvasHost, deps) -> { setAgents, setSelection, setSeason, setLocale, setPaused, resize, destroy }`. React owns a 30-line wrapper that calls those methods.
- One module per director (cafeteria, coffee, errands, boss aura, board choreography), each a state machine with `update(dt, world)` and injected randomness and clock so it can be tested headless.
- Replace `setTimeout` beats with ticker-driven timers so pause and teardown are automatically correct.
- Put every tile coordinate in the map as named objects (stands, board anchors, machine, sink, tray, clickable regions). The component should contain no tile literals.

### 8.2 React/Pixi coupling

- Language change rebuilds the scene. Pass strings in through a setter instead and re-label bubbles.
- GL recovery rebuilds by bumping React state, discarding all positions. Keep simulation state (seat map, positions, activities, cups) separate from the renderer so a renderer rebuild is a re-attach, not a restart.
- The scene calls `window.cth.*`, the store and UI navigation directly. Inject an interface (`tasksSource`, `messageSource`, `onSelectAgent`, `onOpenTab`) so the scene can run in a test harness or Storybook with fakes.
- Seat assignment is transient. Persist `agentId -> seat name` so desks are stable.
- Remove the clock that calls `window.close()` or put it behind a confirmation.

### 8.3 WebGL context budget

The floor competes with xterm's WebGL renderers for roughly 16 contexts and loses. The recovery code treats the symptom, and its retry cap does not accumulate. Options, in order of preference: (a) render terminals with the canvas or DOM renderer, or share a single WebGL terminal surface, so the floor's context is never evicted; (b) render the floor with Canvas2D — at 544 x 352 logical pixels with under 20 characters this is well within reach and removes the problem; (c) keep WebGL but make the rebuild budget global with back-off and preserve simulation state.

### 8.4 Rendering cost

About 15% of a core at 30 fps for a mostly static picture. Bake the four tile layers into one render texture (or one canvas) at load; cache one texture per GID; render on demand when nothing is animating; drop to a lower tick rate when all agents are seated. Use an integer character scale instead of 1.08.

### 8.5 Sprite set is incomplete

There is no side view and no typing or reading animation, although the frame grid reserves slots for them. Either paint the missing frames or shrink the grid to what exists. Decide the sprite contract (size, rows, columns) first and write it down; the root `DESIGN.md` spec (24 x 24, 4 colours) describes a different sprite.

### 8.6 Status coverage on the floor

`sleeping` and `typing` have no floor representation; `waiting` is indistinguishable from an idle agent at a desk. Define the full status-to-visual table up front (one row per status in the badge enum) and enforce it with an exhaustive `switch`.

### 8.7 Theming gaps

- The scene ignores the theme; every colour is a literal and several are pre-recalibration values. Give the scene a palette object derived from the tokens and a `setTheme` method.
- `tokens.ts` is a stale partial hand-copy (`tileSize = 32`, no dark values, missing statuses, unused `world` colours). Generate CSS and TS from one JSON source.
- The skin axis is half-removed: `season.css` selects on `data-cth-skin`, nothing sets it, so the season CSS variables are undefined. Either delete the axis and rewrite the selectors, or implement it.
- Undefined tokens in use: `--cth-status-idle-tint`, `--cth-radius-*`, `--cth-surface-active`, `--cth-accent-line`. Add a lint that fails on `var(--cth-x)` with no definition.
- Token names encode light-mode colours ("cream", "ink") and are inverted in dark mode. Use role names (`surface-1`, `text-1`, `border-1`).
- No motion, radius, z-index or border-width tokens; all literal.
- No "follow system" theme option.
- Hard-coded rgba in the body background and the `FloorEdge` frame colours do not theme.
- `image-rendering: pixelated` is applied to every `img` and `svg`, which degrades brand logos; scope it to pixel-art elements.

### 8.8 Primitive quality

Inline-style components with JS hover state: no `:hover`/`:focus-visible`/`:active` CSS, sticky hover on touch, no `type` on buttons, no ARIA, a hard-coded `-12px` title margin, an unused accent-path feature in `Icon`. Rebuild with CSS classes or CSS modules and real pseudo-classes; give `PixelButton` `type="button"` by default and pass through ARIA props.

### 8.9 Accessibility

The canvas has no keyboard path, no focusable proxies and no text alternative. Everything clickable on the floor (agents, calendar, boards) needs an equivalent DOM control; that mostly exists elsewhere in the UI, but the canvas itself should carry a label and the hit targets should be mirrored as visually hidden buttons.

### 8.10 Internationalisation

Scene strings bypass i18n (cafeteria lines, board thoughts, board titles, failure notes, `Sleeping`). The app otherwise ships RTL rules and CJK font fallbacks. Move all scene strings to locale files; canvas text uses generic `monospace`, so CJK and Arabic rendering in bubbles depends on the OS font and is untested (unverified).

### 8.11 Map pipeline

The shipped map has diverged from its generator; re-running the generator destroys hand edits. Pick one authority: either the Tiled file is the source and the generator is deleted, or the generator is completed and the map is never hand-edited. Either way add the reachability validator from `gen-b99-map.cjs` as a test on the shipped map, and add the `.tsx` tileset files the map references. `warroom-seat` exists in the map and is unused.

### 8.12 Dead code and stale documents to leave behind

`ToolBubble` class; `Camera.focusOn`; `godOnly` errands and `startSmoking`; `colors.world`; `tools/gen-b99-map.cjs`; the root `DESIGN.md` as a spec; the `brooklyn99` claim in `ATTRIBUTION.md`; `docs/pam-tokens.css` unless the professional skin is being built.

### 8.13 Asset licensing

Before writing code: (1) decide whether the LimeZu sheets may sit in a public repo, and if not, fetch them at build time from a private store or replace the tiles with original art (the whole office uses 3 sheets and about 1600 tile placements; an original 16 px set of perhaps 150 tiles would cover it); (2) add the LimeZu credit to an in-app About screen; (3) add upstream copyright notices for the `shahar061/the-office` and `guppyos` ports, or rewrite those modules — they are small (BFS, a camera, a tile renderer) and a clean rewrite removes the obligation; (4) review brand-mark usage for engines and services; (5) resolve section 7.

### 8.14 Suggested target shape

```
visual/
  tokens/        tokens.json -> generated tokens.css + tokens.ts (light, dark, season)
  primitives/    Panel, Button, Badge, Icon, Portrait   (CSS classes, real pseudo-states)
  avatar/        recipe schema, painter, costumes        (pure, byte-tested)
  scene/
    sim/         world state, seats, pathfinding, directors (no Pixi, no DOM; unit-tested)
    render/      map baker, character view, bubbles, envelopes, decor (renderer-specific)
    theme/       floor definition: map + named objects + palette + cast pack
    index.ts     createOfficeScene(host, deps)
  react/         OfficeFloor.tsx (thin wrapper), FloorEdge
content/
  cast-pack/     names, recipes, blurbs, lines, costumes  (replaceable data, localisable)
```

The split between `sim` and `render` is what fixes the largest problems at once: rebuilds stop losing state, the renderer becomes swappable (Canvas2D or WebGL), directors become testable, and a second floor or a different cast becomes a data change.
