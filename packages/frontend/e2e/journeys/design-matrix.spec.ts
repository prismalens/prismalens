// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import {
	apiOriginOf,
	asHostBrowser,
	ensureService,
	fireIncident,
	LIVE,
	setFirstRunDone,
	sidewaysFaults,
	visit,
	waitForRun,
	windowScrollFaults,
} from "../steps/product";
import { hideQueryDevtools, installStreamDouble } from "./live-stream-fixtures";
import { liveStreamOnce, seedLongThread } from "./long-thread-fixtures";
import { measurePage } from "./page-measure";
import { type SlowLinkHandle, slowLink } from "./slow-link";
import {
	serveWatchThread,
	WATCH_THREAD_ID,
	waitingAskThreadState,
} from "./thread-watch-fixtures";

/**
 * The look pass's coverage matrix (#1020): every state in both themes at three
 * widths, interaction states, a keyboard walk, live-run frames, and measured
 * contrast, tap targets, clipping and console errors in matrix.json.
 * Run on purpose: `DESIGN_SHOTS=1 DESIGN_SHOTS_DIR=<dir> playwright test design-matrix`.
 */
const OUT = resolve(process.env.DESIGN_SHOTS_DIR ?? "design-shots/matrix");
/** The e2e stack's agent, as the row's agent badge names it. */
const AGENT_LABEL = "Claude Code";
/** `DESIGN_WIDTHS=1440x900,390x844` and `DESIGN_THEMES=dark` narrow it (`pnpm sim judge-evidence`). */
const WIDTHS: readonly { w: number; h: number }[] = process.env.DESIGN_WIDTHS
	? process.env.DESIGN_WIDTHS.split(",").map((s) => {
			const [w, h] = s.split("x").map(Number);
			return { w: w ?? 1280, h: h ?? 800 };
		})
	: [
			{ w: 1280, h: 800 },
			{ w: 768, h: 1024 },
			{ w: 390, h: 844 },
		];
/** A long import from the agents' history (#1239): 36 folders, so the list outgrows a short window. */
const LONG_SCAN = {
	candidates: Array.from({ length: 36 }, (_, i) => {
		const n = String(i + 1).padStart(2, "0");
		return {
			path: `C:/code/service-${n}`,
			shownPath: `~/code/service-${n}`,
			name: `service-${n}`,
			remote: i % 3 ? `git@github.com:acme/service-${n}.git` : null,
			plain: i % 7 === 6,
			lastUsed: Date.UTC(2026, 10, 30) - i * 3_600_000,
			agents: [
				{
					agent: "claude-code",
					lastUsed: Date.UTC(2026, 10, 30),
					sessions: 40 - i,
				},
			],
			checked: i < 10,
			alreadyAdded: false,
		};
	}),
	agents: [
		{
			agent: "claude-code",
			name: "Claude Code",
			state: "found",
			found: 36,
			cutShort: false,
		},
	],
	dropped: { otherDrives: 0, notInTime: 0, overLimit: 0 },
};
const IMPORT_AVAILABLE = {
	available: true,
	dismissed: true,
	agents: [{ id: "claude-code", name: "Claude Code" }],
};

/** The desk width: the interaction states are shot at it only. */
const DESK = WIDTHS[0] ?? { w: 1280, h: 800 };
const ALL_THEMES = ["dark", "light"] as const;
type Theme = (typeof ALL_THEMES)[number];
const THEMES: readonly Theme[] = ALL_THEMES.filter(
	(t) => !process.env.DESIGN_THEMES || process.env.DESIGN_THEMES.includes(t),
);
/** `DESIGN_SLOW=1`: every page through the slow link with the CPU slowed 4× (#1101 net.slow-link). */
const SLOW = process.env.DESIGN_SLOW === "1";

test.skip(!process.env.DESIGN_SHOTS, "design shots run on purpose only");
test.setTimeout((SLOW ? 150 : 45) * 60_000);

interface Measure {
	contrast: { ratio: string; text: string; target: string }[];
	smallTargets: { name: string; w: number; h: number }[];
	/** Phone tap areas that overlap a neighbour's (#848: neighbours 12 px apart). */
	tapOverlaps: string[];
	clipped: string[];
	sideways: string[];
	/** The document or an open dialog scrolling as a whole (rule 20). */
	windowScroll: string[];
	/** The viewport the state was measured at: the budget holds window scroll from 768 up. */
	viewport: { width: number; height: number };
	consoleErrors: string[];
	axeOther: string[];
	/** Visible controls in the page's main area, for the budget's control ceiling. */
	controls: number;
	/** From navigation to the page's first-paint frame, when the shot navigated. */
	firstContentMs?: number;
	/** The page's longest main-thread task since it loaded or the previous shot, before the harness's screenshot and axe pass; on the slow link only. */
	longestTaskMs?: number;
	/** The scripts behind the longest animation frame, for finding what made the task. */
	longestFrame?: string[];
	/** Every fact on screen (`data-fact`): seen, not covered and not only for screen readers. */
	facts: ShownFact[];
}

interface ShownFact {
	fact: string;
	/** The thread it is about: the row's link, else the page's own. */
	about: string;
	place: string;
	text: string;
	near?: string;
}

/** The fact places' CSS, nearest first, from the registry (#1101, one fact one place). */
const FACT_PLACES: { id: string; match: string }[] = Object.entries(
	(
		JSON.parse(
			readFileSync(
				fileURLToPath(
					new URL("../../src/registry/registry.manifest.json", import.meta.url),
				),
				"utf8",
			),
		) as {
			closed: { factPlace?: { members: Record<string, { match: string }> } };
		}
	).closed.factPlace?.members ?? {},
)
	.filter(([id]) => id !== "page")
	.map(([id, p]) => ({ id, match: p.match }));

/**
 * Waits for the thread's box to hold its loaded slots: a shot of its skeleton shows no facts,
 * so the facts count would miss it (#1101). A page with no box goes on at once.
 */
async function boxLoaded(page: Page) {
	await page
		.locator('[data-testid="details-card"][aria-busy="true"]')
		.waitFor({ state: "detached", timeout: 20_000 })
		.catch(() => {});
}

/** The facts a reader can see now; a nested mark of the same fact counts once. */
const shownFacts = (page: Page) =>
	page.evaluate((places) => {
		const thread = (href: string | null) =>
			href
				? /\/(?:threads|investigations|incidents)\/([^/?#]+)/.exec(href)?.[1]
				: undefined;
		const out: ShownFact[] = [];
		for (const el of Array.from(
			document.querySelectorAll<HTMLElement>("[data-fact]"),
		)) {
			const id = el.dataset.fact ?? "";
			if (el.parentElement?.closest(`[data-fact="${id}"]`)) continue;
			const r = el.getBoundingClientRect();
			if (r.width < 2 || r.height < 2) continue;
			if (
				r.bottom <= 0 ||
				r.right <= 0 ||
				r.top >= innerHeight ||
				r.left >= innerWidth
			)
				continue;
			if (
				!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
			)
				continue;
			let hidden = false;
			for (let a = el.parentElement; a && !hidden; a = a.parentElement) {
				const b = a.getBoundingClientRect();
				hidden =
					(b.width < 2 || b.height < 2) &&
					getComputedStyle(a).overflow !== "visible";
			}
			if (hidden) continue;
			const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
			const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
			const hit = document.elementFromPoint(x, y);
			if (hit && !el.contains(hit) && !hit.contains(el)) continue;
			let place = "page";
			for (let a: Element | null = el; a; a = a.parentElement) {
				const p = places.find((q) => a?.matches(q.match));
				if (p) {
					place = p.id;
					break;
				}
			}
			// An element in no declared place names its nearest test ids, so a place can be added.
			const near =
				place === "page"
					? Array.from({ length: 12 }, (_, i) => i)
							.reduce<Element[]>((acc) => {
								const up = (acc.at(-1) ?? el).parentElement;
								return up ? [...acc, up] : acc;
							}, [])
							.map((a) => a.getAttribute("data-testid"))
							.filter(Boolean)
							.slice(0, 3)
							.join(" < ")
					: undefined;
			out.push({
				...(near ? { near } : {}),
				fact: id,
				about:
					thread(el.closest("a[href]")?.getAttribute("href") ?? null) ??
					// A card's status and meta sit beside its stretched link, not inside it.
					thread(
						el
							.closest("li, [role=listitem]")
							?.querySelector(
								"a[href*='/threads/'], a[href*='/investigations/'], a[href*='/incidents/']",
							)
							?.getAttribute("href") ?? null,
					) ??
					thread(location.pathname) ??
					location.pathname,
				place,
				text: (
					el.getAttribute("aria-label") ??
					(el.textContent?.trim() ||
						el.closest("[aria-label]")?.getAttribute("aria-label")) ??
					""
				)
					.replace(/\s+/g, " ")
					.slice(0, 50),
			});
		}
		return out;
	}, FACT_PLACES);

/** The app writes its theme as a host-only cookie, which outlives a domain one: clear both, set one. */
/**
 * Once the import list shows in the Add project dialog, the body is the one scroller and it has
 * scrolled the count to its top edge; the page and the dialog panel stay put (rule 20).
 */
async function expectImportAtTop(page: Page) {
	const body = page.getByTestId("add-project-body");
	await expect
		.poll(() => body.evaluate((el) => el.scrollTop), { timeout: 5_000 })
		.toBeGreaterThan(0);
	expect(
		await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0),
		"the page does not scroll",
	).toBe(0);
	expect(
		await page.getByTestId("add-project-dialog").evaluate((el) => el.scrollTop),
		"the dialog panel does not scroll",
	).toBe(0);
	await expect
		.poll(
			async () => {
				const count = await page.getByTestId("import-count").boundingBox();
				const edge = await body.boundingBox();
				return count && edge ? Math.abs(count.y - edge.y) : null;
			},
			{ timeout: 5_000 },
		)
		.toBeLessThanOrEqual(8);
}

async function theme(page: Page, value: Theme) {
	const url = test.info().project.use.baseURL ?? "http://localhost";
	await page.context().clearCookies({ name: "prismalens-theme" });
	await page
		.context()
		.addCookies([
			{ name: "prismalens-theme", value, url: `${new URL(url).origin}/` },
		]);
}

/**
 * WCAG axe for a page. A `sandbox=""` artifact frame runs no timers, so axe's run inside it
 * never settles and analyze() waits forever; the frame holds inert HTML.
 */
const wcag = (page: Page) =>
	new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21aa"])
		.exclude('iframe[sandbox=""]');

async function measure(page: Page, errors: string[]): Promise<Measure> {
	const axe = await wcag(page).exclude(".tsqd-parent-container").analyze();
	const contrast = axe.violations
		.filter((v) => v.id === "color-contrast")
		.flatMap((v) =>
			v.nodes.map((n) => ({
				ratio: /contrast of ([\d.]+)/.exec(n.failureSummary ?? "")?.[1] ?? "?",
				text: n.html.replace(/\s+/g, " ").slice(0, 90),
				target: n.target.join(" "),
			})),
		);
	const axeOther = axe.violations
		.filter((v) => v.id !== "color-contrast")
		.map(
			(v) =>
				`${v.id} (${v.nodes.length}): ${v.nodes[0]?.html.replace(/\s+/g, " ").slice(0, 80) ?? ""}`,
		);
	const { smallTargets, tapOverlaps, clipped, controls } =
		await page.evaluate(measurePage);
	return {
		contrast,
		smallTargets,
		tapOverlaps,
		clipped,
		facts: await shownFacts(page),
		sideways: await sidewaysFaults(page),
		windowScroll: await windowScrollFaults(page),
		viewport: page.viewportSize() ?? { width: 0, height: 0 },
		consoleErrors: errors.splice(0),
		axeOther,
		controls,
	};
}

test("design coverage matrix", async ({
	page,
	agents,
	alertmanager,
	deliverWebhook,
}) => {
	mkdirSync(OUT, { recursive: true });
	await hideQueryDevtools(page);
	const link: SlowLinkHandle | null = SLOW ? await slowLink(page) : null;
	const errors: string[] = [];
	page.on("console", (m) => {
		if (m.type() === "error") errors.push(m.text().slice(0, 160));
	});
	page.on("pageerror", (e) =>
		errors.push(`pageerror: ${e.message.slice(0, 160)}`),
	);
	const report: Record<string, Measure> = {};
	const walk: Record<string, string[]> = {};
	// Written after every measurement, so a run that dies part-way still leaves its numbers.
	const save = () =>
		writeFileSync(
			join(OUT, "matrix.json"),
			`${JSON.stringify({ walk, report }, null, 2)}\n`,
		);

	// The page's own tasks, read before the screenshot and axe pass add the harness's; reset after
	// each shot, so a shot without a navigation counts from the one before it (#1130).
	const pageTiming = async () =>
		link
			? {
					longestTaskMs: await link.longestTask(),
					longestFrame: await link.longestFrameScripts(),
				}
			: {};
	const shoot = async (
		name: string,
		path: string,
		ready: (p: Page) => Promise<unknown>,
		opts: {
			widths?: readonly (typeof WIDTHS)[number][];
			themes?: readonly Theme[];
			measureIt?: boolean;
		} = {},
	) => {
		for (const t of opts.themes ?? THEMES) {
			await theme(page, t);
			for (const size of opts.widths ?? WIDTHS) {
				await page.setViewportSize({ width: size.w, height: size.h });
				const frame =
					path === "/new"
						? "home"
						: path === "/_design"
							? "design-gallery"
							: path.startsWith("/schedules/")
								? "transcript"
								: /^\/threads\/[^/?]+/.test(path)
									? "thread-page"
									: path.startsWith("/projects/")
										? "project-page"
										: undefined;
				// The dev server now and then fails the client entry under load; a second load settles it.
				const t0 = Date.now();
				await visit(page, path, frame).catch(() => visit(page, path, frame));
				const firstContentMs = Date.now() - t0;
				await ready(page);
				if (frame === "thread-page") await boxLoaded(page);
				await page.waitForTimeout(400);
				const key = `${name}-${size.w}-${t}`;
				const timing = await pageTiming();
				await page.screenshot({
					path: join(OUT, `${key}.png`),
					animations: "disabled",
				});
				if (opts.measureIt !== false) {
					report[key] = {
						...(await measure(page, errors)),
						firstContentMs,
						...timing,
					};
					save();
				}
				await link?.resetTasks();
			}
		}
	};
	const shotHere = async (key: string, doMeasure = true) => {
		await boxLoaded(page);
		await page.waitForTimeout(300);
		const timing = await pageTiming();
		await page.screenshot({
			path: join(OUT, `${key}.png`),
			animations: "disabled",
		});
		if (doMeasure) {
			report[key] = { ...(await measure(page, errors)), ...timing };
			save();
		}
		await link?.resetTasks();
	};

	// Empty: a new install with an agent.
	await page.request.post("/api/settings/danger/reset-data", {
		data: { confirmation: "RESET" },
	});
	const seeded = (await (
		await page.request.get("/api/services?limit=100")
	).json()) as { data: { id: string }[] };
	for (const s of seeded.data)
		await page.request.delete(`/api/services/${s.id}`);
	agents.install(["claude-agent-acp"], "claude");
	await page.request.post("/api/settings/harness/check", {
		data: { id: "claude-code" },
	});
	await page.request.patch("/api/settings/harness", {
		data: { harness: "claude-code" },
	});
	await page.request.put("/api/settings/telemetry", {
		data: { noticed: true, dismissed: true },
	});

	// First run's one-time screen (#1239), brought back for its shot and put away for the rest.
	const apiOrigin = apiOriginOf(test.info().project.use.baseURL);
	await setFirstRunDone(page, false, apiOrigin);
	const leaveHost = await asHostBrowser(page, apiOrigin);
	await shoot("welcome", "/welcome", (p) =>
		expect(p.getByTestId("welcome")).toBeVisible(),
	);
	await leaveHost();
	await setFirstRunDone(page, true, apiOrigin);

	const home = (p: Page) => expect(p.getByTestId("home")).toBeVisible();
	await shoot("empty-home", "/new", home);
	await shoot("empty-alerts", "/alerts", (p) =>
		expect(p.getByTestId("alerts-none")).toBeVisible(),
	);
	await shoot("empty-services", "/services", (p) =>
		expect(p.getByTestId("services-empty")).toBeVisible(),
	);
	await shoot("settings", "/settings", (p) =>
		expect(p.getByTestId("settings-frame")).toBeVisible(),
	);
	// Settings and Usage (#1101 cats 17 and 18): search, the new pages, a remap and a dangerous confirm.
	await shoot("settings-search", "/settings?tab=general&q=model", (p) =>
		expect(p.getByTestId("settings-result").first()).toBeVisible(),
	);
	for (const tab of ["models", "permissions", "organizer", "shortcuts"])
		await shoot(`settings-${tab}`, `/settings?tab=${tab}`, (p) =>
			expect(p.getByTestId("settings-title")).toBeVisible(),
		);
	await shoot("settings-projects-empty", "/settings?tab=projects", (p) =>
		expect(p.getByTestId("projects-none")).toBeVisible(),
	);
	for (const t of ["tokens", "cost", "limits"])
		await shoot(`usage-${t}`, "/settings?tab=usage", async (p) => {
			await p.getByRole("tab", { name: new RegExp(t, "i") }).click();
			await expect(p.getByRole("tab", { selected: true })).toBeVisible();
		});
	await theme(page, "dark");
	await page.setViewportSize({ width: DESK.w, height: DESK.h });
	await visit(page, "/settings?tab=shortcuts");
	await page.getByTestId("shortcut-app.search-remap").click();
	await shotHere(`settings-shortcut-recording-${DESK.w}-dark`);
	await page.keyboard.press("Escape");
	await visit(page, "/settings?tab=permissions");
	// The matrix's fake agents can run, so each lists a level select.
	await page.locator('[data-testid$="-select"]').first().click();
	await page.getByRole("option", { name: "Full access" }).click();
	await expect(
		page.getByTestId("permissions-full-access-confirm"),
	).toBeVisible();
	await shotHere(`settings-dangerous-confirm-${DESK.w}-dark`);
	await page.getByTestId("permissions-full-access-confirm-cancel").click();

	// Interaction states at the desk width, in each theme.
	for (const t of THEMES) {
		await theme(page, t);
		await page.setViewportSize({ width: DESK.w, height: DESK.h });
		await visit(page, "/services");
		await page.getByTestId("add-service").first().click();
		await expect(page.getByRole("dialog")).toBeVisible();
		await shotHere(`dialog-add-service-${DESK.w}-${t}`);
		await page.getByTestId("service-more").click();
		await shotHere(`dialog-add-service-more-${DESK.w}-${t}`);
		await page.keyboard.press("Escape");
		// Add project from the agents' history, through Home's picker: the list scrolls inside the box (rule 20).
		await page.route("**/projects/import/available", (r) =>
			r.fulfill({ json: IMPORT_AVAILABLE }),
		);
		await page.route("**/projects/import/scan", (r) =>
			r.fulfill({ json: LONG_SCAN }),
		);
		for (const h of [DESK.h, 600]) {
			await page.setViewportSize({ width: DESK.w, height: h });
			await visit(page, "/new", "home");
			await page.getByTestId("composer-subject").click();
			await page.getByRole("option", { name: "Add project" }).click();
			await page.getByTestId("add-project-row-agents").click();
			await expect(page.getByTestId("import-list")).toBeVisible();
			await expectImportAtTop(page);
			await shotHere(`dialog-import-long-${DESK.w}x${h}-${t}`);
			await page.keyboard.press("Escape");
		}
		await page.unroute("**/projects/import/available");
		await page.unroute("**/projects/import/scan");
		await page.setViewportSize({ width: DESK.w, height: DESK.h });
		// Add project at the desk and in a short window: its box never scrolls, its body does (rule 20).
		for (const h of [DESK.h, 600]) {
			await page.setViewportSize({ width: DESK.w, height: h });
			await visit(page, "/settings?tab=projects&add=1");
			await expect(page.getByTestId("add-project-dialog")).toBeVisible();
			await shotHere(`dialog-add-project-${DESK.w}x${h}-${t}`);
			await page.keyboard.press("Escape");
		}
		await page.setViewportSize({ width: DESK.w, height: DESK.h });
		await visit(page, "/new");
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("thread-search")).toBeVisible();
		await shotHere(`palette-${DESK.w}-${t}`);
		await page.keyboard.press("Escape");
		await page.getByTestId("nav-new").hover();
		await shotHere(`hover-nav-${DESK.w}-${t}`, false);
		await page.getByTestId("home").getByTestId("composer-input").fill("x");
		await page.getByTestId("composer-send").hover();
		await shotHere(`hover-send-${DESK.w}-${t}`, false);
	}

	// Keyboard-only walk: Tab stops on Home and in Add service.
	await theme(page, "dark");
	for (const [name, path, open] of [
		["home", "/new", null],
		["add-service", "/services", "add-service"],
	] as const) {
		await visit(page, path);
		if (open) {
			await page.getByTestId(open).first().click();
			await expect(page.getByRole("dialog")).toBeVisible();
		} else await page.locator("body").click({ position: { x: 700, y: 760 } });
		walk[name] = [];
		for (let i = 0; i < 14; i++) {
			await page.keyboard.press("Tab");
			const stop = await page.evaluate(() => {
				const el = document.activeElement as HTMLElement | null;
				if (!el) return "none";
				const ringed = (n: Element) => {
					const s = getComputedStyle(n);
					return (
						(s.outlineStyle !== "none" &&
							Number.parseFloat(s.outlineWidth) > 0) ||
						/0px 0px 0px [1-9]/.test(s.boxShadow)
					);
				};
				// The element's own ring, or the nearest ancestor's that a :focus-within draws, at any depth.
				let visible = el !== document.body && ringed(el);
				for (
					let up = el.parentElement;
					!visible && up && up !== document.body;
					up = up.parentElement
				)
					visible = up.matches(":focus-within") && ringed(up);
				if (el === document.body) return "(page end, wraps)";
				const label =
					el.getAttribute("aria-label") ??
					(el as HTMLInputElement).labels?.[0]?.textContent ??
					el.getAttribute("placeholder") ??
					el.textContent?.trim().slice(0, 30) ??
					el.tagName;
				return `${label}${visible ? "" : " [no focus ring]"}`;
			});
			walk[name].push(stop);
			if (i < 6)
				await page.screenshot({
					path: join(OUT, `tab-${name}-${String(i + 1).padStart(2, "0")}.png`),
				});
		}
		await page.keyboard.press("Escape");
	}

	// One service, then many incidents with long names, a failed and a live run.
	await ensureService(page, {
		name: "checkout-api-eu-west-payments-gateway-v2",
		displayName: "Checkout API EU West Payments Gateway v2",
	});
	await shoot("one-service-home", "/new", home, { widths: [DESK] });

	// Plain chats are the default case (harness first): one, many, running, finished.
	const chat = async (text: string, accessLevel?: "supervised") => {
		const made = await page.request.post("/api/incidents", {
			data: { title: text, tags: ["chat"] },
		});
		const { id } = (await made.json()) as { id: string };
		const started = await page.request.post(`/api/incidents/${id}/chat`, {
			data: { text, ...(accessLevel ? { accessLevel } : {}) },
		});
		expect(started.ok(), await started.text()).toBe(true);
		return id;
	};
	const firstChat = await chat(
		"Why does the cart page reload twice on submit?",
	);
	const firstRun = await waitForRun(
		page,
		firstChat,
		(r) => r.status === "completed",
		"chat",
	);
	await shoot("chat-finished", `/incidents/${firstChat}/conversation`, (p) =>
		expect(p.getByTestId("transcript")).toBeVisible(),
	);
	// The same chat on its thread page, with its agent, composer and box: one fact, one place (#1101).
	await shoot("chat-thread", `/threads/${firstRun.id}`, (p) =>
		p.getByTestId("thread-title").waitFor(),
	);
	for (const q of [
		"Explain the retry logic in the payments client",
		"Where do we set the session timeout?",
		"Add a test for the discount rounding bug",
		"Summarise what changed in the checkout module this week",
		"Is the cache key for product pages too broad?",
	])
		await chat(q);
	const runningChat = await chat(
		"Trace why login is slow on staging fake-session:live",
	);
	await waitForRun(
		page,
		runningChat,
		(r) => r.status === "running",
		"chat run",
	);
	await shoot("chat-running", `/incidents/${runningChat}/conversation`, (p) =>
		expect(p.getByTestId("transcript")).toBeVisible(),
	);
	await shoot("chats-home", "/new", home);
	for (let i = 0; i < 42; i++)
		await page.request.post("/api/incidents", {
			data: {
				title:
					i % 3 === 0
						? `Checkout latency p99 above 2s for EU customers on the payments gateway after deploy ${i}`
						: `Incident ${i} queue lag`,
			},
		});
	const failed = await fireIncident(page, alertmanager, deliverWebhook, {
		name: "BooklogrWorkerCrashLoopWithAVeryLongAlertNameForTruncation",
		service: LIVE,
		severity: "high",
		session: "failure",
	});
	await waitForRun(page, failed.id, (r) => r.status === "failed", "failed");
	const done = await fireIncident(page, alertmanager, deliverWebhook, {
		name: "BooklogrApiLatencyP99High",
		service: LIVE,
		severity: "critical",
		session: "success",
	});
	await waitForRun(page, done.id, (r) => r.status === "completed", "done");
	const live = await fireIncident(page, alertmanager, deliverWebhook, {
		name: "BooklogrCacheMissSpike",
		service: LIVE,
		severity: "warning",
		session: "live",
	});
	await waitForRun(page, live.id, (r) => r.status === "running", "live");

	await shoot("many-board", "/incidents", (p) =>
		expect(p.getByTestId("inbox")).toBeVisible(),
	);
	await shoot("new", "/new", home);

	// Trigger variants in the same slots: a generic webhook, an ask, a schedule.
	const { token } = (await (
		await page.request.get("/api/webhooks/token")
	).json()) as { token: string };
	const hook = await page.request.post("/api/webhooks/generic", {
		headers: { authorization: `Bearer ${token}` },
		data: {
			title: "CI failed on main",
			source: "ci",
			serviceName: LIVE.name,
			severity: "medium",
			labels: { branch: "main", job: "build" },
		},
	});
	expect(hook.ok(), await hook.text()).toBe(true);
	const { incidentId: hookId } = (await hook.json()) as { incidentId: string };
	// The event names its service, so a run starts and the thread may open on its transcript (#1008).
	await shoot("webhook-thread", `/incidents/${hookId}`, (p) =>
		expect(
			p.getByTestId("incident-overview").or(p.getByTestId("situation")),
		).toBeVisible(),
	);
	const asking = await fireIncident(page, alertmanager, deliverWebhook, {
		name: "PaymentsQueueBacklog",
		service: LIVE,
		severity: "high",
		session: "ask",
	});
	await waitForRun(
		page,
		asking.id,
		// An alert-started run refuses the ask, so it may already have ended.
		(r) => !["pending", "queued", "starting"].includes(r.status),
		"asking",
	);
	await shoot("ask-thread", `/incidents/${asking.id}/conversation`, (p) =>
		expect(p.getByTestId("transcript")).toBeVisible(),
	);
	await shoot("sidebar-sections", "/new", home, { widths: [DESK] });
	// The row's fixed lines (#1020): place and status corner, title, meta with its badges; on a phone, in its Menu drawer.
	await shoot(
		"sidebar-rows",
		"/new",
		async (p) => {
			await home(p);
			const phone = (p.viewportSize()?.width ?? DESK.w) < 768;
			if (phone) await p.getByTestId("strip-menu").click();
			const list = phone ? p.getByTestId("phone-menu") : p;
			await expect(list.getByTestId("thread-row").first()).toBeVisible();
		},
		{ widths: WIDTHS.filter((w) => w === DESK || w.w < 768) },
	);
	// What starts threads without you (#1020); the sidebar is the thread list (03d1002a4).
	await shoot("automation-page", "/settings?tab=triggers", (p) =>
		expect(p.getByTestId("automation-page")).toBeVisible(),
	);
	// The Ctrl K palette (#1101 category 19): its preview, then a thread's row actions.
	for (const t of THEMES) {
		await theme(page, t);
		await page.setViewportSize({ width: DESK.w, height: DESK.h });
		// No Threads page since 03d1002a4; the palette opens from New.
		await visit(page, "/new");
		await page.keyboard.press("Control+k");
		// Row actions are a thread's: highlight one before Alt+Enter.
		await page.getByTestId("thread-search-result").first().hover();
		await expect(page.getByTestId("palette-preview-thread")).toBeVisible();
		await shotHere(`palette-preview-${DESK.w}-${t}`);
		await page.keyboard.press("Alt+Enter");
		await expect(page.getByTestId("palette-row-action-open")).toBeVisible();
		await shotHere(`palette-row-actions-${DESK.w}-${t}`);
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
	}

	// A schedule's run, and Home after time away (both in the same slots as any thread).
	const svc = await ensureService(page, LIVE);
	const sched = await page.request.post("/api/schedules", {
		data: {
			name: "Nightly checkout check",
			serviceId: svc,
			runbook: null,
			brief: "Check error rates and slow queries from the last day.",
			recurrence: { type: "cron", expr: "0 2 * * *", timezone: "UTC" },
			harness: "claude-code",
			model: null,
			effort: null,
			missedPolicy: "skip",
			catchUpMinutes: 60,
		},
	});
	expect(sched.ok(), await sched.text()).toBe(true);
	const { id: schedId } = (await sched.json()) as { id: string };
	expect(
		(
			await page.request.post(`/api/schedules/${schedId}/run`, { data: {} })
		).ok(),
	).toBe(true);
	let schedRun: string | null = null;
	await expect
		.poll(
			async () => {
				const d = (await (
					await page.request.get(`/api/schedules/${schedId}`)
				).json()) as {
					ticks: { run: { id: string; status: string } | null }[];
				};
				const run = d.ticks.find((t) => t.run?.status === "completed")?.run;
				schedRun = run?.id ?? null;
				return !!run;
			},
			{ timeout: 60_000 },
		)
		.toBe(true);
	await shoot(
		"schedule-run",
		`/schedules/${schedId}/runs/${schedRun}`,
		(p) => expect(p.getByTestId("transcript")).toBeVisible(),
		{ widths: [DESK] },
	);
	// Home after time away reads the server's unread events (#1101 category 3); 546388e43 made it one digest.
	await shoot(
		"away-board",
		"/new",
		(p) => expect(p.getByTestId("away-digest")).toBeVisible(),
		{ widths: [DESK] },
	);
	await shoot("live-run", `/incidents/${live.id}/conversation`, (p) =>
		expect(p.getByTestId("transcript")).toBeVisible(),
	);
	// A thread with a run opens on its transcript, the summary above it (#1020).
	await shoot("finished", `/incidents/${done.id}`, (p) =>
		expect(p.getByTestId("situation")).toBeVisible(),
	);
	await shoot("incident-panel", `/incidents/${done.id}`, async (p) => {
		await p.getByTestId("transcript-report-overview").click();
		await expect(p.getByTestId("run-details-incident")).toBeVisible();
	});
	// With the panel closed, as the acceptance test asks: the panel shot above leaves it open.
	await shoot("failed", `/incidents/${failed.id}/conversation`, async (p) => {
		await expect(p.getByTestId("run-page")).toBeVisible();
		// The remembered panel renders deferred (#1130), so it can show after the page does.
		const close = p
			.getByTestId("run-details-close")
			.or(p.getByTestId("run-details").getByTestId("panel-toggle"));
		await close.waitFor({ timeout: 3000 }).then(
			() => close.click(),
			() => {},
		);
		await expect(p.getByTestId("run-details-incident")).toBeHidden();
	});
	// A provider stop on a real run (#1101): the dock above the box, Limited or Blocked.
	for (const [session, state, name] of [
		["limit-mid-turn", "resuming", "PaymentsLimitMidTurn"],
		["api-rate-limit", "retrying", "PaymentsRateLimited"],
		["api-key-rejected", "blocked", "PaymentsKeyRejected"],
		["api-overloaded-gave-up", "gaveUp", "PaymentsProviderBusy"],
	] as const) {
		const stopped = await fireIncident(page, alertmanager, deliverWebhook, {
			name,
			service: LIVE,
			severity: "high",
			session,
		});
		await waitForRun(
			page,
			stopped.id,
			(r) => r.status === "failed",
			`the ${session} run to stop`,
		);
		await shoot(
			`stop-${session}`,
			`/incidents/${stopped.id}/conversation`,
			(p) =>
				expect(p.getByTestId("limit-dock")).toHaveAttribute(
					"data-state",
					state,
				),
		);
	}
	// The state gallery: shared components from fixtures, no data behind them. A dev page, not a
	// product screen: the slow run leaves it to the kit test, which shoots it unthrottled.
	await shoot(
		"design-gallery",
		"/_design",
		(p) => expect(p.getByTestId("design-gallery")).toBeVisible(),
		{ widths: SLOW ? [] : WIDTHS },
	);
	await shoot("many-services", "/services", (p) =>
		expect(p.getByTestId("services-page")).toBeVisible(),
	);

	// An open menu and the sidebar row's hover and focus, at the desk width.
	for (const t of THEMES) {
		await theme(page, t);
		await page.setViewportSize({ width: DESK.w, height: DESK.h });
		await visit(page, `/incidents/${done.id}`);
		await page.getByTestId("header-more").click();
		await shotHere(`menu-action-${DESK.w}-${t}`);
		await page.keyboard.press("Escape");
		const row = page.getByTestId("thread-row").first();
		await row.hover();
		await shotHere(`hover-row-${DESK.w}-${t}`, false);
		await row.focus();
		await shotHere(`focus-row-${DESK.w}-${t}`, false);
	}

	// Loading and API failure on the board.
	await theme(page, "dark");
	await page.setViewportSize({ width: DESK.w, height: DESK.h });
	await page.route("**/api/incidents?*", async (r) => {
		await new Promise((f) => setTimeout(f, 4000));
		await r.fallback();
	});
	await page.goto("/incidents");
	await page.waitForTimeout(800);
	await shotHere(`loading-board-${DESK.w}-dark`, false);
	await page.unrouteAll({ behavior: "ignoreErrors" });
	await page.route("**/api/incidents**", (r) => r.abort());
	await page.goto("/incidents");
	await page.waitForTimeout(3000);
	await shotHere(`error-board-${DESK.w}-dark`);
	await page.unrouteAll({ behavior: "ignoreErrors" });

	// The live run as frames, then with reduced motion.
	const again = await fireIncident(page, alertmanager, deliverWebhook, {
		name: "BooklogrFramesSpike",
		service: LIVE,
		severity: "warning",
		session: "live",
	});
	await visit(page, `/incidents/${again.id}/conversation`);
	for (let i = 0; i < 5; i++) {
		await page.screenshot({ path: join(OUT, `frames-live-${i + 1}.png`) });
		await page.waitForTimeout(300);
	}
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.reload();
	await expect(page.getByTestId("run-page")).toBeVisible();
	await page.waitForTimeout(500);
	await page.screenshot({ path: join(OUT, "frames-live-reduced.png") });

	// A chat that waits on an approval: the sidebar's Waiting for you, at every width (#1020).
	await chat("Rotate the staging API key fake-session:ask", "supervised");
	try {
		await page.goto("/new");
		await expect(page.getByTestId("thread-section-waiting")).toBeVisible({
			timeout: 20_000,
		});
		await shoot("sidebar-waiting", "/new", (p) =>
			expect(p.getByTestId("thread-section-waiting")).toBeVisible(),
		);
	} catch {
		console.log(
			"matrix: no waiting thread appeared; sidebar-waiting shows none",
		);
	}

	// A long thread (#1101 categories 12-14): the rail and its marks, find in each
	// state, a failed page, the N new pill and the reconnect line.
	const long = seedLongThread(2500);
	const longPath = `/threads/${long.id}`;
	await shoot("thread-long", longPath, (p) =>
		expect(p.getByTestId("transcript")).toBeVisible(),
	);
	for (const t of THEMES) {
		await theme(page, t);
		await page.setViewportSize({ width: DESK.w, height: DESK.h });
		await visit(page, longPath, "thread-page");
		// The rail draws a window of dashes round its cursor; PageUp walks it back one break
		// at a time until the usage limit is in it. Bounded: a missing mark fails in seconds.
		const rail = page.getByTestId("rail").first();
		await page.keyboard.press("Shift");
		await rail.focus();
		const limitTick = rail.locator('[data-rail-item="limit"]').first();
		for (let i = 0; i < 12 && (await limitTick.count()) === 0; i++)
			await page.keyboard.press("PageUp");
		await expect(limitTick).toBeAttached({ timeout: 10_000 });
		// Not a box read once: PageUp moves the window, so a box read mid-move put the pointer on a
		// neighbour's dash (#1238). hover() waits for the dash to hold still and checks it takes the pointer.
		await limitTick.hover();
		// Hover shows the dash's card beside it: one dash per turn or break.
		await expect(rail.getByTestId("rail-card")).toContainText("Usage limit", {
			timeout: 5_000,
		});
		await shotHere(`thread-rail-hover-${DESK.w}-${t}`);
		await page.mouse.move(0, 0);
		await page.keyboard.press("Escape");

		await page.keyboard.press("Control+f");
		const count = page.getByTestId("find-count");
		await page.getByTestId("find-input").fill("pool");
		await expect(count).toHaveText(/^\d+\/\d+$/, { timeout: 20_000 });
		await shotHere(`thread-find-hits-${DESK.w}-${t}`);
		await page.getByTestId("find-input").fill("zzz-nothing");
		await expect(count).toHaveText("0/0", { timeout: 20_000 });
		await shotHere(`thread-find-none-${DESK.w}-${t}`);
		await page.route("**/search?**", async (r) => {
			await new Promise((ok) => setTimeout(ok, 4000));
			await r.fallback().catch(() => {});
		});
		await page.getByTestId("find-input").fill("checkout");
		await expect(count).toHaveAttribute("data-state", "counting");
		await shotHere(`thread-find-counting-${DESK.w}-${t}`);
		await page.unrouteAll({ behavior: "ignoreErrors" });
		// A failed search, not a lost connection: an aborted request reads as the host being down.
		await page.route("**/search?**", (r) =>
			r.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
		);
		await page.getByTestId("find-input").fill("rollback");
		await expect(page.getByTestId("find-retry")).toBeVisible({
			timeout: 20_000,
		});
		await shotHere(`thread-find-retry-${DESK.w}-${t}`);
		await page.unrouteAll({ behavior: "ignoreErrors" });
		await page.keyboard.press("Escape");

		// Find moved the window; reopen at the tail, where older pages are still to load.
		await visit(page, longPath, "thread-page");
		await page.route("**/window/page?**", (r) => r.abort());
		const edge = page.getByTestId("transcript-edge-before");
		// The edge row renders only near the top, so scroll there until it shows the failure.
		await expect(async () => {
			await page
				.getByTestId("transcript-scroller")
				.evaluate((el) => el.scrollTo(0, 0), undefined, { timeout: 2000 });
			await expect(edge).toHaveAttribute("data-state", "error", {
				timeout: 1500,
			});
		}).toPass({ timeout: 40_000 });
		await shotHere(`thread-page-retry-${DESK.w}-${t}`);
		await page.unrouteAll({ behavior: "ignoreErrors" });

		const live = await liveStreamOnce(page, long.id, "New answer below.");
		await visit(page, longPath, "thread-page");
		await page
			.getByTestId("transcript-scroller")
			.evaluate((el) => el.scrollBy(0, -1200));
		live.release();
		await expect(page.getByTestId("transcript-new")).toBeVisible({
			timeout: 20_000,
		});
		await expect(page.getByTestId("transcript-reconnecting")).toBeVisible({
			timeout: 20_000,
		});
		await shotHere(`thread-new-reconnecting-${DESK.w}-${t}`);
		await page.unrouteAll({ behavior: "ignoreErrors" });
	}

	// Last, so no state above gains a row (#1020): one project thread with every badge. Its
	// place, branch and two commits are real; the e2e stack has no code host and a project
	// thread no incident, so the feed is given a two-PR stack and an incident's alerts.
	const badged = await projectThreadWithCommits(page, 2);
	await page.route("**/api/threads/feed**", async (route) => {
		const res = await route.fetch();
		const feed = (await res.json()) as {
			units: { incident: unknown; threads: Record<string, unknown>[] }[];
		};
		for (const unit of feed.units) {
			const row = unit.threads.find((r) => r.id === badged.id);
			if (!row) continue;
			unit.incident = {
				id: "6b0f8e7a-2c41-4d0e-9a51-3f2a8c9d1e04",
				number: 7,
				title: "Checkout retries time out",
				severity: "high",
				status: "open",
				alertCount: 3,
			};
			row.pr = {
				number: 42,
				tone: "open",
				count: 2,
				title: "Tidy the retry helper",
				stack: [
					{ number: 42, tone: "open", title: "Tidy the retry helper" },
					{ number: 41, tone: "merged", title: "Extract the retry helper" },
				],
			};
		}
		await route.fulfill({ response: res, json: feed });
	});
	await shoot(
		"sidebar-row-badges",
		"/new",
		async (p) => {
			await home(p);
			const row = p.locator(
				`[data-testid="thread-row"][data-id="${badged.id}"]`,
			);
			await expect(row.getByTestId("row-place")).toHaveAttribute(
				"aria-label",
				"Project shop",
			);
			await expect(row.getByTestId("row-branch")).toHaveAttribute(
				"aria-label",
				`Branch ${badged.branch}`,
			);
			const badges = row.locator('[data-testid^="row-badge-"]');
			await expect(badges).toHaveCount(4);
			expect(
				await badges.evaluateAll((els) =>
					els.map((e) => [
						e.getAttribute("data-testid"),
						e.getAttribute("aria-label"),
					]),
				),
			).toEqual([
				["row-badge-pr", "2 PRs, newest #42, open"],
				["row-badge-commits", "2 commits"],
				["row-badge-alerts", "3 alerts"],
				["row-badge-agent", AGENT_LABEL],
			]);
			// The row is redrawn once when its lazy context menu arrives (data-surface marks it), and a
			// list scroll cancels a rest (useRest): wait for both before the one hover.
			await expect(
				p.locator(
					`[data-testid="thread-row-wrap"][data-surface="thread.row"]:has([data-id="${badged.id}"])`,
				),
			).toHaveCount(1);
			await row.scrollIntoViewIfNeeded();
			await p.evaluate(
				() =>
					new Promise<void>((r) =>
						requestAnimationFrame(() => requestAnimationFrame(() => r())),
					),
			);
			await row.getByTestId("row-title").hover();
			await expect(p.getByTestId("row-rest-card")).toBeVisible();
		},
		{ widths: [DESK] },
	);
	await page.unrouteAll({ behavior: "ignoreErrors" });

	// The composer's workspace chip on that project, whose thread left a real worktree; then
	// while the run base loads (no chip yet) and when it fails (no chip, the default is sent).
	const projectPath = `/projects/${badged.repositoryId}`;
	const projectReady = (p: Page) =>
		expect(p.getByTestId("project-page")).toBeVisible();
	await shoot("workspace-chip-open", projectPath, async (p) => {
		await p.getByTestId("composer-workspace").click();
		await expect(p.getByTestId("workspace-existing").first()).toBeVisible();
	});
	await page.route("**/run-base**", async (r) => {
		await new Promise((f) => setTimeout(f, 4000));
		await r.fallback().catch(() => {});
	});
	await shoot("workspace-chip-loading", projectPath, projectReady, {
		measureIt: false,
	});
	await page.unrouteAll({ behavior: "ignoreErrors" });
	await page.route("**/run-base**", (r) => r.abort());
	await shoot("workspace-chip-error", projectPath, projectReady, {
		measureIt: false,
	});
	await page.unrouteAll({ behavior: "ignoreErrors" });
	// Settings › Projects with the project, while its list loads, and when the list fails.
	await shoot("settings-projects", "/settings?tab=projects", (p) =>
		expect(p.getByTestId("project-row").first()).toBeVisible(),
	);
	const repoList = (u: URL) => u.pathname.endsWith("/api/repositories");
	await page.route(repoList, async (r) => {
		await new Promise((f) => setTimeout(f, 4000));
		await r.fallback().catch(() => {});
	});
	await shoot(
		"settings-projects-loading",
		"/settings?tab=projects",
		(p) => expect(p.getByTestId("projects-page")).toBeVisible(),
		{ measureIt: false },
	);
	await page.unrouteAll({ behavior: "ignoreErrors" });
	await page.route(repoList, (r) => r.abort());
	await shoot(
		"settings-projects-error",
		"/settings?tab=projects",
		// The list query retries before it shows the failure.
		(p) =>
			expect(p.getByTestId("state-problem")).toBeVisible({ timeout: 30_000 }),
		{ measureIt: false },
	);
	await page.unrouteAll({ behavior: "ignoreErrors" });

	// A person-started thread where the agent's ask is still waiting in the composer dock.
	await installStreamDouble(page);
	await serveWatchThread(page, waitingAskThreadState());
	await shoot("ask-waiting", `/threads/${WATCH_THREAD_ID}`, (p) =>
		expect(p.getByTestId("dock-ask")).toBeVisible(),
	);
	await page.unrouteAll({ behavior: "ignoreErrors" });

	save();
});

/**
 * A project thread run in its own worktree on a named branch, then `commits` commits made
 * there, as an agent's work leaves them. Returns the thread's id and its branch.
 */
async function projectThreadWithCommits(page: Page, commits: number) {
	const workspace = process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "";
	expect(workspace, "the e2e stack's workspace").not.toBe("");
	const git = (cwd: string, ...a: string[]) =>
		execFileSync(
			"git",
			[
				"-c",
				"user.name=PrismaLens e2e",
				"-c",
				"user.email=e2e@example.com",
				...a,
			],
			{ cwd, encoding: "utf8" },
		).trim();
	const source = join(workspace, `matrix-badges-${Date.now()}`, "shop");
	mkdirSync(source, { recursive: true });
	writeFileSync(join(source, "README.md"), "# shop\n");
	git(source, "init", "-q", "-b", "main");
	git(source, "add", ".");
	git(source, "commit", "-q", "-m", "init");
	const api = async (
		path: string,
		init: { method?: "GET" | "POST" | "PUT"; data?: unknown } = {},
	) => {
		const r = await page.request.fetch(`/api${path}`, {
			method: init.method ?? (init.data === undefined ? "GET" : "POST"),
			...(init.data === undefined ? {} : { data: init.data }),
		});
		expect(r.ok(), `${path}: ${await r.text()}`).toBe(true);
		return r.json();
	};
	// The states above leave runs live, and they fill the dispatch cap (3), so this run
	// would queue until the poll gives up; stop them first.
	for (const status of ["running", "pending"]) {
		const { data } = await api(`/investigations?status=${status}&limit=100`);
		for (const r of data as { id: string }[])
			await page.request.post(`/api/investigations/${r.id}/cancel`);
	}
	const { settings } = await api("/settings/run-workspace");
	await api("/settings/run-workspace", {
		method: "PUT",
		data: { ...settings, branch: "named" },
	});
	try {
		const project = await api("/repositories/source", { data: { source } });
		const { investigationId: id } = await api("/threads", {
			data: {
				subject: { kind: "project", repositoryId: project.id },
				text: "Tidy the retry helper",
				workIn: "worktree",
			},
		});
		let cwd = "";
		await expect
			.poll(
				async () => {
					const run = await api(`/investigations/${id}`);
					cwd = run.workspace?.cwd ?? "";
					return ["pending", "running", "queued"].includes(run.status) || !cwd;
				},
				{ timeout: 60_000 },
			)
			.toBe(false);
		for (let i = 1; i <= commits; i++) {
			writeFileSync(join(cwd, `step-${i}.txt`), `${i}\n`);
			git(cwd, "add", ".");
			git(cwd, "commit", "-q", "-m", `agent: step ${i}`);
		}
		// The feed caches a worktree's count for 15 s and a commit refetches nothing, so the
		// page would draw the count from before these commits.
		await expect
			.poll(
				async () => {
					const feed = await api(`/threads/feed?repositoryId=${project.id}`);
					const rows = (
						feed.units as {
							threads: { id: string; commits?: number | null }[];
						}[]
					).flatMap((u) => u.threads);
					return rows.find((r) => r.id === id)?.commits ?? null;
				},
				{ timeout: 30_000, intervals: [2000] },
			)
			.toBe(commits);
		return {
			id: id as string,
			repositoryId: project.id as string,
			branch: git(cwd, "branch", "--show-current"),
		};
	} finally {
		await api("/settings/run-workspace", { method: "PUT", data: settings });
	}
}

/** The Wave 2 kit's states (#1101): each `data-kit-state` box at 1440 and 390, both themes. */
test("design kit states", async ({ page }) => {
	const dir = join(OUT, "kit");
	mkdirSync(dir, { recursive: true });
	await hideQueryDevtools(page);
	page.setDefaultTimeout(8_000);
	const faults: Record<string, string[]> = {};
	const stage = (id: string) => page.locator(`[data-kit-state="${id}"]`);
	/** A stage, or the viewport when a popover leaves the stage's box. */
	const shot = async (key: string, id?: string) => {
		await page.waitForTimeout(250);
		const opts = {
			path: join(dir, `${key}.png`),
			animations: "disabled",
		} as const;
		if (id) await stage(id).screenshot(opts);
		else await page.screenshot(opts);
	};
	const opened = async (id: string, testId: string, key: string) => {
		await stage(id).scrollIntoViewIfNeeded();
		// Other stages hold their own menus, so the trigger is the one in this stage.
		await stage(id).getByTestId(testId).click();
		await shot(key, id);
	};
	for (const t of THEMES) {
		await theme(page, t);
		for (const size of [
			{ w: 1440, h: 900 },
			{ w: 390, h: 844 },
		]) {
			await page.setViewportSize({ width: size.w, height: size.h });
			await visit(page, "/_design", "design-gallery");
			const states = page.locator("[data-kit-state]");
			await expect(states.first()).toBeVisible();
			const sfx = `${size.w}-${t}`;
			for (const id of await states.evaluateAll((els) =>
				els.map((e) => (e as HTMLElement).dataset.kitState ?? ""),
			)) {
				await stage(id).scrollIntoViewIfNeeded();
				await shot(`${id}-${sfx}`, id);
			}
			// Open states, by the interaction a user makes.
			await opened("menu-open", "kit-menu-trigger", `menu-open-${sfx}`);
			await page.keyboard.press("Escape");
			await stage("menu-context").scrollIntoViewIfNeeded();
			await page.getByTestId("kit-context-target").click({ button: "right" });
			await shot(`menu-context-open-${sfx}`, "menu-context");
			await page.keyboard.press("Escape");
			await opened(
				"popover-card",
				"kit-popover-trigger",
				`popover-card-open-${sfx}`,
			);
			await page.keyboard.press("Escape");
			for (const p of ["model", "effort", "mode"]) {
				await opened(
					`picker-${p}`,
					`kit-picker-${p}`,
					`picker-${p}-open-${sfx}`,
				);
				if (p === "mode") {
					await page.getByTestId("picker-option-acceptEdits").hover();
					await page
						.getByRole("tooltip", { name: "Edits run; commands ask" })
						.waitFor();
					await shot(`picker-mode-hint-${sfx}`);
				}
				if (p === "model") {
					await page.keyboard.type("son");
					await shot(`picker-model-search-${sfx}`, "picker-model");
				}
				if (size.w === 1440 && p === "mode") {
					const axe = await wcag(page)
						.include("[data-kit-state]")
						.include('[data-float="pop"]')
						.analyze();
					faults[`${sfx}-open`] = axe.violations.map(
						(v) =>
							`${v.id} (${v.nodes.length}): ${v.nodes[0]?.html.replace(/\s+/g, " ").slice(0, 90) ?? ""}`,
					);
				}
				await page.keyboard.press("Escape");
			}
			await stage("picker-row").scrollIntoViewIfNeeded();
			await page.getByTestId("kit-picker-locked").hover();
			await page
				.getByRole("tooltip", { name: "Set when the run started" })
				.waitFor();
			await shot(`picker-locked-hint-${sfx}`, "picker-row");
			// At 390 the docked demo is already a button: the area is under the minimum. The box has
			// no Close since 24043161c: it is always there on a wide thread.
			if (size.w === 1440) {
				await stage("details-docked").scrollIntoViewIfNeeded();
				await stage("details-docked").getByTestId("details-card").hover();
				await shot(`details-docked-hover-${sfx}`, "details-docked");
			}
			await stage("details-narrow").scrollIntoViewIfNeeded();
			await stage("details-narrow").getByTestId("details-button").click();
			await shot(`details-narrow-open-${sfx}`, "details-narrow");
			await shot(`details-narrow-open-view-${sfx}`);
			await page.keyboard.press("Escape");
			await stage("tool-line-open").scrollIntoViewIfNeeded();
			await stage("tool-line-open").locator("pre").hover();
			await shot(`tool-line-open-hover-${sfx}`, "tool-line-open");
			// A clicked tab shows only its word and underline; keyboard focus outlines the label.
			await stage("tabs").scrollIntoViewIfNeeded();
			await stage("tabs")
				.getByRole("tab", { name: /Reviews/ })
				.click();
			await shot(`tabs-clicked-${sfx}`, "tabs");
			await page.keyboard.press("ArrowRight");
			await shot(`tabs-keyboard-${sfx}`, "tabs");
			await stage("rail").scrollIntoViewIfNeeded();
			await page.keyboard.press("Shift");
			await stage("rail").getByTestId("rail").focus();
			await page.keyboard.press("ArrowDown");
			await shot(`rail-focus-${sfx}`, "rail");
			const axe = await wcag(page).include("[data-kit-state]").analyze();
			faults[sfx] = axe.violations.map(
				(v) =>
					`${v.id} (${v.nodes.length}): ${v.nodes[0]?.html.replace(/\s+/g, " ").slice(0, 90) ?? ""}`,
			);
		}
	}
	writeFileSync(join(dir, "kit-axe.json"), JSON.stringify(faults, null, 2));
});
