# Judging a UI change

How a UI change is reviewed beyond `pnpm --filter @prismalens/frontend ui:check`. The checks catch what can be measured; this file covers what needs judgement, cheaply and the same way each time. `GUIDELINES.md` holds the rules; `CONTRIBUTING.md` (UI changes) says which review a PR needs. The bar's category list and the judging kit come from the bar issue (#1101): `pnpm registry render bar` prints the categories and `pnpm registry judge-pack` assembles a kit.

## What a judge sees

- Native-resolution screenshots from `pnpm --filter @prismalens/frontend ui:shots` (every screen and state at 1280, 768 and 390 px, dark and light). Crop, never shrink.
- `measures.md`, written from the same run: axe AA contrast, targets under 24 px, clipped text, sideways scroll, console errors. Judges use these, never an estimate from pixels.
- Reference screenshots and calibration anchors supplied with the kit. A judge scores the references first, blind; the app is never scored against an absent baseline.

## Rubric

Each criterion is five tests. Do every test in the running app, on every surface the change touches, and write holds or breaks with a shot and every place it breaks. One break, at any width or theme, breaks the test; how bad it is goes in the note, not the score. Name a test you could not do and mark its criterion provisional.

**Score = 9, less 0.5 for each test that breaks.** Add 0.5 or 1 only when all five hold and you name what beats the reference. Never adjust by feel. A fault counts once: in criterion 9, 10 or 11 if one names it, else in the first test it fits. The bar is 8.5 on every criterion, so at most one test breaks, fixed or accepted by name in the PR.

1. **Constant shape**
   - a. Open six unlike items in turn: no part moves, resizes, appears or vanishes; a button that cannot apply dims.
   - b. Answer, settle or fail one: its row keeps its height and slots, and the rows beside it stay while the pointer is there.
   - c. Every absent fact shows a dim "No …" in its place.
   - d. At three seconds a request, switch items: what was on screen stays, and what is missing is a grey bar.
   - e. At 390 px, all rows of one list or box have one height.
2. **What needs me**
   - a. With a dozen waiting, each is counted, marked on its row and visible through any fold.
   - b. Each names the project it is in.
   - c. Each failure gives its reason without opening it; a hover counts.
   - d. Finished and unread differs from finished and read.
   - e. Three can be cleared in a row without leaving the item being read.
3. **Said once**
   - a. No fact appears twice on one row, card, box or header.
   - b. No question can be answered in two visible places at once.
   - c. No control leads only to a second control for the same thing.
   - d. Each "N more" opens the rest.
   - e. No sentence stands where a label, count or icon says it.
4. **One look per state**
   - a. Each state has one icon, colour and name on every surface.
   - b. Each total equals the parts shown beside it, or names the rest.
   - c. A count is the same on every surface, the browser tab's title included.
   - d. No fact about one item differs between surfaces; one may show fewer.
   - e. Colour marks only state, and `measures.md` or a tool finds no contrast fault.
5. **Every way in**
   - a. Right-click on one item lists the same actions on every surface that shows it.
   - b. Everything hover offers is reachable by keyboard.
   - c. After each action, answer, settle, open or close, focus is on a sensible control.
   - d. In each search, the arrows and Enter pick a result, and Back restores the query and place.
   - e. A quick pass over a list opens nothing, and at 390 px no action needs a hover.
6. **Finding my way**
   - a. Each page says where you are, and one step goes back.
   - b. Each thing has one home.
   - c. No label had to be tried to learn what it does; list those that did.
   - d. Each action answers at once and shows what follows.
   - e. At 800 and 390 px all of it is still reachable.
7. **Empty, loading and failed**
   - a. An empty state is five words or fewer, with one action.
   - b. A failure says what happened, with its fix in place.
   - c. Loading never reads as empty.
   - d. What removes or hides something offers Undo or warns first.
   - e. A slow or dropped connection says so.
8. **Hierarchy and taste**
   - a. On each surface the eye lands first on what matters most; name it.
   - b. With a dozen waiting, the other rows still read.
   - c. Left edges, icons and numbers line up to the pixel, measured.
   - d. Nothing is cut, covered or overlapped, at rest or on hover.
   - e. Dark and light both hold.

A change to the sidebar, the box, the panel or sub-agents adds the criteria in [THREADS.md](THREADS.md).

Heuristics (cite the number): 1 Visibility of system status. 2 Match the real world. 3 User control and freedom. 4 Consistency and standards. 5 Error prevention. 6 Recognition rather than recall. 7 Flexibility and efficiency. 8 Aesthetic and minimalist design. 9 Help users recover from errors. 10 Help and documentation.

## Acceptance test for an alert's thread

With every panel closed, at 1280, 768 and 390 px, can an operator tell what is affected, whether the alert still fires, what the agent concluded and what to do next?

## Judges and merging

Two judges, each a fresh delegate given only the files above, never the author's context:

- A strong reviewer model at high effort, read-only.
- A second model from another family.

Where they differ on a test, the one with the shot decides, and the score follows from the merged tests. Disagreements that persist go to the maintainer. A release-shaping UI change needs 8.5 on every criterion after the merge.

## Task walks

When navigation or a whole screen changes, add a stranger walk: a fresh delegate with no context gets five tasks (start a chat; find the thread an alert started; approve what is waiting; find where schedules live; find which project a thread works in) and reports its clicks, wrong turns and **what looked odd, misled or confused it**, not only whether it finished.
