# Settings

What Settings adds to [GUIDELINES.md](GUIDELINES.md).

- **Generated.** A setting is one entry of the `setting` registry kind: its page, group, words, default, scope, store and control. The page, the search and the Changed list all read it, so none is hand-listed. Something with no single value, such as the agent list, registers a panel.
- **One row shape.** The name and the control share the first line. Under the name: the default, then where the value applies. The place beside the control holds one thing at a time: Saving, Undo, Reset or Retry. Every row of a page has one height, except a field that needs the full width.
- **The default is said once.** An untouched row says "Default"; a changed one says what the default is.
- **Scope is said in effect, not storage:** every device, this browser, this computer, each agent. A setting that a project or a thread may override says so.
- **Saved at once.** A choice saves when it is made and offers Undo. Typed text saves on Enter or on leaving the field; an invalid value stays in the field with its reason and is not saved. Only lower safety or a lasting loss asks first (`shared/Confirm`).
- **A failed save stays on its row,** with the reason and Retry, and the control shows the value still in force.
- **Locked shows why:** set by an environment variable, or only on the computer running PrismaLens. The control dims and keeps its value.
- **What it does is in its hint:** the name's hover, focus or tap. A risk is always in view.
- **Flat pages under group labels.** A page has one name, the same in the list, its title and search.

## Judging

Three criteria beside the eight in [JUDGE.md](JUDGE.md), scored its way. Each judge has its own copy of the app, because settings change.

12. **Finding a setting**
   - a. Six settings named by what they do, not by their label, are each found by search in one try.
   - b. The same six are found from the page list without opening a wrong page.
   - c. A search result opens on its row, marked, with focus there; Back returns to the results.
   - d. Each page holds one subject, and no setting could as well sit on another page.
   - e. Every value the app keeps for you has a row, or its row says where it is set.
13. **Default, scope and change**
   - a. Each row shows its default without hovering, right after a change too.
   - b. Each row shows where it applies, and whether a project or a thread can differ.
   - c. A changed row stands out from an untouched one, and all changed settings can be listed together.
   - d. One press undoes the last change to a row, and one resets it, by pointer, keyboard and touch.
   - e. Each hint names the effect, with its unit, range, cost or risk where it has one.
14. **Saving and failing**
   - a. Each change says on its own row that it is saving, then saved, without moving anything.
   - b. With the server refusing or gone, the row gives the reason and Retry, and shows the value in force.
   - c. An invalid value is refused where it is typed, says what is allowed, and is not lost.
   - d. Two quick changes to different settings both hold after a reload.
   - e. A locked setting gives its reason and dims its control, and a settings read that fails is never shown as defaults.
