// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Scenes use the product API.
import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { OWN_ADAPTERS } from "../own-adapters";
import type { Stack } from "../stacks";

export async function waitFor<T>(
	read: () => Promise<T | undefined>,
	what: string,
	timeout = 20_000,
): Promise<T> {
	let found: T | undefined;
	await expect
		.poll(
			async () => {
				found = await read();
				return found !== undefined;
			},
			{ timeout, message: `waiting for ${what}` },
		)
		.toBe(true);
	return found as T;
}

async function json<T>(res: {
	ok(): boolean;
	status(): number;
	text(): Promise<string>;
	json(): Promise<unknown>;
}): Promise<T> {
	if (!res.ok()) throw new Error(`${res.status()}: ${await res.text()}`);
	return (await res.json()) as T;
}

export async function startChat(page: Page, text: string, harness?: string) {
	const { investigationId } = await json<{ investigationId: string }>(
		await page.request.post("/api/threads", {
			data: { subject: { kind: "none" }, text, harness },
		}),
	);
	return investigationId;
}

export async function waitForRun(
	page: Page,
	id: string,
	ok: (run: { status: string }) => boolean,
	what: string,
) {
	return waitFor(async () => {
		const run = await json<{ status: string }>(
			await page.request.get(`/api${threadPath(id)}`),
		);
		return ok(run) ? run : undefined;
	}, what);
}

/** `CheckoutLatencyHigh` reads as "Checkout latency high"; titles with spaces stay as written. */
export function readableTitle(title: string): string {
	if (/\s/.test(title) || !/[a-z][A-Z]/.test(title)) return title;
	const words = title
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.split(" ");
	return words
		.map((w, i) => (i === 0 || /^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase()))
		.join(" ");
}

/**
 * A cold page on the dev server fetches ~350 modules before the route renders:
 * about 2 s here, past 5 s on a loaded CI runner (#786), so first paint gets longer.
 */
export const FIRST_PAINT = { timeout: 15_000 };

/** The frame each route paints first; the first match wins. */
const FRAMES: [RegExp, string][] = [
	[/^\/(new)?(\?|$)/, "home"],
	[/^\/threads\/[^/?]+/, "thread-page"],
	[/^\/threads/, "threads-page"],
	[/^\/settings(\?|$)/, "settings-frame"],
	[/^\/welcome/, "welcome"],
];

/** Waits out a cold page's first paint: the route's frame, or `frame` for a page FRAMES lacks. */
export async function firstPaint(target: Page, frame?: string) {
	const path = new URL(target.url()).pathname + new URL(target.url()).search;
	const testId = frame ?? FRAMES.find(([re]) => re.test(path))?.[1];
	if (!testId) throw new Error(`no first-paint frame for ${path}`);
	await expect(target.getByTestId(testId)).toBeVisible(FIRST_PAINT);
}

/** Opens `path` and waits for its first paint. */
export async function visit(target: Page, path: string, frame?: string) {
	await target.goto(path);
	await firstPaint(target, frame);
}

/**
 * Everything that makes a page wider than the screen: the document scrolling sideways,
 * a box scrolling sideways (opt out with `data-scroll-x`, as code does), and a visible
 * box past either edge. The pages sit in a fixed frame, so the document count alone misses most (0.5.3 walk W11).
 */
export async function sidewaysFaults(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const vw = document.documentElement.clientWidth;
		const name = (el: Element) =>
			(el as HTMLElement).dataset?.testid ??
			el.getAttribute("aria-label") ??
			`${el.tagName.toLowerCase()}.${String(el.getAttribute("class") ?? "")
				.split(" ")
				.slice(0, 3)
				.join(".")}`;
		const faults: string[] = [];
		const out = new Set<Element>();
		const doc = document.documentElement.scrollWidth - vw;
		if (doc > 0) faults.push(`document scrolls ${doc} px sideways`);
		for (const el of Array.from(document.body.querySelectorAll("*"))) {
			const style = getComputedStyle(el);
			if (
				(style.overflowX === "auto" || style.overflowX === "scroll") &&
				el.scrollWidth > el.clientWidth + 1 &&
				!el.closest("[data-scroll-x]")
			) {
				const edge =
					el.getBoundingClientRect().left + el.clientLeft + el.clientWidth;
				const wide = Array.from(el.querySelectorAll("*")).find(
					(c) => c.getBoundingClientRect().right > edge + 1,
				);
				faults.push(
					`${name(el)} scrolls ${el.scrollWidth - el.clientWidth} px sideways${wide ? `, first past its edge: ${name(wide)}` : ""}`,
				);
			}
			let { left, right } = el.getBoundingClientRect();
			// A 1 px box is a screen-reader-only label, placed off the edge on purpose.
			if (right - left <= 1 || style.visibility === "hidden") continue;
			// Not body or html: an open modal's scroll lock hides their overflow, which would clamp every box.
			for (
				let p = el.parentElement;
				p && p !== document.body && p !== document.documentElement;
				p = p.parentElement
			) {
				if (getComputedStyle(p).overflowX === "visible") continue;
				const r = p.getBoundingClientRect();
				left = Math.max(left, r.left);
				right = Math.min(right, r.right);
			}
			if (right - left <= 0 || (left >= -0.5 && right <= vw + 0.5)) continue;
			out.add(el);
			if (!el.parentElement || !out.has(el.parentElement))
				faults.push(
					`${name(el)} spans ${Math.round(left)} to ${Math.round(right)} of ${vw}`,
				);
		}
		return faults;
	});
}

/**
 * Windows that scroll as a whole: the document taller than the viewport, or an open dialog
 * whose own box scrolls. Overflow belongs in a region inside the window (GUIDELINES rule 20).
 */
export async function windowScrollFaults(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const faults: string[] = [];
		const doc = document.documentElement.scrollHeight - window.innerHeight;
		if (doc > 1) faults.push(`document scrolls ${doc} px down`);
		for (const el of Array.from(
			document.querySelectorAll<HTMLElement>('[role="dialog"]'),
		)) {
			const { overflowY } = getComputedStyle(el);
			const over = el.scrollHeight - el.clientHeight;
			if ((overflowY === "auto" || overflowY === "scroll") && over > 1)
				faults.push(
					`${el.dataset.testid ?? el.getAttribute("aria-label") ?? "dialog"} scrolls ${over} px down`,
				);
		}
		return faults;
	});
}

/** A box that held still for 300 ms. */
async function settledBox(page: Page, l: Locator) {
	let last = await l.boundingBox();
	for (let i = 0; i < 20; i++) {
		await page.waitForTimeout(300);
		const now = await l.boundingBox();
		if (now && now.x === last?.x && now.y === last?.y) return now;
		last = now;
	}
	throw new Error("the card never held still");
}

/** Drags with the mouse in steps, the way dnd-kit's pointer sensor needs. */
export async function drag(page: Page, from: Locator, to: Locator) {
	const a = await settledBox(page, from);
	const b = await settledBox(page, to);
	if (!a || !b) throw new Error("nothing to drag or nowhere to drop");
	await page.mouse.move(a.x + a.width / 2, a.y + 12);
	await page.mouse.down();
	await page.mouse.move(a.x + a.width / 2 + 10, a.y + 20, { steps: 4 });
	await page.mouse.move(b.x + b.width / 2, b.y + 40, { steps: 12 });
	await page.mouse.move(b.x + b.width / 2 + 2, b.y + 42, { steps: 2 });
	await page.mouse.up();
}

/** A reported run folds its work behind "Worked for …"; open it to read what the agent did. */
export async function openWork(page: Page): Promise<void> {
	const fold = page.getByTestId("worked-toggle");
	await expect(
		page
			.getByTestId("transcript-report")
			.or(page.getByTestId("transcript-end"))
			.or(page.getByTestId("transcript-thinking"))
			.first(),
	).toBeVisible({ timeout: 15_000 });
	if (
		(await fold.count()) &&
		(await fold.getAttribute("aria-expanded")) === "false"
	)
		await fold.click();
}

/**
 * The API's own origin for the stack serving `baseURL`. Host-only routes (#931) trust a request
 * whose Origin names the API; the dev stack's Vite proxy forwards another origin, built is one.
 */
export function apiOriginOf(baseURL: string | undefined): string {
	const stacks = JSON.parse(
		process.env.PRISMALENS_E2E_STACKS ?? "[]",
	) as Stack[];
	const stack = stacks.find((s) => s.frontendURL === baseURL);
	if (!stack) throw new Error(`no stack serves ${baseURL}`);
	return `http://localhost:${stack.apiPort}`;
}

/**
 * Makes `page`'s project-import calls read as the host's own browser; answers the undo. They are
 * sent from Node, since Chromium keeps the page's own Origin over a route's override.
 */
export async function asHostBrowser(page: Page, apiOrigin: string) {
	const pattern = "**/api/projects/import/**";
	const handler = async (route: Route) =>
		route.fulfill({
			response: await route.fetch({
				headers: { ...route.request().headers(), origin: apiOrigin },
			}),
		});
	await page.route(pattern, handler);
	return () => page.unroute(pattern, handler);
}

/** Opts runs into the fake adapters on PATH again after Factory reset drops the opt-in with every setting. */
export async function optIntoOwnAdapters(page: Page, origin: string) {
	const res = await page.request.patch("/api/settings/harness", {
		data: { ownAdapter: OWN_ADAPTERS },
		headers: { origin },
	});
	expect(res.ok(), await res.text()).toBe(true);
}

/** Finishes or brings back first run (#1239 (e)) as the host, whose session `page` holds. */
export async function setFirstRunDone(
	page: Page,
	dismissed: boolean,
	apiOrigin: string,
) {
	const res = await page.request.post("/api/projects/import/dismiss", {
		data: { dismissed },
		headers: { origin: apiOrigin },
	});
	expect(res.status(), await res.text()).toBe(200);
}
