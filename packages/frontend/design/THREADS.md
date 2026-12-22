# Threads, the box and the panel

One rule covers every surface: **the shape never changes, only its values do.** A rule stated for one surface holds on all: sidebar, box, panel, sub-agent list, thread header and phone.

## Shape
- An absent fact keeps its place as a dim "No …"; a loading one is a grey bar, never "none". A count of zero in the bar stays, dimmed. A sidebar row leaves an absent slot blank, and its neighbours never move into it.
- A row says that it waits, never what it asks. Its question or command opens beside it.
- A fact appears once on a surface, except a row's project. A problem carries its fix on its own row, as plain coloured words; a button that only opens the real control goes.
- One icon carries the state, on the same spot. Red: failed or blocked. Amber: waits for you or needs attention; the waiting count holds only requests and questions. Green: a healthy pull request. Grey: draft. Merged shows only in the box. Bold: wants you; bright: unread; read recedes.

## Sidebar
- Two lines, one set of slots, 50 px; a phone may use another height, the same for every row. First: status, title, time. Second: project, family count, pull request, agent.
- Started threads nest under their starter, 14 px a level for four levels, to any depth, joined by a line. A closed family shows its open count and its worst state, needs you, failed, unread, then working, with a failure kept beside a request; pressing that goes to the thread. Paging counts top rows.
- The bar above always shows both counts, waiting and failed, and Next; the browser tab's title carries the waiting count. Order holds while the pointer or focus is in the list.
- The project is named on every row, so no thread is asked about without its home.

## Box
- Blocks, top to bottom: Workspace, Code, Agents, each with a label and a thin divider. Rows are one line, 28 px, taller on a phone. A thread with several pull requests leads with the same one here and on its sidebar row.
- Only the list under Agents changes length: seven rows at most, the last "N more".
- Drag a label or its grip to reorder, or use Space and the arrows. Right-click chooses what shows, with Reset. The choice holds on every thread.
- Sub-agents belong here and in the panel, never in the sidebar.

## Panel
- Closed until opened, and never a home for facts: there is no Details or Project tab. `+` offers every tab type. Each sub-agent, pull request, file and page opens as its own tab.

## Requests
- Rest on a row for 350 ms, or press Space, to open its request beside it; it stays 300 ms after you leave. Presses in its first 400 ms do nothing.
- Choices are radio marks or checkboxes, with a text field when any answer will do. One pick sends; several wait for Send. On a phone the row opens the thread, with the request at its foot.
- An item offers the same actions on every surface, by hover, right-click, keyboard and touch.

## Checks
The design matrix counts these per state; `ui-budget.json` holds each count, which only falls.

22. Every row of a list has one height, whatever its state: `rowHeights`, read on the row's `thread-row-wrap`.
23. Pointing at a row never moves, shortens or covers its title: `hoverShifts`.
24. One state has one colour wherever a page shows it: `stateLooks`.
25. The box shows the same `data-block`s in the same order on every thread: `boxBlocks`.

Everything else here is judged: [JUDGE-THREADS.md](JUDGE-THREADS.md).

## Not built yet
Today the sidebar lists threads flat with Needs you on top, the panel holds Details and Project, and the box marks no blocks, so rule 25 finds none yet. The change that builds each part drops it from this list and replaces what describes the old one: bar items 1.1, 1.2 and 21.6, the `threads.flat` lens and its guard.
