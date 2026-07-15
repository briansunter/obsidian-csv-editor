# Audit mobile (touch) UX and fix blockers

Status: ready-for-human

Per ADR 0005, the plugin's *runtime* is mobile-compatible, but the *UX* is desktop-shaped: right-click menus, keyboard shortcuts, click-drag selection. Audit what works on iOS / iPadOS / Android and decide what needs touch-equivalent handling.

## Why human-first

UX call about what to support, in what order, and what to leave as "desktop-only feature" (still works in the plugin, just not on mobile). Mobile testing also needs a real device + Obsidian Sync, which is hard for an agent to do unattended.

## Suggested audit checklist

For each feature, record: works as-is / broken / needs touch alternative.

| Feature | Desktop | Mobile expectation |
|---|---|---|
| Open a `.csv` file | Click in file tree | Tap; should just work |
| Select a cell | Click | Tap; should just work |
| Edit a cell | Double-click or type | Double-tap; on-screen keyboard appears |
| Move between cells | Arrow keys, Tab, Enter | Hardware keyboard only; tap is the touch alternative |
| Range selection | Shift+click, click-drag, Shift+arrow | Touch-drag? Long-press start + tap end? |
| Copy / Cut / Paste | Cmd/Ctrl+C/X/V | Long-press → system menu? Toolbar buttons? |
| Right-click context menu | Right-click | Long-press? Toolbar `...` overflow? |
| Sort column | Click header | Tap header; should just work |
| Rename column | Toolbar action | Tap toolbar action; should just work |
| Add row / column | Toolbar button | Tap; should just work |
| Auto-save | Debounced write | No behaviour difference |

## Likely blockers (in priority order)

1. **Right-click context menu** — won't fire on touch. Either: (a) wire `contextmenu` event AND a long-press handler, (b) move every context-menu action into the toolbar (or an overflow `…` button), or (c) accept the regression and document that the context menu is desktop-only.
2. **Range selection** — click-drag and Shift+click depend on mouse events that may not fire correctly under touch. Test specifically with the gestures `react-data-grid` ships with.
3. **Clipboard** — `navigator.clipboard.write/read` requires a user gesture; on iOS Safari it sometimes fails silently. The plugin's clipboard handlers may need a fallback. If `Clipboard.read` is blocked, paste-from-Excel won't work on mobile — accept or work around.

## Acceptance

- A short README section "Mobile support" lists what works and what doesn't.
- The biggest blocker (likely the context menu) has a working touch equivalent OR is documented as desktop-only with no regression in desktop behaviour.
- A test plan exists for opening a non-trivial CSV (≥ 1000 rows) on iOS and iPadOS and confirming editing + auto-save still works.

## Out of scope

- A full touch-native redesign. The goal is "mobile works for the core flow", not "rebuilt for touch."
- Performance optimisation on large CSVs (tracked separately if it becomes a concern).

## Comments

<!-- 2026-07-14 -->
Status stays `ready-for-human`: this remains human/device work. Recording progress so the remaining audit is scoped.

- Runtime mobile-compatibility (ADR 0005) is now actively enforced: `eslint.config.mts` bans Node built-ins and `electron` from `src/` at lint time, and CI runs the gate. See `.scratch/enforce-mobile-compat/`.
- Already shipped toward mobile UX (commit history): an action toolbar, a clipboard fallback, and touch CSS. These narrow the "likely blockers" list above.
- Still needs real device verification on iOS/iPadOS/Android, per this issue's acceptance criteria: the right-click context menu under touch, touch range selection, and `navigator.clipboard` paste-from-external-apps. The README "Mobile support" section documents these as unverified.
- Agents should not self-close this — it requires a device + Obsidian Sync, which is the reason it is human-first.
