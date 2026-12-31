# Ship a feature as a preview

An add-on that isn't finished ships switched off, on Settings, Previews. A screen that replaces another is never one. Migrations run whatever the switch says.

1. **Declare it.** `pnpm new preview <id>`. `turnedOff.says` tells the person what happens to data and running work; `stopsWork` makes the page ask first. `leaves.when` says what must be true to leave; `leaves.tracks` is a public issue, if it has one, and the page links it.
2. **Mark its ways in.** A contract route: `.meta({ preview: "<id>" })`. A plain controller: `@PartOfPreview("<id>")`. An agent tool: `preview` in its `defineTool`. A settings row or page: `preview` on its entry. Other screens: `usePreview("<id>")`.
3. **Check where work is accepted.** Await `previews.isOn("<id>")` in anything that skips those: a raw listener on each request, a queued job, an approval when it is applied. Inside a transaction use `readPreview(tx, "<id>")`. An existing operation that gains a field ignores it, and omits it from answers, while off.
4. **Follow it.** `previews.follow("<id>", { start, stop })` for a port, timer or process. `start` throws when it didn't open. `stop` then runs too, so keep the reason somewhere it doesn't clear. `stop` also runs at each start of PrismaLens while off, so it must cope with nothing running, and it cancels work still waiting.
5. **Test both ways**, by writing the setting `preview.<id>`: off, nothing shows and every way in refuses; on, off and on again, the data is still there.

A switch that can't be read counts as off. No agent tool or command turns one on.

To leave: delete the entry, and every mark stops compiling until it is removed. Never reuse the id.
