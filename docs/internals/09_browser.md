# The thread's browser

A thread has one browser, which the person and its agent share. The agent works it with the `pl_browser_*` tools; the person works it in the thread's browser panel. One of them has control of a tab at a time.

## Where it lives

- **Tabs and tools**: `packages/api/src/modules/browser/`.
- **The desktop's side**: `browser-guest.ts` and `cdp-relay.ts` in `packages/desktop/src/`.
- **The panel**: `HostBrowserPane.tsx` and `BrowserGuestLayer.tsx` in the frontend.

## How it works

**Two engines, one set of tools.** When the desktop app started the backend and its window is open, a tab is a live page in that window. Otherwise it runs in a headless Chrome, Edge or Chromium and the panel shows its frames. A tab's engine is chosen when it opens and never changes, so being shown or hidden never moves its sign-ins. The two engines keep separate sign-ins, and a streamed tab beside the desktop app says so.

**Hidden is normal.** An agent's tab opens unseen, and the thread carries a mark. The panel opens on it when the person clicks the mark or the agent passes `show`; neither raises the window or takes the keyboard. Where the panel would cover the composer, `show` leaves the mark. A hidden page is parked in the window at almost no opacity with a tiny screencast running, because Chromium stops painting a page that is off screen or minimised, and then every click waits forever.

**The relay is the only way in.** The desktop opens no debugging port. It gives the backend one page at a time over the launcher's IPC, and the backend joins that to Playwright through a loopback socket that takes one connection on a secret path. Other targets and browser-wide commands are refused.

**Control is enforced before the page.** The relay remembers the input it sent, so any other press, but no scroll, is the person's. It then refuses the agent's input and navigation before the page sees them, except releasing what the agent held down.

**Keys stay where they belong.** A press in a page takes the app's keyboard focus. The relay gives it back and replays what the person typed in between. If focus can't return, those keys are dropped, never sent to the page or logged.

**Closing the window** while an agent's turn uses a tab hides it; the last such turn ending closes it. Quitting never waits.
