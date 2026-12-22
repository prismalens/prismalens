# Threads, the box and the panel

One rule covers every surface: **the shape never changes, only its values do.** Someone who looks forty times a day sees what differs because nothing else moved. A rule stated for one surface holds on all: sidebar, box, panel, sub-agent list, thread header and phone.

## Shape
- An absent fact keeps its place as a dim "No …"; a loading one is a grey bar, never "none". A count of zero stays, dimmed.
- A row says that it waits, never what it asks. Its question or command opens beside it.
- A fact appears once in a view. A problem carries its fix on its own row, as plain coloured words; a button that only opens the real control goes.
- One icon carries the state, on the same spot. Red: failed or blocked. Amber: waits for you. Green: a healthy pull request. Grey: draft. Merged shows only in the box. Bold: wants you; bright: unread; read recedes.

## Sidebar
- Two lines, 50 px, one set of slots. First: status, title, time. Second: project, family count, pull request, agent.
- Started threads nest under their starter, 14 px a level for four levels, to any depth, joined by a line. A closed family shows its open count and its worst state, needs you, failed, unread, then working; pressing that goes to the thread. Paging counts top rows.
- The bar above always shows both counts, waiting and failed, and Next. Order holds while the pointer or focus is in the list.
- The project is named on every row, so no thread is asked about without its home.

## Box
- Blocks, top to bottom: Workspace, Code, Agents, each with a label and a thin divider. Rows are 28 px, one line.
- Only the list under Agents changes length: seven rows at most, the last "N more".
- Drag a label or its grip to reorder, or use Space and the arrows. Right-click chooses what shows, with Reset. The choice holds on every thread.
- Sub-agents belong here and in the panel, never in the sidebar.

## Panel
- Closed until opened, and never a home for facts: there is no Details or Project tab. `+` offers every tab type. Each sub-agent, pull request, file and page opens as its own tab.

## Requests
- Rest on a row for 350 ms, or press Space, to open its request beside it; it stays 300 ms after you leave. Presses in its first 400 ms do nothing.
- Choices are radio marks or checkboxes and a text field. One pick sends; several wait for Send. On a phone the row opens the thread, with the request at its foot.
- Hover, right-click, keyboard and touch reach the same actions on every kind of item.

## Checks
The design matrix counts these per state; `ui-budget.json` holds each count, which only falls.

22. Every row of a list has one height, whatever its state: `rowHeights`.
23. Pointing at a row never moves or shortens its title: `hoverShifts`.
24. One state has one colour wherever a page shows it: `stateLooks`.
25. The box shows the same `data-block`s in the same order on every thread: `boxBlocks`.

Everything else here is judged.

## Judging
A change to the sidebar, the floating box, the right panel or the sub-agent list is scored on the nine criteria in `src/registry/closed/judge.ts`. Each has its question and what 5, 8.5 and 10 look like; score between them by naming what is missing. Beside each score write behind, at par or ahead of the reference: 8.5 needs at par, 10 needs ahead.

Use the running app, never screenshots alone. Give each judge its own copy, because answers and settles change it. Scenes, in this order:

1. **Switch.** Open six unlike threads in turn: a starter with many threads, one that failed, one that waits, one with a failing pull request, one with no project, one with many sub-agents. Write what changed and what moved.
2. **Clear.** Answer three requests, one by keyboard only.
3. **Find.** What failed and why; what finished unread; one sub-agent by its result.
4. **Crowd.** A dozen threads waiting at once.
5. **Fold.** Sidebar closed, panel open, 800 px and 390 px, dark and light.
6. **Slow.** Three seconds a request.

A row or block that moves, resizes or vanishes without a reason you can name caps criterion 1 at 7. A fact, count or colour that differs between two surfaces caps criterion 4 at 7. An untested scene leaves its criteria unscored.

## Not built yet
Today the sidebar lists threads flat with Needs you on top, the panel holds Details and Project, and the box marks no blocks, so rule 25 finds none. The change that builds each part drops it from this list and replaces what describes the old one: bar items 1.1, 1.2 and 21.6, the `threads.flat` lens and its guard.
