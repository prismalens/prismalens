# Threads, the box and the panel

Adds to [GUIDELINES.md](GUIDELINES.md).

## Sidebar
- Two lines, one set of slots, 50 px; a phone may use another height, the same for every row. First: status, title, time. Second: project, pull request, agent.
- A group is a loose set of threads with no owner; any joins or leaves. A row shows only its own thread's state. Who started a thread never nests, sinks or marks a row.
- Groups nest to any depth but show on one level: each heading carries its path, cut in the middle, never its own name; rows are never indented. A folded group shows one mark, its most pressing thread's.
- The bar above always shows both counts, waiting and failed, and Next; the browser tab's title carries the waiting count, which holds only requests and questions. Order holds while the pointer or focus is in the list.
- The project is named on every row. A merged pull request shows only in the box.

## Box
- Blocks, top to bottom: Workspace, Code, Agents, each with a label and a thin divider. Rows are one line, 28 px, taller on a phone. A thread with several pull requests leads with the same one here and on its sidebar row.
- Only the sub-agent list under Agents changes length: seven rows at most, the last "N more".
- The box lists sub-agents and no threads; the sidebar lists threads and no sub-agents.
- Drag a label or its grip to reorder, or use Space and the arrows. Right-click chooses what shows, with Reset. It holds everywhere.
- Every thread shows the same `data-block`s in the same order: design matrix `boxBlocks` (rule 25).

## Panel
- Closed until opened, and never a home for facts: there is no Details or Project tab. `+` offers every tab type. Each sub-agent, pull request, file and page opens as its own tab.

## Requests
- A row says that it waits, never what it asks. Rest on it for 350 ms, or press Space, to open its request beside it; it stays 300 ms after you leave. Its first 400 ms ignore presses.
- Choices are radio marks or checkboxes, with a text field when any answer will do. One pick sends; several wait for Send. On a phone the row opens the thread, with the request at its foot.
- In the thread a question sits on the message box, and the box is its free answer: it says so, and what is typed is sent with any choice ticked. On an approval, typing declines with that reason.

## Judging

Three criteria beside the eight in [JUDGE.md](JUDGE.md), scored its way. Each judge has its own copy of the app. Judge a dozen waiting before answering any, and sub-agents where they have results.

9. **Groups**
   - a. Three groups deep, each heading says where it stands and no row is indented.
   - b. A folded group's mark is its most pressing thread's, at any depth.
   - c. No row says what another thread does, waits for or started.
   - d. A thread joins, leaves and starts a group by drag, right-click, keyboard and (390 px) touch, with Undo.
   - e. A group renames, nests, moves and ungroups without losing a thread.
10. **The box**
   - a. The three blocks stand in order on every thread.
   - b. Each failing row shown carries its fix.
   - c. It lists no thread, and nothing the sidebar or header already says.
   - d. Reorder, hide and Reset work by pointer, keyboard and (390 px) touch, and last on the next thread.
   - e. At 800 and 390 px it opens in one press, its button marked when a row inside fails or needs attention.
11. **Sub-agents**
   - a. The list shows the whole tree, live ones first.
   - b. Each result is on its row, enough to tell two with one name apart.
   - c. Its page shows that result in full.
   - d. Search finds a word of a result.
   - e. It opens with its path, and Back returns to the same query, scroll and row.

## Not built yet
Today the sidebar has no groups and a Needs you list on top, the panel holds Details and Project, and the box marks no blocks for rule 25. The change that builds a part drops it here and replaces bar items 1.1, 1.2 and 21.6, the `threads.flat` lens and its guard.
