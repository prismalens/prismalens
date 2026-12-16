// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Scenes use the product API. Historical alerts are attached to manual cases.
import { expect, type Locator, type Page, type Route } from "@playwright/test";
import type { FakeAlertmanager } from "../../../../scripts/fakes/fake-alertmanager.mjs";
import { OWN_ADAPTERS } from "../own-adapters";
import type { Stack } from "../stacks";
import { attachStoredEvent } from "./stack-rows";

export interface Made {
	id: string;
	number: number;
	title: string;
	labels: Record<string, string>;
}

export interface Detail {
	id: string;
	number: number;
	title: string;
	status: string;
	actualCause: string | null;
	createdAt: string;
	alerts?: { id: string; status: string }[];
	investigations?: {
		id: string;
		status: string;
		createdAt: string;
		lastEventAt?: string | null;
		rootCause?: string | null;
	}[];
	refiredAs?: { id: string; number: number; createdAt: string } | null;
	priorIncidentId?: string | null;
}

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

/** A service by name, made through the API when it does not exist yet. */
export async function ensureService(
	page: Page,
	s: {
		name: string;
		displayName?: string;
		type?: string;
		tier?: string;
		team?: string;
		/** `never`: alerts on it start no run, so a scene can hold one still. */
		trigger?: "never" | "always";
	},
): Promise<string> {
	const found = await json<{ data: { id: string; name: string }[] }>(
		await page.request.get(
			`/api/services?search=${encodeURIComponent(s.name)}&limit=100`,
		),
	);
	const existing = found.data.find((x) => x.name === s.name);
	const body = {
		...(s.displayName ? { displayName: s.displayName } : {}),
		...(s.type ? { type: s.type } : {}),
		...(s.tier ? { tier: s.tier } : {}),
		...(s.team ? { team: s.team } : {}),
		...(s.trigger
			? { metadata: { investigation: { trigger: s.trigger } } }
			: {}),
	};
	if (existing) {
		if (Object.keys(body).length)
			await json(
				await page.request.patch(`/api/services/${existing.id}`, {
					data: body,
				}),
			);
		return existing.id;
	}
	const made = await json<{ id: string }>(
		await page.request.post("/api/services", {
			data: { name: s.name, ...body },
		}),
	);
	return made.id;
}

async function storedCase(
	page: Page,
	serviceId: string,
	event: Parameters<typeof attachStoredEvent>[2],
) {
	const { title, description, severity } = event;
	const made = await json<Omit<Made, "labels">>(
		await page.request.post("/api/incidents", {
			data: { title, description, serviceId, severity },
		}),
	);
	attachStoredEvent(made.id, serviceId, event);
	return { ...made, labels: event.labels };
}

export async function storedEventCase(page: Page): Promise<string> {
	const made = await storedCase(page, await ensureService(page, LIVE), {
		title: "CI failed on main",
		description: "fake-session:success",
		severity: "medium",
		source: "ci",
		labels: { branch: "main", job: "build" },
	});
	return made.id;
}

export async function storedAlertCase(
	page: Page,
	o: {
		name: string;
		service: { name: string; displayName: string };
		severity?: string;
		session?: string;
		harness?: string;
		quiet?: boolean;
	},
): Promise<Made> {
	const severity = o.severity ?? "critical";
	const made = await storedCase(page, await ensureService(page, o.service), {
		title: o.name,
		description: o.session ? `fake-session:${o.session}` : o.name,
		severity: severity === "warning" ? "medium" : severity,
		source: "prometheus",
		labels: { alertname: o.name, severity, service: o.service.name },
	});
	if (!o.quiet)
		await json(
			await page.request.post(`/api/incidents/${made.id}/investigate`, {
				data: { harness: o.harness },
			}),
		);
	return made;
}

export async function clearStoredAlert(page: Page, id: string) {
	const { alerts } = await detail(page, id);
	if (alerts?.length !== 1) throw new Error("Expected one stored alert");
	await json(
		await page.request.post(`/api/alerts/${alerts[0].id}/resolve`, {
			data: {},
		}),
	);
	await json(
		await page.request.patch(`/api/incidents/${id}`, {
			data: { status: "resolved" },
		}),
	);
}

/** The service whose alerts start no run: a scene that must hold still. */
export const QUIET = { name: "pr2-quiet", displayName: "Quiet API" } as const;
/** The service whose alerts start a run on their own, any severity. */
export const LIVE = {
	name: "booklogr-api",
	displayName: "Booklogr API",
} as const;

export async function incidentByTitle(
	page: Page,
	title: string,
): Promise<Made & { status: string }> {
	return waitFor(async () => {
		const { data } = await json<{
			data: { id: string; number: number; title: string; status: string }[];
		}>(await page.request.get("/api/incidents?limit=100"));
		const i = data.find((x) => x.title === title);
		return i ? { ...i, labels: {} } : undefined;
	}, `an incident titled ${title}`);
}

/**
 * Fires one alert through the real webhook and waits for its incident.
 * `session` picks the fake agent's script for the run it starts.
 */
export async function fireIncident(
	page: Page,
	am: FakeAlertmanager,
	deliver: (only?: string[]) => Promise<void>,
	o: {
		name: string;
		service: { name: string; displayName: string };
		severity?: string;
		session?: "live" | "success" | "failure" | "nocause" | "ask" | string;
		quiet?: boolean;
	},
): Promise<Made> {
	await ensureService(page, {
		...o.service,
		trigger: o.quiet ? "never" : "always",
	});
	const labels = {
		alertname: o.name,
		severity: o.severity ?? "critical",
		service: o.service.name,
	};
	const listed = am.fire({
		labels,
		annotations: o.session ? { summary: `fake-session:${o.session}` } : {},
	});
	// Only this alert: re-sending earlier ones would refire alerts a scene resolved.
	await deliver([listed.fingerprint]);
	const made = await incidentByTitle(page, o.name);
	return { ...made, labels };
}

export async function detail(page: Page, id: string): Promise<Detail> {
	return json<Detail>(await page.request.get(`/api/incidents/${id}`));
}

/** Waits until the incident's newest run satisfies `ok`. */
export async function waitForRun(
	page: Page,
	id: string,
	ok: (run: NonNullable<Detail["investigations"]>[number]) => boolean,
	what: string,
) {
	return waitFor(async () => {
		const run = (await detail(page, id)).investigations?.[0];
		return run && ok(run) ? run : undefined;
	}, what);
}

export async function acknowledge(page: Page, id: string) {
	await json(
		await page.request.patch(`/api/incidents/${id}`, {
			data: { status: "investigating" },
		}),
	);
}

export async function resolveIncident(
	page: Page,
	id: string,
	cause?: { actualCause?: string; actualCauseCategory?: string },
) {
	await json(
		await page.request.post(`/api/incidents/${id}/close`, {
			data: cause ?? {},
		}),
	);
}

export async function reopen(page: Page, id: string) {
	await json(
		await page.request.patch(`/api/incidents/${id}`, {
			data: { status: "investigating" },
		}),
	);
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

/** The inbox row or card for a title, inside `scope` (the page or a group). */
export const cardOf = (scope: Page | Locator, title: string) => {
	const readable = readableTitle(title);
	return scope
		.locator(
			'[data-testid="inbox-row"], [data-testid="recent-row"], [data-testid="all-row"], [data-testid="working-row"]',
		)
		.filter({ hasText: readable });
};

/**
 * A cold page on the dev server fetches ~350 modules before the route renders:
 * about 2 s here, past 5 s on a loaded CI runner (#786), so first paint gets longer.
 */
export const FIRST_PAINT = { timeout: 15_000 };

/** The frame each route paints first; the first match wins. */
const FRAMES: [RegExp, string][] = [
	[/^\/incidents\/[^/?]+/, "incident-record-frame"],
	[/^\/incidents(\?|$)/, "incidents-frame"],
	[/^\/(new)?(\?|$)/, "home"],
	[/^\/threads\/[^/?]+/, "thread-page"],
	[/^\/threads/, "threads-page"],
	[/^\/alerts/, "alerts-frame"],
	[/^\/settings(\?|$)/, "settings-frame"],
	[/^\/services\/[^/?]+/, "service-page"],
	[/^\/services/, "services-page"],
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

export async function openBoard(page: Page) {
	await visit(page, "/incidents");
	await expect(
		page.locator('[data-testid="inbox"], [data-testid="home"]'),
	).toBeVisible();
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

/** A box that held still for 300 ms: the setup line can land after the board and push every card down. */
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
