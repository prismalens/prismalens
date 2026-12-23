# Threads, the box and the panel

What threads add to [GUIDELINES.md](GUIDELINES.md).

## Sidebar
- Two lines, one set of slots, 50 px; a phone may use another height, the same for every row. First: status, title, time. Second: project, family count, pull request, agent.
- Started threads nest under their starter, 14 px a level for four levels, to any depth, joined by a line. A closed family shows its open count and its worst state, needs you, failed, unread, then working, with a failure kept beside a request; pressing that goes to the thread. Paging counts top rows.
- The bar above always shows both counts, waiting and failed, and Next; the browser tab's title carries the waiting count, which holds only requests and questions. Order holds while the pointer or focus is in the list.
- The project is named on every row. A merged pull request shows only in the box.

## Box
- Blocks, top to bottom: Workspace, Code, Agents, each with a label and a thin divider. Rows are one line, 28 px, taller on a phone. A thread with several pull requests leads with the same one here and on its sidebar row.
- Only the list under Agents changes length: seven rows at most, the last "N more".
- Drag a label or its grip to reorder, or use Space and the arrows. Right-click chooses what shows, with Reset. The choice holds on every thread.
- Sub-agents belong here and in the panel, never in the sidebar.
- Every thread shows the same `data-block`s in the same order: design matrix `boxBlocks` (rule 25).

## Panel
- Closed until opened, and never a home for facts: there is no Details or Project tab. `+` offers every tab type. Each sub-agent, pull request, file and page opens as its own tab.

## Requests
- A row says that it waits, never what it asks. Rest on it for 350 ms, or press Space, to open its request beside it; it stays 300 ms after you leave. Presses in its first 400 ms do nothing.
- Choices are radio marks or checkboxes, with a text field when any answer will do. One pick sends; several wait for Send. On a phone the row opens the thread, with the request at its foot.
- In the thread a question sits on the message box, and the box is its free answer: it says so, and what is typed is sent with any choice ticked. On an approval, typing declines with that reason.

## Judging

Three criteria beside the eight in [JUDGE.md](JUDGE.md), scored its way. Each judge has its own copy of the app: answers and settles change it. Judge a dozen waiting before answering any, and sub-agents in a thread whose sub-agents have results.

9. **Families**
   - a. Each level reads as inside the one above.
   - b. A closed family shows its count, its worst state and any failure.
   - c. Pressing that state opens the thread it stands for.
   - d. A nested thread that is pinned, settled or found by search names its starter.
   - e. The order inside is needs you, failed, unread, working, rest, a closed family by its worst member.
10. **The box**
   - a. The three blocks stand in order on every thread.
   - b. Each failing or blocked row shown carries its fix.
   - c. With a dozen waiting, a failure still has a row.
   - d. Reorder, hide and Reset work by pointer, keyboard and (390 px) touch, and last on the next thread.
   - e. At 800 and 390 px it opens in one press, its button marked when a row inside waits, fails or needs attention.
11. **Sub-agents**
   - a. The list shows the whole tree, live ones first.
   - b. Each result is on its row, enough to tell two with one name apart.
   - c. Its page shows that result in full.
   - d. Search finds a word of a result.
   - e. It opens with its path, and Back returns to the same query, scroll and row.

## Not built yet
Today the sidebar lists threads flat with Needs you on top, the panel holds Details and Project, and the box marks no blocks, so rule 25 finds none yet. The change that builds each part drops it from this list and replaces what describes the old one: bar items 1.1, 1.2 and 21.6, the `threads.flat` lens and its guard.
