# Parts of a surface

A surface may say, before it is built, everything on it:

- `parts`: each thing it shows, with `why` it is there, its `states`, each naming the gallery case that draws it, and in `reach` what hover, press, menu, drag, keys and touch do. A way that does nothing says why: "Nothing: it is a control". A state named `absent` draws nothing.
- `leftOut`: what it deliberately does not show, and where that is instead.

The `partsAnswered` guard fails a state with no case and a way in with no answer. To give a screen parts:

1. Write `parts` in its `*.surface.ts`; `packages/frontend/src/components/thread/box/details.surface.ts` is the example.
2. Type the gallery's cases `CaseOf<typeof thatSurface>`, so a missing case does not compile, and draw each one.
3. Put `data-part` and `data-is` on what draws each part.
4. Copy `packages/frontend/src/components/thread/box/details.parts.test.tsx`, which draws every case and finds every state in it.
