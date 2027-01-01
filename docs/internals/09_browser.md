# The thread's browser

What this does for a person is in [the thread's browser](../product/browser.md). This page is how it is built.

## Where it lives

- **Tabs and tools**: `apps/runtime/src/host/browser/`.
- **The desktop's side**: `browser-guest.ts` and `cdp-relay.ts` in `apps/desktop/src/`.
- **The panel**: `HostBrowserPane.tsx` and `BrowserGuestLayer.tsx` in `apps/web`.

## How it works

**The relay is the only way in.** The desktop opens no debugging port. It gives the backend one page at a time over the launcher's IPC, and the backend joins that to Playwright through a loopback socket that takes one connection on a secret path. Other targets and browser-wide commands are refused.
