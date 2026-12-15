// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AttentionEvent,
	AttentionKind,
	NotifyPrefs,
} from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { DeliveryDesk } from "./delivery.js";

const WINDOW = 120_000;
const T0 = 1_000_000;

function ev(
	id: string,
	threadId: string,
	kind: AttentionKind,
	detail: string | null = id,
	over: Partial<AttentionEvent> = {},
): AttentionEvent {
	return {
		id,
		threadId,
		kind,
		detail,
		resetsAt: null,
		at: "2026-01-01T00:00:00.000Z",
		readAt: null,
		notify: true,
		silenced: false,
		thread: {
			id: threadId,
			title: threadId,
			kind: "chat",
			startedBy: null,
			incident: null,
			cause: null,
			nextCommand: null,
			answer: null,
			error: null,
			endReason: null,
			status: null,
			follow: null,
		},
		...over,
	};
}

type Client = {
	id: string;
	shell: boolean;
	focused: boolean;
	viewing: string | null;
	reset?: boolean;
	native?: boolean;
};
const tab = (id: string, over: Partial<Client> = {}): Client => ({
	id,
	shell: false,
	focused: false,
	viewing: null,
	...over,
});
const shell = (over: Partial<Client> = {}): Client =>
	tab("shell", { shell: true, ...over });

const prefs = (over: Partial<NotifyPrefs> = {}): NotifyPrefs => ({
	mode: "both",
	events: { needsYou: true, failed: true, finished: true },
	when: "unfocused",
	...over,
});
const groups = (
	threads: "background" | "always" | "off",
	mode: NotifyPrefs["mode"] = "both",
) =>
	prefs({
		mode,
		groups: {
			threads,
			pullRequests: "background",
			projects: "background",
			app: "always",
		},
	});

/** A desk whose clients have each taken their quiet first snapshot of `events`. */
function seeded(
	clients: Client[],
	events: AttentionEvent[] = [],
	p = prefs(),
	scope = "s1",
) {
	const desk = new DeliveryDesk();
	const results = clients.map((c) => desk.update(scope, c, events, p, T0));
	expect(results).toEqual(clients.map(() => null));
	return desk;
}

describe("DeliveryDesk (spec-notify, one delivery decision)", () => {
	it("a client's first snapshot is quiet even with unread events, then a new one delivers", () => {
		const old = ev("e1", "t1", "failed");
		const desk = new DeliveryDesk();
		const c = shell();
		expect(desk.update("s1", c, [old], prefs(), T0)).toBeNull();

		const out = desk.update("s1", c, [old, ev("e2", "t2", "failed")], prefs(), T0 + 1);
		expect(out).toEqual({
			channel: "native",
			interrupt: true,
			sound: false,
			threadId: "t2",
			eventId: "e2",
			count: 1,
			kind: "failed",
		});
	});

	it("a reset snapshot is quiet again", () => {
		const desk = seeded([shell()]);
		const c = shell({ reset: true });
		expect(desk.update("s1", c, [ev("e1", "t1", "failed")], prefs(), T0 + 1)).toBeNull();
		expect(
			desk.update("s1", shell(), [ev("e1", "t1", "failed"), ev("e2", "t2", "failed")], prefs(), T0 + 2)
				?.eventId,
		).toBe("e2");
	});

	it("sound follows the mode: notifications is silent, both sounds on a first background needs_you", () => {
		const quiet = seeded([shell()], [], prefs({ mode: "notifications" }));
		expect(
			quiet.update("s1", shell(), [ev("e1", "t1", "needs_you")], prefs({ mode: "notifications" }), T0 + 1),
		).toMatchObject({ channel: "native", interrupt: true, sound: false, kind: "needs_you" });

		const loud = seeded([shell()], [], prefs({ mode: "both" }));
		expect(
			loud.update("s1", shell(), [ev("e1", "t1", "needs_you")], prefs({ mode: "both" }), T0 + 1),
		).toMatchObject({ channel: "native", interrupt: true, sound: true, kind: "needs_you" });
	});

	it("a focused tab owns delivery: the other tab and the shell stay silent and only Always shows in-app", () => {
		const a = tab("a", { focused: true });
		const b = tab("b");
		const events = [ev("e1", "t1", "needs_you")];

		const bg = seeded([a, b, shell()]);
		expect(bg.update("s1", shell(), events, groups("background"), T0 + 1)).toBeNull();
		expect(bg.update("s1", b, events, groups("background"), T0 + 1)).toBeNull();
		expect(bg.update("s1", a, events, groups("background"), T0 + 1)).toBeNull();

		const always = seeded([a, b, shell()]);
		expect(always.update("s1", shell(), events, groups("always"), T0 + 1)).toBeNull();
		expect(always.update("s1", b, events, groups("always"), T0 + 1)).toBeNull();
		expect(always.update("s1", a, events, groups("always"), T0 + 1)).toEqual({
			channel: "app",
			interrupt: true,
			sound: false,
			threadId: "t1",
			eventId: "e1",
			count: 1,
			kind: "needs_you",
		});
	});

	it("with no focus the shell takes priority over browser tabs", () => {
		const a = tab("a");
		const b = tab("b");
		const desk = seeded([a, b, shell()]);
		const events = [ev("e1", "t1", "failed")];

		expect(desk.update("s1", a, events, prefs(), T0 + 1)).toBeNull();
		expect(desk.update("s1", b, events, prefs(), T0 + 1)).toBeNull();
		expect(desk.update("s1", shell(), events, prefs(), T0 + 1)).toMatchObject({
			channel: "native",
			eventId: "e1",
		});
	});

	it("with no focus and no shell exactly one tab claims", () => {
		const a = tab("a");
		const b = tab("b");
		const desk = seeded([a, b]);
		const events = [ev("e1", "t1", "failed")];

		expect(desk.update("s1", a, events, prefs(), T0 + 1)).toMatchObject({ channel: "native", eventId: "e1" });
		expect(desk.update("s1", b, events, prefs(), T0 + 1)).toBeNull();
	});

	it("focus and preference changes never replay a delivered event", () => {
		const events = [ev("e1", "t1", "failed")];
		const desk = seeded([shell()]);
		expect(desk.update("s1", shell(), events, prefs(), T0 + 1)?.eventId).toBe("e1");

		expect(desk.update("s1", shell({ focused: true }), events, groups("always"), T0 + 2)).toBeNull();
		expect(desk.update("s1", shell(), events, groups("background", "notifications"), T0 + 3)).toBeNull();
	});

	it("an event held back by Off is not replayed when the group is turned back on", () => {
		const events = [ev("e1", "t1", "failed")];
		const desk = seeded([shell()], [], groups("off"));
		expect(desk.update("s1", shell(), events, groups("off"), T0 + 1)).toBeNull();
		expect(desk.update("s1", shell(), events, groups("background"), T0 + 2)).toBeNull();
	});

	it("Off wins even when focused, and mode off or a cleared event toggle deliver nothing", () => {
		const events = [ev("e1", "t1", "failed")];
		const focusedOff = seeded([tab("a", { focused: true })], [], groups("off"));
		expect(focusedOff.update("s1", tab("a", { focused: true }), events, groups("off"), T0 + 1)).toBeNull();

		const modeOff = seeded([shell()], [], prefs({ mode: "off" }));
		expect(modeOff.update("s1", shell(), events, prefs({ mode: "off" }), T0 + 1)).toBeNull();

		const noFailed = prefs({ events: { needsYou: true, failed: false, finished: true } });
		const toggled = seeded([shell()], [], noFailed);
		expect(toggled.update("s1", shell(), events, noFailed, T0 + 1)).toBeNull();
	});

	it("read, muted, silenced, viewed and not-notifiable events stay quiet", () => {
		const cases: Array<[string, AttentionEvent, Client?]> = [
			["read", ev("e1", "t1", "failed", "x", { readAt: "2026-01-01T00:00:01.000Z" })],
			["silenced", ev("e1", "t1", "failed", "x", { silenced: true })],
			["rules say no", ev("e1", "t1", "failed", "x", { notify: false })],
			["muted", ev("e1", "t1", "failed", "x", { thread: { ...ev("e1", "t1", "failed").thread, follow: "mute" } })],
		];
		const results = cases.map(([name, event]) => {
			const desk = seeded([shell()]);
			return [name, desk.update("s1", shell(), [event], prefs(), T0 + 1)] as const;
		});
		expect(results).toEqual([
			["read", null],
			["silenced", null],
			["rules say no", null],
			["muted", null],
		]);

		const viewer = tab("a", { focused: true, viewing: "t1" });
		const desk = seeded([viewer], [], groups("always"));
		expect(desk.update("s1", viewer, [ev("e1", "t1", "needs_you")], groups("always"), T0 + 1)).toBeNull();
	});

	it("a resolved or removed event goes quiet and a later fresh one still delivers", () => {
		const desk = seeded([shell()]);
		expect(desk.update("s1", shell(), [ev("e1", "t1", "failed")], prefs(), T0 + 1)?.eventId).toBe("e1");
		expect(desk.update("s1", shell(), [], prefs(), T0 + 2)).toBeNull();
		expect(
			desk.update("s1", shell(), [ev("e2", "t1", "failed", "again")], prefs(), T0 + WINDOW + 5),
		).toMatchObject({ eventId: "e2", interrupt: true });
	});

	it("scopes are separate: the same client id and cause deliver independently", () => {
		const desk = new DeliveryDesk();
		const c = shell();
		expect(desk.update("acct-a", c, [], prefs(), T0)).toBeNull();
		expect(desk.update("acct-b", c, [], prefs(), T0)).toBeNull();
		const events = [ev("e1", "t1", "failed")];

		expect(desk.update("acct-a", c, events, prefs(), T0 + 1)?.eventId).toBe("e1");
		expect(desk.update("acct-b", c, events, prefs(), T0 + 2)).toMatchObject({
			eventId: "e1",
			interrupt: true,
		});
	});

	it("identical blocked causes across distinct threads announce once", () => {
		const cause = "Sign-in expired";
		const desk = seeded([shell()]);
		const first = desk.update("s1", shell(), [ev("e1", "t1", "blocked", cause)], prefs(), T0 + 1);
		expect(first).toMatchObject({ kind: "blocked", threadId: "t1", count: 1 });

		const more = [ev("e1", "t1", "blocked", cause), ev("e2", "t2", "blocked", cause)];
		expect(desk.update("s1", shell(), more, prefs(), T0 + WINDOW + 10)).toBeNull();
	});

	it("Always counts five blocked threads with one open: one notice naming five, no thread id", () => {
		const cause = "Sign-in expired";
		const viewer = tab("a", { focused: true, viewing: "t1" });
		const desk = seeded([viewer], [], groups("always"));

		const sole = [ev("e1", "t1", "blocked", cause)];
		expect(desk.update("s1", viewer, sole, groups("always"), T0 + 1)).toBeNull();

		const five = ["t1", "t2", "t3", "t4", "t5"].map((t, i) => ev(`e${i + 1}`, t, "blocked", cause));
		const out = desk.update("s1", viewer, five, groups("always"), T0 + 2);
		expect(out).toMatchObject({ channel: "app", kind: "blocked", count: 5, threadId: null });

		const six = [...five, ev("e6", "t6", "blocked", cause)];
		expect(desk.update("s1", viewer, six, groups("always"), T0 + 3)).toBeNull();
	});

	it("a background group interrupts once, then updates silently for a fixed 120000 ms", () => {
		const desk = seeded([shell()]);
		const e1 = ev("e1", "t1", "failed", "one");
		const e2 = ev("e2", "t2", "needs_you", "two");
		const e3 = ev("e3", "t3", "failed", "three");

		expect(desk.update("s1", shell(), [e1], prefs(), T0 + 1_000)).toMatchObject({
			interrupt: true,
			sound: false,
			eventId: "e1",
		});
		expect(desk.update("s1", shell(), [e1, e2], prefs(), T0 + 61_000)).toMatchObject({
			interrupt: false,
			sound: false,
			eventId: "e2",
		});
		// Fixed from the first event at T0+1000, not slid by the update at +61000.
		expect(desk.update("s1", shell(), [e1, e2, e3], prefs(), T0 + 1_000 + WINDOW - 1)).toMatchObject({
			interrupt: false,
			sound: false,
			eventId: "e3",
		});
		const e4 = ev("e4", "t4", "failed", "four");
		expect(desk.update("s1", shell(), [e1, e2, e3, e4], prefs(), T0 + 1_000 + WINDOW + 1)).toMatchObject({
			interrupt: true,
			sound: false,
			eventId: "e4",
		});
	});

	it("old preferences without groups behave as Threads in the background", () => {
		const legacy = prefs();
		expect(legacy.groups).toBeUndefined();
		const focused = tab("a", { focused: true });
		const desk = seeded([focused, shell()]);
		expect(desk.update("s1", focused, [ev("e1", "t1", "failed")], legacy, T0 + 1)).toBeNull();
		expect(desk.update("s1", shell(), [ev("e1", "t1", "failed")], legacy, T0 + 1)).toBeNull();
	});
	describe("target (what native Open lands on)", () => {
		it("is null before any native group is active", () => {
			const desk = seeded([shell()]);
			expect(desk.target("s1")).toBeNull();
		});

		it("names the sole thread and its event after one native delivery", () => {
			const desk = seeded([shell()]);
			expect(desk.update("s1", shell(), [ev("e1", "t1", "failed")], prefs(), T0 + 1)?.channel).toBe("native");
			expect(desk.target("s1")).toEqual({ eventId: "e1", threadId: "t1" });
		});

		it("is scoped: another scope has no group", () => {
			const desk = seeded([shell()]);
			desk.update("s1", shell(), [ev("e1", "t1", "failed")], prefs(), T0 + 1);
			expect(desk.target("s2")).toBeNull();
		});

		it("a burst on two threads targets the newest event with no thread; recovery narrows to the older one, then clears", () => {
			const desk = seeded([shell()]);
			const e1 = ev("e1", "t1", "failed", "one", { at: "2026-01-01T00:00:01.000Z" });
			const e2 = ev("e2", "t2", "failed", "two", { at: "2026-01-01T00:00:02.000Z" });
			desk.update("s1", shell(), [e1], prefs(), T0 + 1_000);
			desk.update("s1", shell(), [e1, e2], prefs(), T0 + 2_000);
			expect(desk.target("s1")).toEqual({ eventId: "e2", threadId: null });

			desk.update("s1", shell(), [e1], prefs(), T0 + 3_000);
			expect(desk.target("s1")).toEqual({ eventId: "e1", threadId: "t1" });

			desk.update("s1", shell(), [], prefs(), T0 + 4_000);
			expect(desk.target("s1")).toBeNull();
		});

		it("a focused claim on a third thread does not redirect native Open to it", () => {
			const a = tab("a");
			const desk = seeded([a, shell()], [], groups("always"));
			const e1 = ev("e1", "t1", "failed", "one", { at: "2026-01-01T00:00:01.000Z" });
			const e2 = ev("e2", "t2", "failed", "two", { at: "2026-01-01T00:00:02.000Z" });
			desk.update("s1", shell(), [e1, e2], groups("always"), T0 + 1_000);
			expect(desk.target("s1")).toEqual({ eventId: "e2", threadId: null });

			const focused = tab("a", { focused: true, viewing: "t9" });
			const e3 = ev("e3", "t3", "needs_you", "three", { at: "2026-01-01T00:00:03.000Z" });
			expect(desk.update("s1", focused, [e1, e2, e3], groups("always"), T0 + 2_000)).toMatchObject({
				channel: "app",
				eventId: "e3",
				threadId: "t3",
			});
			expect(desk.target("s1")).toEqual({ eventId: "e2", threadId: null });
		});
	});

	it("an older entry surfaced by reading on a bounded feed is not replayed", () => {
		const newer = ev("e5", "t5", "failed", "newer", {
			at: "2026-01-02T00:00:00.000Z",
			occurredAt: Date.parse("2026-01-02T00:00:00.000Z"),
		} as Partial<AttentionEvent>);
		const older = ev("e4", "t4", "failed", "older", {
			at: "2026-01-01T00:00:00.000Z",
			occurredAt: Date.parse("2026-01-01T00:00:00.000Z"),
		} as Partial<AttentionEvent>);
		const desk = seeded([shell()]);
		expect(desk.update("s1", shell(), [newer], prefs(), T0 + 1)?.eventId).toBe("e5");

		// Reading e5 drops it; the bounded feed now reaches back to e4, never seen before.
		expect(desk.update("s1", shell(), [older], prefs(), T0 + WINDOW + 10)).toBeNull();
	});

	describe("native permission decides background ownership", () => {
		it("a denied background tab polling first does not claim; the granted tab gets the new notice", () => {
			const denied = tab("denied", { native: false });
			const granted = tab("granted", { native: true });
			const desk = seeded([denied, granted]);
			const events = [ev("e1", "t1", "failed")];

			expect(desk.update("s1", denied, events, prefs(), T0 + 1)).toBeNull();
			expect(desk.update("s1", granted, events, prefs(), T0 + 1)).toEqual({
				channel: "native",
				interrupt: true,
				sound: false,
				threadId: "t1",
				eventId: "e1",
				count: 1,
				kind: "failed",
			});
		});

		it("a denied shell does not claim ahead of a granted tab", () => {
			const granted = tab("granted", { native: true });
			const deniedShell = shell({ native: false });
			const desk = seeded([deniedShell, granted]);
			const events = [ev("e1", "t1", "failed")];

			expect(desk.update("s1", deniedShell, events, prefs(), T0 + 1)).toBeNull();
			expect(desk.update("s1", granted, events, prefs(), T0 + 1)).toMatchObject({
				channel: "native",
				eventId: "e1",
			});
		});

		it("a client that omits native still counts as granted", () => {
			const desk = seeded([tab("a")]);
			expect(desk.update("s1", tab("a"), [ev("e1", "t1", "failed")], prefs(), T0 + 1)).toMatchObject({
				channel: "native",
				eventId: "e1",
			});
		});

		it("a focused denied tab keeps foreground ownership: the granted background tab stays silent and Always shows in-app", () => {
			const denied = tab("denied", { focused: true, native: false });
			const granted = tab("granted", { native: true });
			const events = [ev("e1", "t1", "needs_you")];

			const bg = seeded([denied, granted]);
			expect(bg.update("s1", granted, events, groups("background"), T0 + 1)).toBeNull();
			expect(bg.update("s1", denied, events, groups("background"), T0 + 1)).toBeNull();

			const always = seeded([denied, granted]);
			expect(always.update("s1", granted, events, groups("always"), T0 + 1)).toBeNull();
			expect(always.update("s1", denied, events, groups("always"), T0 + 1)).toEqual({
				channel: "app",
				interrupt: true,
				sound: false,
				threadId: "t1",
				eventId: "e1",
				count: 1,
				kind: "needs_you",
			});
		});

		it("sound-only mode delivers a needs_you sound without native permission", () => {
			const denied = tab("denied", { native: false });
			const p = prefs({ mode: "sound" });
			const desk = seeded([denied], [], p);
			expect(desk.update("s1", denied, [ev("e1", "t1", "needs_you")], p, T0 + 1)).toMatchObject({
				sound: true,
				eventId: "e1",
				threadId: "t1",
				kind: "needs_you",
			});
			expect(desk.target("s1")).toBeNull();
		});

		it("a lease expires when its client stops polling: a denied client that kept renewing never inherits the shell's ownership", () => {
			const denied = tab("denied", { native: false });
			const granted = tab("granted", { native: true });
			const desk = seeded([denied, granted, shell()]);

			const renewed = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((m) => {
				const at = T0 + m * 60_000;
				return [
					desk.update("s1", denied, [], prefs(), at),
					desk.update("s1", granted, [], prefs(), at),
				];
			});
			expect(renewed.flat()).toEqual(new Array(20).fill(null));

			const events = [ev("e1", "t1", "failed")];
			const at = T0 + 10 * 60_000 + 1;
			expect(desk.update("s1", denied, events, prefs(), at)).toBeNull();
			expect(desk.update("s1", granted, events, prefs(), at)).toMatchObject({
				channel: "native",
				eventId: "e1",
			});
		});
	});

	describe("blocked group counts only what can notify", () => {
		it("silenced and notify:false siblings sharing the cause are excluded from the focused count", () => {
			const cause = "Sign-in expired";
			const viewer = tab("a", { focused: true, viewing: "t1" });
			const desk = seeded([viewer], [], groups("always"));
			const open = ev("e1", "t1", "blocked", cause);
			const silenced = ev("e2", "t2", "blocked", cause, { silenced: true });
			const quiet = ev("e3", "t3", "blocked", cause, { notify: false });

			expect(desk.update("s1", viewer, [open, silenced, quiet], groups("always"), T0 + 1)).toBeNull();

			const fresh = ev("e4", "t4", "blocked", cause);
			expect(
				desk.update("s1", viewer, [open, silenced, quiet, fresh], groups("always"), T0 + 2),
			).toMatchObject({ channel: "app", kind: "blocked", count: 2, threadId: null });
		});
	});

	it("keeps silent siblings out of a native group both initially and after a refresh", () => {
		const desk = seeded([shell()]);
		const events = [
			ev("1", "one", "blocked", "expired"),
			ev("2", "two", "blocked", "expired", { silenced: true }),
			ev("3", "three", "blocked", "expired", { notify: false }),
		];
		expect(desk.update("s1", shell(), events, prefs(), T0 + 1)).toMatchObject({ count: 1, threadId: "one" });
		expect(desk.update("s1", shell(), events, prefs(), T0 + 2)).toBeNull();
		expect(desk.target("s1")).toEqual({ eventId: "1", threadId: "one" });
	});

	describe("a bounded feed's same-time entries", () => {
		const at = "2026-01-01T00:00:00.000Z";
		const sameTime = (id: string, n: number) =>
			ev(id, `t${n}`, "failed", id, {
				at,
				occurredAt: Date.parse(at),
			} as Partial<AttentionEvent>);
		const id = (n: number) => `e${String(n).padStart(3, "0")}`;

		it("a lexically smaller id revealed when one of 200 is dropped is not delivered", () => {
			const full = Array.from({ length: 200 }, (_, i) => sameTime(id(i + 1), i + 1));
			expect(full).toHaveLength(200);
			expect(full.map((e) => e.id)).toEqual([...full.map((e) => e.id)].sort());
			const desk = new DeliveryDesk();
			expect(desk.update("s1", shell(), full, prefs(), T0, [id(0)])).toBeNull();

			const revealed = sameTime(id(0), 0);
			const afterRead = [revealed, ...full.slice(0, -1)];
			expect(afterRead).toHaveLength(200);
			expect(desk.update("s1", shell(), afterRead, prefs(), T0 + WINDOW + 10)).toBeNull();
		});

		it("on a small feed a new same-time arrival with a smaller id still delivers", () => {
			const seen = [sameTime(id(5), 5), sameTime(id(6), 6)];
			const desk = seeded([shell()], seen);

			const arrival = sameTime(id(1), 1);
			expect(
				desk.update("s1", shell(), [arrival, ...seen], prefs(), T0 + WINDOW + 10),
			).toMatchObject({ channel: "native", eventId: id(1), threadId: "t1", kind: "failed" });
		});

		it("on a small feed a new same-time arrival with a larger id still delivers", () => {
			const seen = [sameTime(id(5), 5), sameTime(id(6), 6)];
			const desk = seeded([shell()], seen);

			const arrival = sameTime(id(9), 9);
			expect(
				desk.update("s1", shell(), [...seen, arrival], prefs(), T0 + WINDOW + 10),
			).toMatchObject({ channel: "native", eventId: id(9), threadId: "t9", kind: "failed" });
		});
	});
});
