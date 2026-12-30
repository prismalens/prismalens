// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";
import { liveStreamOnce, seedLongThread } from "./long-thread-fixtures";
import { settled, trackRequests } from "./settled";

/**
 * A 5,000-item thread over Slow 3G with one drop (#1101 categories 12-14): it opens
 * in one round trip with a bounded DOM, pages in as the reader scrolls without
 * moving them, a failed page retries in place, the rail jumps into an unloaded
 * region, find counts the whole thread, and a dropped stream reconnects in place.
 */

/** DevTools' Slow 3G: 400 ms RTT times its 5x factor, 500 kbit/s times 0.8. */
const SLOW_3G = {
	offline: false,
	latency: 2000,
	downloadThroughput: 50_000,
	uploadThroughput: 50_000,
};

/** Slow 3G on this page; the returned switch drops and restores it, as one CDP session must. */
async function throttle(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Network.enable");
	await cdp.send("Network.emulateNetworkConditions", SLOW_3G);
	return (offline: boolean) =>
		cdp.send("Network.emulateNetworkConditions", { ...SLOW_3G, offline });
}

/** The row under the viewport's top edge, by its text and top: a prepend must leave it put. */
const firstVisibleRow = (page: Page) =>
	page.evaluate(() => {
		const box = document
			.querySelector("[data-testid=transcript-scroller]")
			?.getBoundingClientRect();
		// Below the rows' top padding, so the point is inside a row.
		const y = (box?.top ?? 0) + 30;
		const row = Array.from(
			document.querySelectorAll<HTMLElement>(
				"[data-testid=transcript] [data-at]",
			),
		).find((r) => {
			const b = r.getBoundingClientRect();
			return b.top <= y && b.bottom > y;
		});
		return {
			text: (row?.textContent ?? "").trim().slice(0, 200),
			top: row?.getBoundingClientRect().top ?? -1,
		};
	});

const topOfText = (page: Page, text: string) =>
	page.evaluate(
		(t) =>
			Array.from(
				document.querySelectorAll<HTMLElement>(
					"[data-testid=transcript] [data-at]",
				),
			)
				.find((r) => (r.textContent ?? "").trim().startsWith(t))
				?.getBoundingClientRect().top ?? -999,
		text,
	);

const rowsInDom = (page: Page) =>
	page.locator("[data-testid=transcript] [data-at]").count();

/**
 * Holds a quote of `text` for this thread's box, with no message key, and reloads: the box takes it
 * as a chip when it mounts, the way a quote sent from another thread arrives (#1195).
 */
async function holdKeylessQuote(page: Page, id: string, text: string) {
	// The box takes a held quote as it opens: this page's must be open first, or it takes the reload's.
	await expect(
		page
			.getByTestId("composer-input")
			.or(page.getByTestId("composer-stand-in"))
			.first(),
	).toBeAttached({ timeout: 30_000 });
	await page.evaluate(
		([threadId, quoted]) => {
			const chip = {
				key: crypto.randomUUID(),
				quote: {
					source: { threadId, kind: "transcript" },
					text: (quoted ?? "").trim(),
				},
				cut: false,
			};
			sessionStorage.setItem(
				`pl.quotesFor.${threadId}`,
				JSON.stringify([chip]),
			);
		},
		[id, text] as const,
	);
	await page.reload();
}

/** A row's text in the transcript; the rail's off-screen jump list names the same turns. */
const turnRow = (page: Page, text: string) =>
	page.locator("[data-testid=transcript] [data-at]").filter({ hasText: text });

test("A 5,000-item thread over Slow 3G with one drop: windowed, paged, jumpable, findable", async ({
	page,
}) => {
	test.setTimeout(300_000);
	const { id, root } = seedLongThread();
	trackRequests(page);
	const opens: string[] = [];
	const wholeHistory: string[] = [];
	page.on("request", (r) => {
		const url = new URL(r.url());
		if (url.pathname === `/api${threadPath(id)}/window`) opens.push(url.search);
		if (url.pathname === `/api${threadPath(id)}/events`)
			wholeHistory.push(url.search);
	});
	// Only this thread's data rides Slow 3G: the code the steps use loads first. Late, its unbundled
	// modules took the throttled link from the older page past its 20 s timeout (#1178 CI).
	await visit(page, `/threads/${root}`, "thread-page");
	await expect(page.getByTestId("composer-input")).toBeAttached({
		timeout: 30_000,
	});
	await page.keyboard.press("Control+k");
	await expect(page.getByTestId("thread-search-input")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("thread-search")).toBeHidden();
	await page.keyboard.press("Control+f");
	await expect(page.getByTestId("find-input")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("find-bar")).toHaveCount(0);
	await settled(page);
	const network = await throttle(page);

	// 12.1: one round trip at the tail; 12.2: the DOM stays bounded.
	await page.keyboard.press("Control+k");
	await page.getByTestId("thread-search-input").fill("Long thread (5,000");
	await page.getByTestId("thread-search-result").first().click();
	await expect(turnRow(page, "Turn 242:").first()).toBeVisible({
		timeout: 60_000,
	});
	expect(opens).toHaveLength(1);
	expect(wholeHistory).toEqual([]);
	expect(await rowsInDom(page)).toBeLessThan(120);
	// Rows never overlap: an overlap steals the click of the row above.
	expect(
		await page.evaluate(() => {
			const rects = Array.from(
				document.querySelectorAll('[data-testid="transcript-item"]'),
			)
				.map((li) => li.getBoundingClientRect())
				.sort((a, b) => a.top - b.top);
			let worst = 0;
			for (let i = 1; i < rects.length; i++)
				worst = Math.max(
					worst,
					(rects[i - 1] as DOMRect).bottom - (rects[i] as DOMRect).top,
				);
			return Math.round(worst);
		}),
	).toBe(0);

	// 14.1/14.2: the rail covers the whole thread from its index, marks included.
	// The rail draws a window of dashes; its jump list names every item, breaks by their mark (#1101 cat 14).
	const railItem = (name: RegExp) =>
		page.getByTestId("rail-links").getByRole("button", { name }).first();
	await expect(railItem(/^Usage limit/)).toBeAttached();
	await expect(railItem(/^Context compacted/)).toBeAttached();
	await expect(railItem(/^API key rejected/)).toBeAttached();
	await expect(railItem(/^Interrupted by restart/)).toBeAttached();

	// 12.2: an older page prepends while the row the reader looks at stays put.
	const scroller = page.getByTestId("transcript-scroller");
	const prepended = page.waitForResponse(
		(r) =>
			r.url().includes(`/api${threadPath(id)}/window/page`) &&
			r.url().includes("before="),
		{ timeout: 60_000 },
	);
	await scroller.evaluate((el) => {
		el.scrollTop = 200;
	});
	// The rows at the new offset render on the next frames; the page is 2 s away on Slow 3G.
	await page.waitForTimeout(300);
	const seen = await firstVisibleRow(page);
	expect(seen.text).not.toBe("");
	await prepended;
	await page.waitForTimeout(800);
	expect(Math.abs((await topOfText(page, seen.text)) - seen.top)).toBeLessThan(
		40,
	);
	expect(await rowsInDom(page)).toBeLessThan(120);

	// The one drop: a page asked for offline fails in place and Retry loads it.
	await network(true);
	const edge = page.getByTestId("transcript-edge-before");
	// The edge row renders only near the top, so scroll there until it shows the failure.
	await expect(async () => {
		await scroller.evaluate((el) => el.scrollTo(0, 0), undefined, {
			timeout: 2000,
		});
		await expect(edge).toHaveAttribute("data-state", "error", {
			timeout: 1500,
		});
	}).toPass({ timeout: 60_000 });
	await expect(edge.getByText("Couldn't load earlier messages.")).toBeVisible();
	await network(false);
	await edge.getByRole("button", { name: "Retry" }).click();
	await expect(edge).not.toHaveAttribute("data-state", "error", {
		timeout: 30_000,
	});

	// 14.2: a jump into an unloaded region loads the page around it and lands there.
	const around = page.waitForRequest(
		(r) =>
			r.url().includes(`/api${threadPath(id)}/window/page`) &&
			r.url().includes("around="),
	);
	// The list is the screen reader's way in: it sits off screen, so it is pressed, not clicked.
	await railItem(/^Usage limit/).dispatchEvent("click");
	await around;
	await expect(turnRow(page, "Turn 70:").first()).toBeInViewport({
		timeout: 30_000,
	});

	// 13.1-13.4: find counts the whole thread on the server and moves to a hit.
	await page.keyboard.press("Control+f");
	await page.getByTestId("find-input").fill("Turn 5:");
	await expect(page.getByTestId("find-count")).toHaveText("1/1", {
		timeout: 30_000,
	});
	await expect(turnRow(page, "Turn 5:").first()).toBeInViewport({
		timeout: 30_000,
	});
	await page.getByTestId("find-input").fill("zzz-no-such-text");
	await expect(page.getByTestId("find-count")).toHaveText("0/0", {
		timeout: 30_000,
	});
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("find-bar")).toHaveCount(0);
	// Escape hands focus back from find; it never stays on the closed bar.
	expect(
		await page.evaluate(() =>
			document.activeElement?.getAttribute("data-testid"),
		),
	).not.toBe("find-input");
});

test("With reduced motion, an earlier page lands without moving the row being read or looping a resize", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	const loops: string[] = [];
	await page.exposeFunction("noteLoop", (message: string) => {
		loops.push(message);
	});
	await page.addInitScript(() => {
		window.addEventListener("error", (e) => {
			if (e.message.includes("ResizeObserver"))
				(window as unknown as { noteLoop(m: string): void }).noteLoop(
					e.message,
				);
		});
	});
	const { id } = seedLongThread();
	const asked = Promise.withResolvers<void>();
	const land = Promise.withResolvers<void>();
	await page.route(
		(url) =>
			url.pathname === `/api${threadPath(id)}/window/page` &&
			url.searchParams.has("before"),
		async (route) => {
			asked.resolve();
			await land.promise;
			await route.continue();
		},
		{ times: 1 },
	);
	await visit(page, `/threads/${id}`, "thread-page");
	await expect(turnRow(page, "Turn 242:").first()).toBeVisible({
		timeout: 60_000,
	});
	const scroller = page.getByTestId("transcript-scroller");
	try {
		await scroller.evaluate((el) => {
			el.scrollTop = 200;
		});
		await asked.promise;
		// The rows at the new offset are measured over the next frames.
		await page.waitForTimeout(500);
		const { text, top } = await firstVisibleRow(page);
		expect(text).not.toBe("");
		// Every frame counts: a jump put right a frame later is still seen.
		const watch = await scroller.evaluateHandle(
			(el, row) => {
				const height = el.scrollHeight;
				const seen = { frames: 0, worst: 0 };
				const look = () => {
					const now = Array.from(
						el.querySelectorAll<HTMLElement>("[data-at]"),
					).find((r) => (r.textContent ?? "").trim().startsWith(row.text));
					const off = now
						? Math.abs(now.getBoundingClientRect().top - row.top)
						: Number.MAX_SAFE_INTEGER;
					seen.worst = Math.max(seen.worst, off);
					if (el.scrollHeight > height + 400) seen.frames++;
					requestAnimationFrame(look);
				};
				look();
				return seen;
			},
			{ text, top },
		);
		land.resolve();
		await expect
			.poll(() => watch.evaluate((seen) => seen.frames), { timeout: 30_000 })
			.toBeGreaterThan(30);
		expect(await watch.evaluate((seen) => seen.worst)).toBeLessThan(2);
		expect(loops).toEqual([]);
	} finally {
		land.resolve();
	}
});

test("A live thread's dropped stream shows a reconnect line, and new messages below the reader show as N new", async ({
	page,
}) => {
	test.setTimeout(180_000);
	const { id } = seedLongThread();
	trackRequests(page);
	// The seed's thread is finished; read it as live so the page holds a stream.
	const live = await liveStreamOnce(
		page,
		id,
		"A new answer arrived while you read.",
	);
	await visit(page, `/threads/${id}`, "thread-page");
	await expect(turnRow(page, "Turn 242:").first()).toBeVisible({
		timeout: 60_000,
	});
	await holdKeylessQuote(
		page,
		id,
		(await page
			.getByText(/^Turn 241:/)
			.first()
			.textContent()) ?? "",
	);
	await expect(turnRow(page, "Turn 242:").first()).toBeVisible({
		timeout: 60_000,
	});
	await page
		.getByTestId("transcript-scroller")
		.evaluate((el) => el.scrollBy(0, -1500));
	await expect(page.getByTestId("transcript-to-end")).toBeVisible();
	live.release();
	await expect(page.getByTestId("transcript-new")).toHaveText("New messages", {
		timeout: 30_000,
	});
	await expect(page.getByTestId("transcript-reconnecting")).toBeVisible({
		timeout: 30_000,
	});
	const tailRequested = Promise.withResolvers<void>();
	const releaseTail = Promise.withResolvers<void>();
	await page.route(
		(url) => url.pathname === `/api${threadPath(id)}/window`,
		async (route) => {
			tailRequested.resolve();
			await releaseTail.promise;
			await route.continue();
		},
		{ times: 1 },
	);
	try {
		await page.getByTestId("transcript-new").click();
		await tailRequested.promise;
		// A layout adjustment in the old window can deliver a scroll before the new page.
		await page.getByTestId("transcript-scroller").evaluate(
			(scroller) =>
				new Promise<void>((done) => {
					scroller.addEventListener("scroll", () => done(), { once: true });
					scroller.scrollTop += 100;
				}),
		);
	} finally {
		releaseTail.resolve();
	}
	await expect(
		page.getByText("A new answer arrived while you read."),
	).toBeInViewport({ timeout: 30_000 });
	await settled(page);

	const scroller = page.getByTestId("transcript-scroller");
	const source = scroller.getByText(/^Turn 241:/);
	await expect(source).toBeAttached();
	await expect(page.getByTestId("composer-quote")).toBeVisible();
	await page
		.getByTestId("composer-quote")
		.getByTestId("composer-chip-open")
		.click();
	const tailOffset = await scroller.evaluate((el) => el.scrollTop);
	await page.getByRole("button", { name: "Show source" }).click();
	await settled(page);
	await expect(source).toBeInViewport();
	await expect
		.poll(() => scroller.evaluate((el) => el.scrollTop))
		.toBeLessThan(tailOffset);
});

test("Show source on a keyless quote of an unrendered row lands there and stays through further reconnect cycles", async ({
	page,
}) => {
	test.setTimeout(240_000);
	const { id } = seedLongThread();
	trackRequests(page);
	let streamOpens = 0;
	page.on("request", (r) => {
		if (new URL(r.url()).pathname === `/api${threadPath(id)}/stream`)
			streamOpens++;
	});
	// Every stream open answers one frame and ends, so the page flaps through reconnects until the test ends.
	const live = await liveStreamOnce(
		page,
		id,
		"A new answer arrived while you read.",
	);
	await visit(page, `/threads/${id}`, "thread-page");
	const scroller = page.getByTestId("transcript-scroller");
	await expect(turnRow(page, "Turn 242:").first()).toBeVisible({
		timeout: 60_000,
	});

	// The source is a turn of the loaded page just above what the tail draws: loaded, not rendered.
	const lowestDrawn = await page.evaluate(() =>
		Math.min(
			...Array.from(
				document.querySelectorAll<HTMLElement>(
					"[data-testid=transcript] [data-at]",
				),
			)
				.map((r) => /Turn (\d+):/.exec(r.textContent ?? "")?.[1])
				.filter((n): n is string => n !== undefined)
				.map(Number),
		),
	);
	const sourceTurn = `Turn ${lowestDrawn - 3}:`;

	// The quote's text comes from a real row, made keyless the way the spec above makes it.
	await page.keyboard.press("Control+f");
	await page.getByTestId("find-input").fill(sourceTurn);
	await expect(turnRow(page, sourceTurn).first()).toBeInViewport({
		timeout: 30_000,
	});
	// The prompt's own text, as the page's items hold it, not the row with its chrome.
	const quoteText =
		(await scroller
			.getByText(new RegExp(`^${sourceTurn}`))
			.first()
			.textContent()) ?? "";
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("find-bar")).toHaveCount(0);

	// The reload opens at the tail, where the source row is outside the rendered range.
	await holdKeylessQuote(page, id, quoteText);
	await expect(turnRow(page, "Turn 242:").first()).toBeInViewport({
		timeout: 60_000,
	});
	await expect(turnRow(page, sourceTurn)).toHaveCount(0);

	live.release();
	await expect(page.getByTestId("transcript-reconnecting")).toBeVisible({
		timeout: 30_000,
	});
	await expect(page.getByTestId("composer-quote")).toBeVisible();
	await page
		.getByTestId("composer-quote")
		.getByTestId("composer-chip-open")
		.click();
	// Rows above are measured as they draw, which moves scrollTop; the gap to the end does not.
	const toEnd = () =>
		scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
	const atTail = await toEnd();
	await expect(turnRow(page, sourceTurn)).toHaveCount(0);

	const opensAtClick = streamOpens;
	await page.getByRole("button", { name: "Show source" }).click();
	await expect(turnRow(page, sourceTurn).first()).toBeInViewport({
		timeout: 30_000,
	});
	await expect.poll(toEnd).toBeGreaterThan(atTail + 100);

	// Two more drop-and-reconnect cycles: the view stays at the row, not re-pinned to the tail.
	await expect
		.poll(() => streamOpens, { timeout: 30_000 })
		.toBeGreaterThanOrEqual(opensAtClick + 3);
	await expect(turnRow(page, sourceTurn).first()).toBeInViewport();
	expect(await toEnd()).toBeGreaterThan(atTail + 100);
});
