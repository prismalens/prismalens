# App guidelines

The app's counterpart to the site's `design/GUIDELINES.md` in `prismalens/prismalens.io`. It inherits rules 8 to 15. Review: `JUDGE.md`.

Before a UI PR, run `pnpm --filter @prismalens/frontend ui:check:static`.

## Judgement rules

1. **Vocabulary.** A *thread* is any conversation with an agent, whoever started it. A *trigger* is what started it: you or a schedule. A *run* is one agent session in a thread. A *project* is code the agent works in.
2. **A count comes before the name it counts**, so truncation cuts the name.
3. **One thing calls for attention.** What waits for you tops the list, marked there and counted in the tab's title. Colour marks only state, or a project's sign, never in a state's tone.
4. **A finding is qualified where it is stated.** A cause that rests on code alone says so beside it; "likely" is never dropped.
5. **The sidebar is the thread list**, the same on every page: Search and New, then pinned threads, groups, the rest and closed Settled. Below 1280 px it folds to a labelled rail; on a phone it is a Menu drawer.
6. **The thread page is transcript first.** A thread with a run opens on its transcript. Its facts live in the floating box. Completion never moves a reader or steals focus.
7. **Every async surface has a loading, content and empty or failed state.**
8. **No glow;** only floating layers are translucent.

## Every surface

On every page, list, card, box, panel and dialog, at every width.

- **Nothing to show, nothing shown.** An absent fact has no row, "No …" or zero. "No project" is a fact. Loading is a grey bar; failed reads and empty pages say so. A list row's absent slot is blank.
- **What is on screen holds still.** While an agent works or a state changes, nothing shown moves, resizes or leaves. News fills room already there or joins the end; what ended leaves at your next press.
- **Said once.** A fact appears once on the whole screen, not once per surface. Only a list row may share facts with the page it opens, where the page acts on them. A control acts where it stands: a button that only opens another control goes. "N more" opens the rest.
- **One look per state.** A state has one icon, colour and name everywhere. Red: failed or blocked. Amber: waits for you or needs attention. Green: healthy. Grey: draft or absent. Bold: wants you; bright: unread; read recedes. A total equals its shown parts, and two surfaces never disagree.
- **A problem carries its fix** on its own row, as plain coloured words.
- **Every way in.** An item offers the same actions on every surface, by hover, right-click, keyboard and touch. Focus never falls to the page; Back returns to the same place.
- **Aligned, with one thing first.** Text shares its left edges, numbers their right. The eye lands first on what matters most, and nothing is cut, covered or overlapped.

## Enforced rules

Plugin headers cite these numbers.

10. No em dashes, sparkles, trailing arrows or uppercase mini-headings: `scripts/ui-gates.sh`.
12. One status per row, from `thread-status.ts` in `@prismalens/wire`: `shell/ThreadListView.test.tsx`.
13. Tokens only, from `styles/tokens.css`: Biome plugin `token-colours.grit` and `nursery/noTailwindRawColors`.
14. Edges are hairlines, not borders: `hairline-edges.grit`, `scripts/lint-look.sh`.
15. One spinner, `shared/Ring` (`shared/RingTick` when the work ends in a tick or a cross): `one-spinner.grit`.
16. One page header, `shell/PageHeader`, or managing `settings/PageTop`: `one-page-header.grit`.
17. Tool calls fold to one line per group: `Transcript.test.tsx`.
18. Reduced motion shows the final state.
19. AA contrast, a visible focus ring, targets of 24 px, no sideways scroll at 390 px except a row marked `data-scroll-x`. On touch a button draws 36 px in a 48 px tap area.
20. From 768 px no window scrolls whole: not the document, not a dialog's box; a region inside scrolls (`DialogBody`).
21. Only `shared/Confirm` imports the alert dialog: `one-confirm.grit`.
22. The rows of a list share one height, whatever their state. A conversation, prose and card grids are not lists.
23. Pointing at a row never moves, narrows or covers its title.
24. A state's mark has one colour on every page of a theme.
25. Agent, project and code host marks: 14 px in list rows, menus and the message box; 16 in page rows; 20 in Settings lists and page titles (`size`, `shared/mark-size`). Larger: only a project's sign, in the project list and page title (`LARGE_SIGN`).
26. No new raw button, key, input, alert, `<pre>`, title or spin: `scripts/shared-ui.ts`.

Plugins live in `biome-plugins/`. A plugin's exclusions in `biome.json` only shrink; a new one names its reason in the PR. `nursery/noTailwindRestyledComponents` keeps classes on a design-system component to layout only.

Threads add [THREADS.md](THREADS.md).

## Dialogs

| Need | Use |
| :- | :- |
| It can be undone | Do it, then a notice with Undo |
| PrismaLens needs an answer | A request on the thread, never a dialog |
| It loses work, stops an agent or lowers safety | `shared/Confirm` |
| The person fills something in | `shared/FormDialog` |
| A quick look or pick | Popover or menu |

- The title asks with verb and thing; the body says what is lost and stays. The button repeats the verb, "Cancel" to its left.
- Red, focus on Cancel: only for permanent loss or lower safety.
- Escape and an outside click cancel, except while working. A failure shows inside; the same button retries.
- Focus returns to the opener or the next control. Mod+Enter submits; typed text asks first.
- One at a time. A typed word only to reset the app.

## Shared components

Use these, never a variant.

| Need | Component |
| :- | :- |
| Empty, loading or failed state | `shared/State` (`Empty`, `Loading`, `Problem`, `Blank`) |
| Page top bar | `shell/PageHeader` |
| Thread row and its mark | `shell/ListRow`, `shell/ThreadStatus` (`StatusMark`) |
| Working indicator | `shared/Ring` |
| Composer | `thread/Composer` (Home wraps it in `home/HomeComposer`) |
| Search palette | `shell/SearchHost` |
| List, tabs, menu, write | `pnpm registry ls behaviour` |

## Basic parts

A basic part (dialog, menu, combobox) lives in `src/components/ui/`. Only that folder imports a behaviour library (`@ui-sdk/*`, `@radix-ui/*`, `radix-ui`, Base UI); everything else imports the part. `import-rules.cjs` fails any other import, with one exception it names: `lib/toast.ts` may `import type` the toast queue's types; `library-outside-ui.cjs` lists the files still to move, and only shrinks.

A part is three files: `<part>.tsx`, `<part>.stories.tsx` and `<part>.behaviour.ts`.

| A part | How |
| :- | :- |
| Exports | Named, one per element of its ARIA pattern (`Dialog`, `DialogTrigger`, `DialogContent`), composed by the caller |
| Look | Its own, from tokens and the `data-float` kinds. `className` is layout only; a variant is a typed prop (`size`, `danger`) |
| Another element | `render`, where the part's props include it: `<MenuTrigger render={<Button />}>`. The element gets the part's props and ref and puts them all on one DOM element |
| Test ids, `aria-*` | Passed on to the element with the role. A part keeps the test ids of the one it replaces |
| Props | Its element's DOM props and the extras it names (`src/components/ui/part.ts`), never the library's types, so the library can change under it |
| Never | Fetches, reads a store, knows a route or a shortcut, or imports above `ui/` |

Its keyboard and focus table is the `rows` of its `ui-<part>` behaviour: `pnpm registry brief ui-dialog`. Each row is one story. The story's `name` states the row and ends in `@behaviour:ui-<part>#<row>`; its `play` tests the row with the browser's own keys (`input()` in `src/test/story.ts`) and asserts which element has focus, what is chosen and what is in the document. A story without a `play` draws a state: default, long content, disabled items, nested, in a scrolled container.

A table covers how the part opens, its name and ARIA, where focus goes on opening and on each way of closing, its arrows, Home, End and typing, disabled items, use inside a dialog, long content and a scrolled container. Where focus lands depends on how the part was opened, so a row about focus or closing is tried after a key opened the part and after a click did.

`pnpm --filter @prismalens/frontend test:stories` runs every story in Chromium; `pnpm --filter @prismalens/frontend storybook` shows them.

Worked example: [the dialog's stories](../src/components/ui/dialog.stories.tsx). `EscapeReturns` is one row and its test.

## Recipes

- **A new trigger kind:** add it to `TriggerKind` and `TRIGGER_WORD` in `lib/trigger.ts`, plus a gallery state that shows it.
- **A new page:** a route under `routes/_authenticated/`, `PageHeader`, and a look at it at every width.
- **A new empty state:** `Blank` or `Empty`, and one action that fills it.
