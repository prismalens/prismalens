# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: journeys\terminal-glyphs.spec.ts >> terminal glyphs (audit §4) >> decodes the fixture's color, box drawing, blocks and CJK, and draws each on the cell grid
- Location: e2e\journeys\terminal-glyphs.spec.ts:78:2

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: locator('.xterm-rows')
Expected: visible
Timeout: 3000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('.xterm-rows') with timeout 3000ms
  - waiting for locator('.xterm-rows')


Call Log:
- Timeout 30000ms exceeded while waiting on the predicate
```

# Page snapshot

```yaml
- generic [ref=e1]:
  - generic [ref=e2]:
    - complementary [ref=e3]:
      - generic [ref=e4]:
        - generic [ref=e5]: PrismaLens
        - generic [ref=e10]:
          - button "Fold the sidebar to icons" [ref=e11]
          - button "Hide the sidebar" [ref=e15]
      - generic [ref=e18]:
        - link "Home" [ref=e19] [cursor=pointer]:
          - /url: /new
        - button "Search Ctrl K" [ref=e24]:
          - generic [ref=e28]: Search
          - generic [ref=e29]: Ctrl K
      - navigation "Areas" [ref=e30]:
        - generic [ref=e32]:
          - link "Triggers" [ref=e33] [cursor=pointer]:
            - /url: /automation
          - button "New schedule" [ref=e39]
        - generic [ref=e43]:
          - link "Projects" [ref=e44] [cursor=pointer]:
            - /url: /projects
          - button "Add project" [ref=e53]
        - link "Operations" [ref=e57] [cursor=pointer]:
          - /url: /incidents
        - link "Alerts 30 with no service" [ref=e63] [cursor=pointer]:
          - /url: /alerts?tab=unmapped
          - generic [ref=e68]: Alerts
          - generic [ref=e69]: "30"
      - generic [ref=e72]:
        - status [ref=e73]
        - region "Threads" [ref=e75]:
          - heading [level=2] [ref=e76]:
            - text: Threads
            - generic [ref=e77]:
              - button "Filter" [ref=e78]
              - button "Hide threads agents started" [ref=e80]
          - link "Done Send two helpers now The helper found revision 41." [ref=e86] [cursor=pointer]:
            - /url: /threads/bf6553eb-8064-4dee-8987-54f5de80a145
            - generic [ref=e87]:
              - img "Done" [ref=e88]
              - generic [ref=e92]: Send two helpers
              - time [ref=e94]: now
            - generic [ref=e95]: The helper found revision 41.
          - 'link "Done [demo] Payment Service latency degradation p99 > 2000ms 1m Likely cause: Upstream payment provider experiencing elevated processing latencies." [ref=e99] [cursor=pointer]':
            - /url: /incidents/b0222222-2222-4222-8222-222222222222/conversation?investigation=d0222222-2222-4222-8222-222222222222
            - generic [ref=e100]:
              - img "Done" [ref=e101]
              - generic [ref=e105]: "[demo] Payment Service latency degradation p99 > 2000ms"
              - time [ref=e107]: 1m
            - generic [ref=e108]: "Likely cause: Upstream payment provider experiencing elevated processing latencies."
          - 'link "Done [demo] Storm: High 5xx error rate on API Gateway & Auth timeout 1m Likely cause: Connection pool size in auth-service was misconfigured and capped at 10 pool connections after release v2.4.1." [ref=e112] [cursor=pointer]':
            - /url: /incidents/b0111111-1111-4111-8111-111111111111/conversation?investigation=d0111111-1111-4111-8111-111111111111
            - generic [ref=e113]:
              - img "Done" [ref=e114]
              - generic [ref=e118]: "[demo] Storm: High 5xx error rate on API Gateway & Auth timeout"
              - time [ref=e120]: 1m
            - generic [ref=e121]: "Likely cause: Connection pool size in auth-service was misconfigured and capped at 10 pool connections after release v2.4.1."
      - generic [ref=e123]:
        - link "Settings" [ref=e124] [cursor=pointer]:
          - /url: /settings
        - link "Usage" [ref=e128] [cursor=pointer]:
          - /url: /settings?tab=usage
        - button "Switch theme" [ref=e132]
    - main [ref=e133]:
      - generic [ref=e143]:
        - generic [ref=e144]:
          - heading "Settings" [level=1] [ref=e145]
          - generic [aria-hidden] [ref=e146]: General
          - button "Show or hide the terminal" [active] [ref=e148]
        - generic [ref=e152]:
          - navigation "Settings sections" [ref=e153]:
            - searchbox "Search settings" [ref=e154]
            - link "General" [ref=e156] [cursor=pointer]:
              - /url: /settings?tab=general
            - link "Agents" [ref=e159] [cursor=pointer]:
              - /url: /settings?tab=agent
            - link "Models" [ref=e162] [cursor=pointer]:
              - /url: /settings?tab=models
            - link "Appearance" [ref=e165] [cursor=pointer]:
              - /url: /settings?tab=appearance
            - link "Shortcuts" [ref=e168] [cursor=pointer]:
              - /url: /settings?tab=shortcuts
            - link "Notifications" [ref=e171] [cursor=pointer]:
              - /url: /settings?tab=notifications
            - link "Usage" [ref=e174] [cursor=pointer]:
              - /url: /settings?tab=usage
            - link "Sources" [ref=e177] [cursor=pointer]:
              - /url: /settings?tab=sources
            - link "About" [ref=e180] [cursor=pointer]:
              - /url: /settings?tab=about
          - generic [ref=e183]:
            - generic [ref=e184]:
              - heading "General" [level=2] [ref=e186]
              - generic:
                - status
            - generic [ref=e187]:
              - heading "Layout" [level=3] [ref=e190]
              - generic [ref=e194]:
                - generic [ref=e195]: Sidebar
                - combobox "Sidebar" [ref=e198]:
                  - generic: Full
            - generic [ref=e201]:
              - heading "Threads" [level=3] [ref=e204]
              - generic [ref=e208]:
                - generic [ref=e209]:
                  - generic [ref=e210]: Settle quiet threads
                  - generic [ref=e211]: Moves a quiet thread to Settled and stops its watches.
                - combobox "Settle quiet threads" [ref=e213]:
                  - generic: 3 days
            - generic [ref=e216]:
              - heading "Files" [level=3] [ref=e219]
              - generic [ref=e223]:
                - generic [ref=e224]: Open files in
                - combobox "Open files in" [ref=e228]:
                  - generic: System default
  - generic:
    - generic:
      - region "Notifications (F8)":
        - list
```

# Test source

```ts
  1   | // SPDX-License-Identifier: Apache-2.0
  2   | // Copyright 2026 Sumit Patel
  3   | 
  4   | import { readFileSync } from "node:fs";
  5   | import { expect, type Page } from "@playwright/test";
  6   | import { test } from "../steps/fixtures";
  7   | import { hideQueryDevtools } from "./live-stream-fixtures";
  8   | 
  9   | /**
  10  |  * Terminal glyphs (audit §4): the shell's bytes come from a fixture over the terminal's
  11  |  * own socket, so the real TerminalView decodes and draws them with no host shell. It
  12  |  * checks decoding and that box drawing, blocks and CJK sit on the cell grid.
  13  |  */
  14  | 
  15  | const FIXTURE = readFileSync(
  16  | 	new URL("../fixtures/terminal-glyphs.txt", import.meta.url),
  17  | );
  18  | const EXPECTED = [
  19  | 	"red green bold-blue plain",
  20  | 	"┌──┬──┐",
  21  | 	"│ab│cd│",
  22  | 	"└──┴──┘",
  23  | 	"▀▄█▌▐░▒▓",
  24  | 	"中文テスト한국",
  25  | ];
  26  | 
  27  | async function openWithFixture(page: Page) {
  28  | 	await page.setViewportSize({ width: 1440, height: 900 });
  29  | 	await hideQueryDevtools(page);
  30  | 	await page.route(
  31  | 		(url) => url.pathname === "/api/terminal/availability",
  32  | 		(route) =>
  33  | 			route.fulfill({
  34  | 				status: 200,
  35  | 				contentType: "application/json",
  36  | 				body: JSON.stringify({ available: true }),
  37  | 			}),
  38  | 	);
  39  | 	await page.routeWebSocket(/\/api\/terminal\/socket/, (ws) => {
  40  | 		ws.send(FIXTURE);
  41  | 		ws.onMessage(() => {});
  42  | 	});
  43  | 	await page.goto("/settings");
  44  | 	await expect(async () => {
  45  | 		await page.getByTestId("header-terminal").click({ timeout: 2_000 });
  46  | 		await expect(page.locator(".xterm-rows")).toBeVisible({ timeout: 3_000 });
> 47  | 	}).toPass({ timeout: 30_000 });
      |     ^ Error: expect(locator).toBeVisible() failed
  48  | 	await expect(page.locator(".xterm-rows > div").first()).toHaveText(
  49  | 		EXPECTED[0] as string,
  50  | 		{ timeout: 15_000 },
  51  | 	);
  52  | }
  53  | 
  54  | /** Each character's left edge within its row, from the DOM renderer's text nodes. */
  55  | const charLefts = (page: Page, row: number) =>
  56  | 	page.evaluate((row) => {
  57  | 		const line = document.querySelectorAll(".xterm-rows > div")[row];
  58  | 		if (!line) return null;
  59  | 		const origin = line.getBoundingClientRect().left;
  60  | 		const out: Array<{ ch: string; left: number; width: number }> = [];
  61  | 		const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  62  | 		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
  63  | 			const text = n.textContent ?? "";
  64  | 			for (const [i, ch] of Array.from(text).entries()) {
  65  | 				if (ch === " " || ch === " ") continue;
  66  | 				const offset = Array.from(text).slice(0, i).join("").length;
  67  | 				const range = document.createRange();
  68  | 				range.setStart(n, offset);
  69  | 				range.setEnd(n, offset + ch.length);
  70  | 				const r = range.getBoundingClientRect();
  71  | 				out.push({ ch, left: r.left - origin, width: r.width });
  72  | 			}
  73  | 		}
  74  | 		return out;
  75  | 	}, row);
  76  | 
  77  | test.describe("terminal glyphs (audit §4)", () => {
  78  | 	test("decodes the fixture's color, box drawing, blocks and CJK, and draws each on the cell grid", async ({
  79  | 		page,
  80  | 	}, info) => {
  81  | 		await openWithFixture(page);
  82  | 		const rows = page.locator(".xterm-rows > div");
  83  | 		for (const [i, text] of EXPECTED.entries())
  84  | 			await expect(rows.nth(i), `line ${i + 1}`).toHaveText(text);
  85  | 		// ESC[31m is decoded to a color class, not printed.
  86  | 		await expect(rows.first().locator("span").first()).toHaveClass(/xterm-fg-1/);
  87  | 
  88  | 		const ascii = await charLefts(page, 2);
  89  | 		const cell = (ascii?.[1]?.left ?? 0) - (ascii?.[0]?.left ?? 0);
  90  | 		expect(cell, "cell width from │a").toBeGreaterThan(5);
  91  | 		const misplaced: string[] = [];
  92  | 		for (const [row, wide] of [
  93  | 			[1, 1],
  94  | 			[2, 1],
  95  | 			[3, 1],
  96  | 			[4, 1],
  97  | 			[5, 2],
  98  | 		] as const) {
  99  | 			for (const [i, c] of ((await charLefts(page, row)) ?? []).entries())
  100 | 				if (Math.abs(c.left - i * wide * cell) > 0.5)
  101 | 					misplaced.push(
  102 | 						`line ${row + 1} '${c.ch}' at ${c.left.toFixed(1)}, cell ${(i * wide * cell).toFixed(1)}`,
  103 | 					);
  104 | 		}
  105 | 		const box = await page.locator(".xterm-screen").screenshot();
  106 | 		await info.attach("terminal-glyphs.png", { body: box, contentType: "image/png" });
  107 | 		expect(misplaced).toEqual([]);
  108 | 
  109 | 		// Resizing redraws on the same grid, with the same text.
  110 | 		await page.setViewportSize({ width: 1100, height: 900 });
  111 | 		for (const [i, text] of EXPECTED.slice(1, 4).entries())
  112 | 			await expect(rows.nth(i + 1)).toHaveText(text);
  113 | 	});
  114 | });
  115 | 
```