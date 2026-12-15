// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";
import type { AttentionEvent, AttentionThread } from "@prismalens/contracts";
import { defineChecks, type Sim, verdict } from "../bar";

function makeThread(partial: Partial<AttentionThread> = {}): AttentionThread {
	return {
		id: "th-1",
		title: "Test",
		kind: "chat",
		startedBy: null,
		incident: null,
		cause: null,
		nextCommand: null,
		answer: null,
		status: null,
		error: null,
		endReason: null,
		follow: null,
		...partial,
	};
}

function makeEvent(
	partial: Partial<AttentionEvent> &
		Pick<AttentionEvent, "id" | "threadId" | "kind" | "notify">,
): AttentionEvent {
	return {
		detail: null,
		resetsAt: null,
		at: new Date().toISOString(),
		readAt: null,
		silenced: false,
		thread: makeThread(),
		...partial,
	};
}

const threadId = (sim: Sim, condition: string) =>
	sim.thread(condition).split("/").pop() ?? "";

/** A needs-you event the server never sent, for a real sim thread: the app must react to it. */
function needsEvent(n: number, id: string): AttentionEvent {
	return makeEvent({
		at: new Date(Date.UTC(2030, 0, 1, 0, n)).toISOString(),
		id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
		threadId: id,
		kind: "needs_you",
		notify: true,
		detail: "Run the migration?",
		thread: makeThread({ id, title: `Injected ${n}`, status: "approval" }),
	});
}

/** What POST /api/attention/delivery returns: the server's decision, which the app only presents. */
interface Notice {
	kind: "needs_you";
	channel: "app" | "native";
	eventId: string;
	threadId: string | null;
	count: number;
	interrupt: boolean;
	sound: boolean;
}
interface Decision {
	active: string[];
	notice: Notice | null;
	body: string;
}
interface DeliveryRequest {
	id: string;
	shell: string;
	focused: boolean;
	viewing: unknown;
	reset: boolean;
	leave?: boolean;
}
interface Note {
	tag: string | null;
	body: string | null;
	silent: boolean | null;
}

const IDLE: Decision = { active: [], notice: null, body: "" };

interface Armed {
	/** Events the next unread-events reads add on top of the server's. */
	inject: AttentionEvent[];
	/** How many unread-events reads the app has made. */
	reads: () => number;
	/** Pokes the app to read again now instead of at its interval. */
	poke: () => Promise<void>;
	/** What the next delivery call, after the next injected feed read, answers; later calls get it without a notice. */
	respond: (d: Decision) => void;
	/** Every delivery call the app made. */
	requests: () => DeliveryRequest[];
	/** Makes the window a background client (visible but unfocused) or a foreground one. */
	background: (on: boolean) => Promise<void>;
	notes: () => Promise<Note[]>;
	fired: () => Promise<number>;
	badge: () => Promise<number[]>;
	/** Audio plays and Web Audio sources the app started. */
	sounds: () => Promise<number>;
	fireNote: (i: number) => Promise<void>;
}

/** Routes the prefs, the unread feed and the delivery decision; stubs Notification, sound, window.focus, focus state and the app badge. */
async function arm(page: Page): Promise<Armed> {
	await page.unrouteAll({ behavior: "ignoreErrors" });
	await page.addInitScript(() => {
		type N = Note & { click: () => void };
		const w = window as unknown as {
			__notes: N[];
			__focus: number;
			__badge: number[];
			__sounds: number;
			__bg: (on: boolean) => void;
		};
		w.__notes = [];
		w.__focus = 0;
		w.__badge = [];
		w.__sounds = 0;
		class FakeNotification {
			static permission = "granted";
			static requestPermission = async () => "granted";
			onclick: (() => void) | null = null;
			constructor(
				_title: string,
				opts?: { tag?: string; body?: string; silent?: boolean },
			) {
				w.__notes.push({
					tag: opts?.tag ?? null,
					body: opts?.body ?? null,
					silent: opts?.silent ?? null,
					click: () => this.onclick?.(),
				});
			}
			close() {}
		}
		Object.defineProperty(window, "Notification", { value: FakeNotification });
		window.focus = () => {
			w.__focus++;
		};
		Object.defineProperty(navigator, "setAppBadge", {
			value: async (n?: number) => {
				w.__badge.push(n ?? 0);
			},
		});
		HTMLMediaElement.prototype.play = async () => {
			w.__sounds++;
		};
		for (const name of ["AudioContext", "webkitAudioContext"]) {
			const Ctx = (window as unknown as Record<string, unknown>)[name] as
				| { prototype: Record<string, unknown> }
				| undefined;
			if (!Ctx) continue;
			for (const make of ["createOscillator", "createBufferSource"]) {
				const orig = Ctx.prototype[make] as (...a: unknown[]) => {
					start: (...a: unknown[]) => void;
				};
				Ctx.prototype[make] = function (this: unknown, ...a: unknown[]) {
					const node = orig.apply(this, a);
					const start = node.start.bind(node);
					node.start = (...b: unknown[]) => {
						w.__sounds++;
						return start(...b);
					};
					return node;
				};
			}
		}
		// A visible window that lost focus, as an Electron window behind another one is.
		let blurred = false;
		document.hasFocus = () => !blurred;
		w.__bg = (on) => {
			blurred = on;
			window.dispatchEvent(new Event(on ? "blur" : "focus"));
		};
	});
	const state = {
		inject: [] as AttentionEvent[],
		reads: 0,
		served: 0,
		queue: [] as { after: number; decision: Decision }[],
		idle: IDLE,
		requests: [] as DeliveryRequest[],
	};
	// With the change stream down the app polls the feed every 10 s, which is how it sees our events.
	await page.route("**/api/live/changes*", (route) => route.abort());
	await page.route("**/api/attention/prefs*", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		await route.fulfill({
			json: {
				mode: "both",
				events: { needsYou: true, finished: true, failed: true },
				when: "always",
			},
		});
	});
	await page.route("**/api/attention/delivery*", async (route) => {
		if (route.request().method() !== "POST") return route.continue();
		state.requests.push(route.request().postDataJSON() as DeliveryRequest);
		const next = state.queue[0];
		let json = state.idle;
		if (next && state.served > next.after) {
			state.queue.shift();
			json = next.decision;
			state.idle = { ...next.decision, notice: null };
		}
		await route.fulfill({ json });
	});
	await page.route("**/api/attention/events*", async (route) => {
		const url = new URL(route.request().url());
		if (url.searchParams.get("filter") !== "unread") return route.continue();
		state.reads++;
		const res = await route.fetch();
		const body = (await res.json()) as {
			events: AttentionEvent[];
			unread: number;
		};
		if (state.inject.length) state.served++;
		await route.fulfill({
			response: res,
			json: {
				events: [...state.inject, ...body.events],
				unread: body.unread + state.inject.length,
			},
		});
	});
	type W = {
		__notes: (Note & { click: () => void })[];
		__focus: number;
		__badge: number[];
		__sounds: number;
		__bg: (on: boolean) => void;
	};
	return {
		get inject() {
			return state.inject;
		},
		set inject(v) {
			state.inject = v;
		},
		reads: () => state.reads,
		poke: () =>
			page.evaluate(() => {
				// An unfocused window is left to its own poll.
				if (!document.hasFocus()) return;
				window.dispatchEvent(new Event("focus"));
				document.dispatchEvent(new Event("visibilitychange"));
			}),
		respond: (decision) => {
			state.queue.push({ after: state.served, decision });
		},
		requests: () => state.requests,
		background: (on) =>
			page.evaluate((v) => (window as unknown as W).__bg(v), on),
		notes: () =>
			page.evaluate(() =>
				(window as unknown as W).__notes.map((n) => ({
					tag: n.tag,
					body: n.body,
					silent: n.silent,
				})),
			),
		fired: () => page.evaluate(() => (window as unknown as W).__focus),
		badge: () => page.evaluate(() => (window as unknown as W).__badge),
		sounds: () => page.evaluate(() => (window as unknown as W).__sounds),
		fireNote: (i) =>
			page.evaluate((n) => (window as unknown as W).__notes[n]?.click(), i),
	};
}

/** Lets the app read the unread feed once with the injected events in it. */
async function deliver(
	page: Page,
	a: Armed,
	events: AttentionEvent[],
	timeout = 45_000,
) {
	const before = a.reads();
	a.inject = events;
	await expect
		.poll(
			async () => {
				await a.poke();
				return a.reads() > before;
			},
			{ timeout, intervals: [500, 1000, 2000] },
		)
		.toBe(true);
	await page.waitForTimeout(500);
}

/**
 * #1101 category 4, Notifications.
 */
export default defineChecks([
	{
		item: "4.1",
		async run({ page, open }) {
			await open("/settings?tab=general&q=threads", "settings-results");
			await page
				.getByTestId("settings-results")
				.getByRole("link", { name: "Threads", exact: true })
				.click();
			await expect(page.getByTestId("notify-group-threads")).toHaveAttribute(
				"data-landed",
				"",
			);
			const fails: string[] = [];

			// 1. Group select: only Threads (unfed groups stay hidden)
			const threadsTrigger = page.getByTestId("notify-threads-select");
			if (!(await threadsTrigger.isVisible())) {
				fails.push("missing group select: notify-threads-select");
			}
			const unfedGroupIds = [
				"notify-group-pullRequests",
				"notify-group-projects",
				"notify-group-app",
			];
			for (const id of unfedGroupIds) {
				if ((await page.getByTestId(id).count()) > 0) {
					fails.push(`unexpected unfed group control: ${id}`);
				}
			}

			await expect(threadsTrigger).toBeVisible();
			await threadsTrigger.click();
			const groupMenu = page.locator('[role="listbox"]').first();
			await expect(groupMenu).toBeVisible();
			const groupTexts = await groupMenu
				.locator('[role="option"]')
				.allInnerTexts();
			await page.keyboard.press("Escape");

			const expectedPolicies = ["Off", "In the background", "Always"];
			for (const p of expectedPolicies) {
				if (!groupTexts.some((t) => t.trim() === p)) {
					fails.push(`group policy missing: ${p}`);
				}
			}
			if (groupTexts.length !== expectedPolicies.length) {
				fails.push(
					`${groupTexts.length} group policies, expected ${expectedPolicies.length}`,
				);
			}

			// 2. Sound switch
			const sound = page.getByTestId("notify-sound");
			if (!(await sound.isVisible())) fails.push("no sound switch");

			// 3. Events: needs you, finished, failed
			const needsYou = page.getByTestId("notify-needs-you");
			const finished = page.getByTestId("notify-finished");
			const failed = page.getByTestId("notify-failed");

			if (!(await needsYou.isVisible()))
				fails.push("no needs-you event switch");
			if (!(await finished.isVisible())) fails.push("no finished event switch");
			if (!(await failed.isVisible())) fails.push("no failed event switch");

			// 4. Permission state with fix hint
			const permRow = page.getByTestId("notify-permission");
			await expect(permRow).toBeVisible();
			const permText = await permRow.innerText();
			if (!permText.trim()) fails.push("no browser permission state shown");

			return verdict(
				fails,
				`Threads group select with 3 options (${groupTexts.join(", ")}); sound switch; 3 event toggles; permission row: "${permText.replace(/\s+/g, " ").trim()}"`,
			);
		},
	},
	{
		item: "4.2",
		async run({ page, open }) {
			await open("/events", "events-page");
			const res = await page.request.get(
				"/api/attention/events?filter=all&limit=200",
			);
			const { events } = (await res.json()) as { events: AttentionEvent[] };
			const started = events.filter(
				(e) => e.thread.startedBy && e.thread.follow === null,
			);
			const quiet = started.filter(
				(e) => e.kind === "finished" || e.kind === "failed",
			);
			const asking = started.filter((e) => e.kind === "needs_you");
			const fails: string[] = [];
			if (quiet.length === 0)
				fails.push("no agent-started finished or failed event");
			if (asking.length === 0) fails.push("no agent-started needs-you event");
			const loud = quiet.filter((e) => e.notify);
			if (loud.length > 0) {
				fails.push(
					`${loud.length} agent-started finished/failed events notify`,
				);
			}
			const mute = asking.filter((e) => !e.notify);
			if (mute.length > 0) {
				fails.push(
					`${mute.length} agent-started needs-you events do not notify`,
				);
			}

			return verdict(
				fails,
				`server events of agent-started threads: ${asking.length} needs-you all notify, ${quiet.length} finished/failed none notify`,
			);
		},
	},
	{
		item: "4.3",
		async run({ page, open, sim }) {
			const armed = await arm(page);
			await open("/new", "new-thread-page");
			await page.bringToFront();
			const fails: string[] = [];
			if (!(await page.evaluate(() => document.hasFocus()))) {
				fails.push("the tab has no focus, so no toast can show");
			}
			const needs = Number.parseInt(
				(await page.getByTestId("thread-section-needs-count").textContent()) ??
					"",
				10,
			);
			await expect(page)
				.toHaveTitle(new RegExp(`^\\(${needs}\\) `), { timeout: 10_000 })
				.catch(() => undefined);
			const title = await page.title();
			if (!title.startsWith(`(${needs}) `)) {
				fails.push(`tab title "${title}" lacks the needs-you count (${needs})`);
			}
			await expect.poll(() => armed.reads()).toBeGreaterThan(0);

			const ids = ["host.restart", "agent.runaway", "budget.cap"].map((c) =>
				threadId(sim, c),
			);
			// Start on a thread page: Home ("/", which the app serves as /new) must be a move.
			await open(`/threads/${ids[1]}`, "thread-page");
			const events = ids.map((id, i) => needsEvent(i + 1, id));
			const newest = events[2];
			const body = "3 threads need you";
			armed.respond({
				active: events.map((e) => e.id),
				notice: {
					kind: "needs_you",
					channel: "app",
					eventId: newest.id,
					threadId: null,
					count: 3,
					interrupt: true,
					sound: false,
				},
				body,
			});
			// A passive delivery must leave keyboard focus where the user typed.
			await page.getByTestId("composer-input").focus();
			// The newest sits in the middle of the feed, so only the notice's eventId can pick it.
			await deliver(page, armed, [events[0], newest, events[1]]);
			const toasts = page.getByTestId("attention-toast");
			await expect(toasts.first()).toBeVisible({ timeout: 10_000 });
			const shown = await toasts.count();
			if (shown !== 1) fails.push(`3 events showed ${shown} toasts, not 1`);
			const toastText = (await toasts.first().textContent()) ?? "";
			if (!toastText.includes(body)) {
				fails.push(`the toast reads "${toastText}", not the decision's body`);
			}
			const native = (await armed.notes()).length;
			if (native !== 0) {
				fails.push(`${native} OS notifications fired for a focused tab`);
			}
			const focusedCalls = armed.requests().filter((r) => r.focused).length;
			if (focusedCalls === 0 || focusedCalls !== armed.requests().length) {
				fails.push(
					`${focusedCalls} of ${armed.requests().length} delivery calls reported focused`,
				);
			}

			const kept = await page.evaluate(
				() =>
					document.activeElement?.getAttribute("data-testid") ===
					"composer-input",
			);
			if (!kept) {
				const now = await page.evaluate(() => {
					const el = document.activeElement;
					return `${el?.tagName} ${el?.getAttribute("data-testid") ?? el?.getAttribute("role") ?? ""}`;
				});
				fails.push(`a toast moved keyboard focus off the text field to ${now}`);
			}

			// A group notice (threadId null) opens Home, and focus lands in the main content.
			const inMain = () =>
				page.evaluate(() => {
					const el = document.activeElement;
					return (
						!!el && el.tagName !== "BODY" && !!el.closest('main, [role="main"]')
					);
				});
			await toasts.first().getByRole("button", { name: /^open/i }).click();
			await expect
				.poll(() => new URL(page.url()).pathname, { message: "group Open" })
				.toMatch(/^\/(new)?$/);
			await expect
				.poll(inMain, { message: "focus after Open of a group notice" })
				.toBe(true)
				.catch(() =>
					fails.push("after Open of the group notice focus is not in main"),
				);

			// A single-event notice (threadId set) opens that event's thread, focus in main.
			const one = needsEvent(4, ids[0]);
			armed.respond({
				active: [...events.map((e) => e.id), one.id],
				notice: {
					kind: "needs_you",
					channel: "app",
					eventId: one.id,
					threadId: ids[0],
					count: 1,
					interrupt: true,
					sound: false,
				},
				body: "Run the migration?",
			});
			await deliver(page, armed, [...events, one]);
			await expect(toasts.first()).toBeVisible({ timeout: 10_000 });
			await toasts.first().getByRole("button", { name: /^open/i }).click();
			await expect
				.poll(() => new URL(page.url()).pathname)
				.toBe(`/threads/${ids[0]}`)
				.catch(() =>
					fails.push(
						`a single-event Open went to ${new URL(page.url()).pathname}, not /threads/${ids[0]}`,
					),
				);
			await expect
				.poll(inMain, { message: "focus after Open of a thread notice" })
				.toBe(true)
				.catch(() =>
					fails.push("after Open of the thread notice focus is not in main"),
				);
			const opened = new URL(page.url()).pathname;

			await open("/events", "events-page");
			const list = page.getByTestId("event-list");
			await expect(list.getByRole("tab", { name: /Unread/i })).toBeVisible();
			await expect(list.getByRole("tab", { name: /All/i })).toBeVisible();
			await page.unrouteAll({ behavior: "ignoreErrors" });

			return verdict(
				fails,
				`tab title "${title}"; 3 events showed ${shown} toast (in-app, no OS notification, ${armed.requests().length} delivery calls all focused, typing focus kept); Open on the group notice went to Home and on a single-event notice to ${opened.slice(0, 18)}, focus in main both times; event list has Unread and All`,
			);
		},
	},
	{
		item: "4.4",
		async run({ page, open, sim }) {
			const armed = await arm(page);
			await open("/new", "new-thread-page");
			await page.bringToFront();
			const fails: string[] = [];
			const needs = Number.parseInt(
				(await page.getByTestId("thread-section-needs-count").textContent()) ??
					"",
				10,
			);
			await expect.poll(() => armed.reads()).toBeGreaterThan(0);
			await expect.poll(async () => (await armed.badge()).at(-1)).toBe(needs);

			const a = threadId(sim, "host.restart");
			const b = threadId(sim, "agent.runaway");
			const events = [
				needsEvent(1, a),
				needsEvent(2, b),
				needsEvent(3, a),
				needsEvent(4, b),
			];
			const notice = (e: AttentionEvent, count: number, interrupt: boolean) =>
				({
					kind: "needs_you",
					channel: "native",
					eventId: e.id,
					threadId: null,
					count,
					interrupt,
					sound: false,
				}) as const;

			// Focused: the app reports it and shows no popup while the decision has no notice.
			armed.respond({
				active: events.slice(0, 2).map((e) => e.id),
				notice: null,
				body: "",
			});
			await deliver(page, armed, events.slice(0, 2));
			const popped = (await armed.notes()).length;
			if (popped !== 0) fails.push(`${popped} popups for a focused client`);
			if (!armed.requests().at(-1)?.focused) {
				fails.push("a focused client did not report focused");
			}

			// From a thread page, so a click that opens Home ("/", served as /new) is a move.
			await open(`/threads/${b}`, "thread-page");
			await expect.poll(() => armed.reads()).toBeGreaterThan(0);
			// Background: one native notification for the group, under one tag.
			await armed.background(true);
			const body = "3 threads need you";
			armed.respond({
				active: events.slice(0, 3).map((e) => e.id),
				notice: notice(events[2], 3, true),
				body,
			});
			await deliver(page, armed, events.slice(0, 3));
			await expect.poll(async () => (await armed.notes()).length).toBe(1);
			const first = (await armed.notes())[0];
			if (first.tag !== "thread-updates") {
				fails.push(`the group notification is tagged ${first.tag}`);
			}
			if (first.body !== body) {
				fails.push(`the notification body is "${first.body}", not "${body}"`);
			}
			if (armed.requests().at(-1)?.focused !== false) {
				fails.push("a background client reported focused");
			}

			// A later non-interrupting update replaces it under the same tag, silently.
			const body4 = "4 threads need you";
			armed.respond({
				active: events.map((e) => e.id),
				notice: notice(events[3], 4, false),
				body: body4,
			});
			await deliver(page, armed, events);
			await expect.poll(async () => (await armed.notes()).length).toBe(2);
			const second = (await armed.notes())[1];
			if (second.tag !== "thread-updates") {
				fails.push(`the update is tagged ${second.tag}, not thread-updates`);
			}
			if (second.body !== body4) {
				fails.push(`the update body is "${second.body}", not "${body4}"`);
			}
			if (second.silent !== true) {
				fails.push(`the update is silent=${second.silent}, not true`);
			}

			// The first notification still routes to Home after the update.
			await armed.fireNote(0);
			await expect
				.poll(() => new URL(page.url()).pathname, {
					message: "notification click",
				})
				.toMatch(/^\/(new)?$/);
			if ((await armed.fired()) < 1) {
				fails.push("a notification click did not focus the window");
			}

			// Viewing a thread is reported, for the server to keep it quiet.
			await open(`/threads/${a}`, "thread-page");
			await expect.poll(() => armed.reads()).toBeGreaterThan(0);
			await deliver(page, armed, [...events, needsEvent(5, b)]);
			const viewing = JSON.stringify(armed.requests().at(-1)?.viewing ?? null);
			if (!viewing.includes(a)) {
				fails.push(`on thread ${a} the app reported viewing ${viewing}`);
			}
			await page.unrouteAll({ behavior: "ignoreErrors" });

			return verdict(
				fails,
				`a focused client popped nothing and reported focused; a background one got 1 native notification tagged thread-updates, then a silent update under the same tag; the first click focused the window and opened Home; viewing ${a.slice(0, 8)} was reported; badge ${needs}`,
			);
		},
	},
	{
		item: "4.5",
		async run({ page, open, sim }) {
			const armed = await arm(page);
			await open("/new", "new-thread-page");
			await page.bringToFront();
			await expect.poll(() => armed.reads()).toBeGreaterThan(0);
			const fails: string[] = [];
			const a = threadId(sim, "host.restart");
			const events = [1, 2, 3].map((n) => needsEvent(n, a));
			const decision = (
				e: AttentionEvent,
				channel: Notice["channel"],
				sound: boolean,
			): Decision => ({
				active: events.map((x) => x.id),
				notice: {
					kind: "needs_you",
					channel,
					eventId: e.id,
					threadId: a,
					count: 1,
					interrupt: true,
					sound,
				},
				body: "Run the migration?",
			});

			// Focused: an in-app toast, no sound.
			armed.respond(decision(events[0], "app", false));
			await deliver(page, armed, events.slice(0, 1));
			await expect(page.getByTestId("attention-toast").first()).toBeVisible();
			const focusedSounds = await armed.sounds();
			if (focusedSounds !== 0) {
				fails.push(`${focusedSounds} sounds played for a focused client`);
			}
			if (!armed.requests().at(-1)?.focused) {
				fails.push("the focused client did not report focused");
			}

			// Background, notifications-only mode: the decision carries no sound.
			await armed.background(true);
			armed.respond(decision(events[1], "native", false));
			await deliver(page, armed, events.slice(0, 2));
			await expect.poll(async () => (await armed.notes()).length).toBe(1);
			const quiet = await armed.sounds();
			if (quiet !== 0) fails.push(`${quiet} sounds played for sound=false`);

			// Background, mode both: the decision carries the sound, played once.
			armed.respond(decision(events[2], "native", true));
			await deliver(page, armed, events);
			await expect.poll(async () => (await armed.notes()).length).toBe(2);
			const loud = await armed.sounds();
			// One chime is two oscillator starts.
			if (loud !== 2)
				fails.push(
					`${loud} oscillator starts for sound=true, not 2 (one chime)`,
				);
			await page.unrouteAll({ behavior: "ignoreErrors" });

			return verdict(
				fails,
				`the app played ${focusedSounds} sounds while focused, ${quiet} for a background notice with sound=false and ${loud} oscillator starts (one chime) for sound=true`,
			);
		},
	},
	{
		item: "4.6",
		async run({ page, open }) {
			await open("/settings?tab=devices", "settings-frame");
			const fails: string[] = [];

			const rows = page.getByTestId("device-row");
			await expect(rows.first()).toBeVisible();
			const count = await rows.count();

			const revokeButtons = page.getByTestId("device-revoke");
			const revokeCount = await revokeButtons.count();

			// Test button on each device row
			const testButtons = rows.locator('button:has-text("Test")');
			const testCount = await testButtons.count();

			if (testCount < count) {
				fails.push(`${testCount} of ${count} device rows have a Test button`);
			}
			if (revokeCount < count) {
				fails.push(`${revokeCount} of ${count} device rows have Revoke`);
			}

			// Phone push backend opt-in under Devices
			const pushSection = page.locator(
				"text=/phone push|web push|push notifications/i",
			);
			const hasPush = (await pushSection.count()) > 0;
			if (!hasPush) {
				fails.push("Devices tab lacks phone push opt-in");
			}

			return verdict(
				fails,
				`${count} paired devices with ${revokeCount} Revoke buttons; ${testCount} Test buttons; phone push opt-in: ${hasPush}`,
			);
		},
	},
	{
		item: "4.7",
		async run({ page, open }) {
			// A turn of its own that stays running (the fake agent's live-stuck session).
			const made = await page.request.post("/api/incidents", {
				data: { title: "Bar check 4.7 running", tags: ["chat"] },
			});
			const { id } = (await made.json()) as { id: string };
			const started = await page.request.post(`/api/incidents/${id}/chat`, {
				data: { text: "Keep going fake-session:live-stuck" },
			});
			if (!started.ok())
				throw new Error(`start chat failed: ${await started.text()}`);
			const { investigationId } = (await started.json()) as {
				investigationId: string;
			};
			await open(`/threads/${investigationId}`, "thread-page");
			const followBtn = page.getByTestId("thread-follow");
			await expect(followBtn).toBeVisible();
			await followBtn.click();
			const watch = page.getByTestId("follow-watch");
			const mute = page.getByTestId("follow-mute");
			await expect(mute).toBeVisible();
			const watchText = (await watch.innerText()).trim();
			const muteText = (await mute.innerText()).trim();
			const disabled = (await watch.getAttribute("data-disabled")) !== null;
			await page.keyboard.press("Escape");
			const fails = [
				(watchText !== "Notify me when this finishes" || disabled) &&
					`on a running thread the watch item reads "${watchText}"${disabled ? " and is disabled" : ""}`,
				!/^Mute/.test(muteText) && `mute item reads "${muteText}"`,
			].filter((x): x is string => !!x);
			return verdict(
				fails,
				`a running thread's follow menu offers "${watchText}" (enabled) and "${muteText}"`,
			);
		},
	},
	{
		item: "4.8",
		async run({ page, open }) {
			await open("/settings?tab=notifications", "settings-frame");
			const fails: string[] = [];
			const list = page.getByTestId("notify-limits-list");
			await expect(list).toBeVisible();
			const items = await list.locator("li").allInnerTexts();

			const hasHttps = items.some((t) => t.includes("HTTPS"));
			const hasHomeScreen = items.some(
				(t) =>
					t.includes("Home Screen") ||
					t.includes("iOS") ||
					t.includes("iPhone"),
			);
			const hasLeaves = items.some(
				(t) => t.includes("no outside service") || t.includes("this instance"),
			);

			if (!hasHttps) fails.push("limits do not state HTTPS requirement");
			if (!hasHomeScreen)
				fails.push("limits do not state Home Screen on iOS requirement");
			if (!hasLeaves) fails.push("limits do not state what leaves the machine");

			return verdict(
				fails,
				`${items.length} stated limits: HTTPS, Home Screen on iPhone, and no outside service carries them`,
			);
		},
	},
]);
