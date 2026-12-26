# App guidelines

The app's counterpart to the site's `design/GUIDELINES.md` in `prismalens/prismalens.io`. It inherits rules 8 to 15. Review: `JUDGE.md`.

Before a UI PR, run `pnpm --filter @prismalens/frontend ui:check:static`, and `ui:check` when a screen changes: it runs the design matrix and lets no count in `ui-budget.json` rise.

## Judgement rules

1. **Vocabulary.** A *thread* is any conversation with an agent, whoever started it. A *trigger* is what started it: you, an alert, a webhook or a schedule. A *run* is one agent session in a thread; a *report* is what a run concludes. A *project* is code the agent works in. Never "incident" for a thread the user started, nor "investigation" for a run.
2. **A count comes before the name it counts**, so truncation cuts the name.
3. **One thing calls for attention.** What waits for you tops the list, marked on its row and counted in the tab's title. Colour marks only state.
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

9. Empty-state text is five words or fewer: `scripts/ui-gates.sh`.
10. No em dashes, sparkles, trailing arrows or uppercase mini-headings: `scripts/ui-gates.sh`.
11. Only alerts fire (a webhook event arrives, a schedule runs): `lib/trigger.ts` `isEvent`, tested in `run/run-labels.test.ts`.
12. One status per row, from `thread-status.ts` in `@prismalens/contracts`: `shell/ThreadListView.test.tsx`.
13. Tokens only, from `styles/tokens.css`: Biome plugin `token-colours.grit` and `nursery/noTailwindRawColors`.
14. Edges are hairlines, not borders: `hairline-edges.grit`, `scripts/lint-look.sh`.
15. One spinner, `shared/Ring` (`shared/RingTick` when the work ends in a tick or a cross): `one-spinner.grit`.
16. One page header, `shell/PageHeader`, `run/IncidentHeader`, or managing `settings/PageTop`: `one-page-header.grit`.
17. Tool calls fold to one line per group: `Transcript.test.tsx`.
18. Reduced motion shows the final state: design matrix frame `frames-live-reduced`.
19. AA contrast, a visible focus ring, targets of 24 px, no sideways scroll at 390 px except a row marked `data-scroll-x`: design matrix with `ui-budget.json`. On touch a button draws 36 px in a 48 px tap area (`tapOverlaps`).
20. From 768 px no window scrolls whole: not the document, not a dialog's box; a region inside scrolls (`DialogBody`). Design matrix `windowScroll`, budget 0.
21. Only `shared/Confirm` imports the alert dialog: `one-confirm.grit`.
22. The rows of a list share one height, whatever their state: design matrix `rowHeights`. A conversation, prose and card grids are not lists.
23. Pointing at a row never moves, narrows or covers its title: design matrix `hoverShifts`.
24. A state's mark has one colour on every page of a theme: design matrix `looks`.
25. Agent, project and code host marks: 14 px in list rows, menus and the message box; 16 in page rows; 20 in Settings lists and page titles (`size`, `shared/mark-size`).
26. No project, terminal, command and script each have one icon, from `shared/signs`: `one-sign.grit`. On a script's row that icon is the Run control.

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
| Page top bar | `shell/PageHeader`, `run/IncidentHeader` |
| Thread row and its mark | `shell/ListRow`, `shell/ThreadStatus` (`StatusMark`) |
| Working indicator | `shared/Ring` |
| Composer | `thread/Composer` (Home wraps it in `home/HomeComposer`) |
| Search palette | `shell/SearchHost` |
| List, tabs, menu, write | `pnpm registry ls behaviour` |

## Recipes

- **A new trigger kind:** add it to `TriggerKind`, `TRIGGER_WORD`, `TRIGGER_ICON` and `ORIGIN_WORD` in `lib/trigger.ts` (`ALERT_SOURCES` if alerts use it), plus a design-matrix state that shows it.
- **A new page:** a route under `routes/_authenticated/`, `PageHeader`, and a design-matrix state at every width.
- **A new empty state:** `Blank` or `Empty`, and one action that fills it.
