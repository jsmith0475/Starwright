# Screen kit

A themable set of screens for a later game built on Starwright's engine. It is not part of Starwright's own screens
(yet). Everything a player sees is set by a **theme**: colours, faces, line weights, frames and corners, spacing,
motion, the globe's drawing style and every word on screen. What a screen does is not: which controls exist, their
order, and what keys, mouse and actions do stay the same under every theme, and the browser suite checks that.

Two themes ship:

- **Plain** (`themes/plain.js`), the neutral default: charcoal, bone text, a pale lime accent, square frames with a
  rule along the top, the system sans and mono. It is meant to look like nothing in particular, and in particular
  not like Starwright (slate, teal and amber, rounded corners).
- **Daylight** (`themes/daylight.js`), a test theme that changes every group a theme can change (paper and ink,
  serif type, rounded frames, small capitals, dashed globe, different words), to prove a whole new look is a theme
  file and not a rewrite.

## Try it

From the game folder with the local server running (`start.command`), open
`http://localhost:8642/kit/index.html`. Or build one file that opens straight from disk:

```sh
node tools/kit/bundle.mjs .build/kit-preview/index.html
```

Address options: `?screen=console|roster|map|file|lines`, `?theme=plain|daylight`, `?seed=N`, `?still=1`
(clock held, for pictures). Keys: **T** changes the theme, **Shift+1..5** picks a screen.

| Screen | What it shows | Keys and mouse |
| --- | --- | --- |
| Operations (`console.js`) | Clock, departures list, globe map, details, log | Space hold or release; 1 to 4 jump to a region; ? key list; Up/Down, J/K, Home/End on the list; MX back and forward buttons step; thumb wheel steps |
| People (`personcard.js`) | Generated travellers and a card for the chosen one | Up/Down, Home/End; back and forward buttons; thumb wheel steps one at a time |
| Map (`mapview.js`, `globe.js`) | Line-drawn globe, graticule, orbits, sites | Arrows turn (Shift for 15°); + and − zoom; 0 resets; [ and ] step sites; Enter picks; drag turns; wheel zooms; thumb wheel turns; pinch zooms |
| Records (`filepanel.js`) | A record viewer with reference, sender, audience, date and pages | Up/Down in the list; Enter opens; Page Up/Down or Left/Right turn pages; Esc closes; back and forward buttons turn pages |
| Line kit (`hudlines.js`) | Rules, scales, readouts and gauges | Buttons nudge the sample values |

No key uses Cmd, so browser shortcuts are untouched, and keys are ignored while typing in a field.

## Writing a theme

Copy `themes/plain.js`, give it a new `id` and `name`, and change what you like. `validateTheme()` in
`js/theme.js` lists anything missing or out of range, including every text and background pair that falls short
of WCAG AA contrast. Every word on screen is a key in `WORDING_KEYS`; a theme must give all of them. Register it
in `js/gallery.js` to see it. Screens read the theme only through `--k-*` custom properties, data attributes on
the theme root (`data-corner`, `data-panel-border`, `data-density`, `data-globe-style`) and `t('key')`, so no
screen code changes.

Rules for screen code: no literal colours (a unit test fails on any), every word through `t()`, named exports only,
imports only from other kit files, and no two modules with the same top-level name (the single-file build stops).

## Tests

- `node --test tests/unit/kit_*.test.js`: themes
  complete and readable, colours kept clear of look-alike palettes, no literal colours, every `--k-*` property and
  word key known, globe projection and orbit maths against hand-worked values, the people generator repeatable, and one thumb-wheel notch giving one step however few pixels the screen reports.
- `node tests/e2e/kit.mjs`: every screen under every theme: a picture compared with the baseline for this machine
  (`tests/e2e/kit_baselines/<platform>-dpr<N>/`, `KIT_UPDATE_BASELINES=1` to rewrite), the same controls in the same
  Tab order and the same results from the same input after a theme swap, WCAG AA contrast measured on the page,
  keyboard, MX back and forward buttons, thumb wheel, wheel and drag, and a retina canvas check.
- `tests/unit/content_fence.test.js`: fails if a protected third-party name or term appears in any file of the
  repository. It holds only hashes of the terms (`tests/fence/terms.json`); `tools/fence/hash_terms.mjs` makes them.

The sample people, places, records and schedules are invented and generated from a seed.
