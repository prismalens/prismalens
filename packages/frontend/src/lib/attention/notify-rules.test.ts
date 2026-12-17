// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AttentionEvent, NotifyPrefs } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	decide,
	eventWords,
	notificationText,
	type TabFacts,
	threadName,
} from "./notify-rules.js";

const fixedClock = (_at: string) => "06:12";

function makeEvent(over: Partial<AttentionEvent> = {}): AttentionEvent {
	return {
		id: "event-1",
		threadId: "thread-1",
		kind: "needs_you",
		detail: null,
		resetsAt: null,
		at: "2026-11-12T06:00:00Z",
		readAt: null,
		notify: true,
		silenced: false,
		thread: {
			id: "thread-1",
			title: "Investigation 1",
			kind: "incident",
			startedBy: null,
			incident: null,
			cause: null,
			nextCommand: null,
			answer: null,
			status: "working",
			follow: null,
			error: null,
			endReason: null,
		},
		...over,
	};
}

function makePrefs(over: Partial<NotifyPrefs> = {}): NotifyPrefs {
	return {
		mode: "both",
		when: "unfocused",
		events: {
			needsYou: true,
			finished: true,
			failed: true,
		},
		...over,
	};
}

function makeTab(over: Partial<TabFacts> = {}): TabFacts {
	return {
		focused: false,
		viewing: null,
		permission: "granted",
		...over,
	};
}

describe("notify-rules (#1101 category 4)", () => {
	it("names untitled report and chat threads", () => {
		const base = { title: null, incident: null, startedBy: null };
		expect(threadName({ ...base, kind: "report" })).toBe("Report");
		expect(threadName({ ...base, kind: "chat" })).toBe("Chat");
	});

	describe("decide", () => {
		it("notify false -> all false", () => {
			const e = makeEvent({ notify: false });
			expect(decide(e, makePrefs(), makeTab())).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		it("silenced -> all false", () => {
			const e = makeEvent({ silenced: true });
			expect(decide(e, makePrefs(), makeTab())).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		it("viewing that thread while focused -> all false", () => {
			const e = makeEvent({ threadId: "thread-1" });
			const tab = makeTab({ focused: true, viewing: "thread-1" });
			expect(decide(e, makePrefs(), tab)).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		it("prefs.events.finished false + finished event -> all false", () => {
			const e = makeEvent({ kind: "finished" });
			const prefs = makePrefs({
				events: { needsYou: true, finished: false, failed: true },
			});
			expect(decide(e, prefs, makeTab())).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		it("focused, another thread, mode notifications, when unfocused -> all false (background only)", () => {
			const e = makeEvent({ threadId: "thread-2" });
			const prefs = makePrefs({ mode: "notifications", when: "unfocused" });
			const tab = makeTab({ focused: true, viewing: "thread-1" });
			expect(decide(e, prefs, tab)).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		it("unfocused, granted, mode both, needs_you -> {toast:false, os:true, sound:true}", () => {
			const e = makeEvent({ kind: "needs_you" });
			const prefs = makePrefs({ mode: "both", when: "unfocused" });
			const tab = makeTab({
				focused: false,
				viewing: null,
				permission: "granted",
			});
			expect(decide(e, prefs, tab)).toEqual({
				toast: false,
				os: true,
				sound: true,
			});
		});

		it("unfocused, mode both, finished -> sound false", () => {
			const e = makeEvent({ kind: "finished" });
			const prefs = makePrefs({ mode: "both", when: "unfocused" });
			const tab = makeTab({
				focused: false,
				viewing: null,
				permission: "granted",
			});
			expect(decide(e, prefs, tab)).toEqual({
				toast: false,
				os: true,
				sound: false,
			});
		});

		it("unfocused, permission denied, mode notifications -> os false", () => {
			const e = makeEvent({ kind: "finished" });
			const prefs = makePrefs({ mode: "notifications", when: "unfocused" });
			const tab = makeTab({
				focused: false,
				viewing: null,
				permission: "denied",
			});
			expect(decide(e, prefs, tab)).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		it("mode off focused another thread -> all false (Off wins before focused delivery)", () => {
			const e = makeEvent({ threadId: "thread-2" });
			const prefs = makePrefs({ mode: "off" });
			const tab = makeTab({ focused: true, viewing: "thread-1" });
			expect(decide(e, prefs, tab)).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		it("when always focused another thread granted mode notifications -> in-app only, no os", () => {
			const e = makeEvent({ threadId: "thread-2" });
			const prefs = makePrefs({ mode: "notifications", when: "always" });
			const tab = makeTab({
				focused: true,
				viewing: "thread-1",
				permission: "granted",
			});
			expect(decide(e, prefs, tab)).toEqual({
				toast: true,
				os: false,
				sound: false,
			});
		});

		it("kind started -> all false", () => {
			const e = makeEvent({ kind: "started" });
			expect(decide(e, makePrefs(), makeTab())).toEqual({
				toast: false,
				os: false,
				sound: false,
			});
		});

		describe("groups.threads", () => {
			const NONE = { toast: false, os: false, sound: false };
			const another = { threadId: "thread-2" } as const;
			const withGroup = (
				threads: "off" | "background" | "always",
				over: Partial<NotifyPrefs> = {},
			) =>
				makePrefs({
					groups: {
						threads,
						pullRequests: "background",
						projects: "background",
						app: "always",
					},
					...over,
				});

			it("Off, focused, another thread, needs_you -> all false", () => {
				const e = makeEvent({ ...another, kind: "needs_you" });
				const tab = makeTab({ focused: true, viewing: "thread-1" });
				expect(decide(e, withGroup("off"), tab)).toEqual(NONE);
			});

			it("Off, unfocused, granted, mode both, needs_you -> no OS and no sound", () => {
				const e = makeEvent({ kind: "needs_you" });
				expect(
					decide(e, withGroup("off", { mode: "both" }), makeTab()),
				).toEqual(NONE);
			});

			it("Off, unfocused, finished -> all false", () => {
				const e = makeEvent({ kind: "finished" });
				expect(decide(e, withGroup("off"), makeTab())).toEqual(NONE);
			});

			it("Off wins over legacy when always", () => {
				const e = makeEvent(another);
				const tab = makeTab({ focused: true, viewing: "thread-1" });
				expect(decide(e, withGroup("off", { when: "always" }), tab)).toEqual(
					NONE,
				);
			});

			it("Always, focused, another thread, needs_you, unread -> in-app only, no OS, no sound", () => {
				const e = makeEvent({ ...another, kind: "needs_you" });
				const tab = makeTab({ focused: true, viewing: "thread-1" });
				expect(decide(e, withGroup("always", { mode: "both" }), tab)).toEqual({
					toast: true,
					os: false,
					sound: false,
				});
			});

			it("Always, focused, viewing that thread -> all false", () => {
				const e = makeEvent({ kind: "needs_you" });
				const tab = makeTab({ focused: true, viewing: "thread-1" });
				expect(decide(e, withGroup("always"), tab)).toEqual(NONE);
			});

			it("Always, focused, another thread, already read -> all false", () => {
				const e = makeEvent({ ...another, readAt: "2026-11-12T06:01:00Z" });
				const tab = makeTab({ focused: true, viewing: "thread-1" });
				expect(decide(e, withGroup("always"), tab)).toEqual(NONE);
			});

			it("Always, unfocused, granted, mode both, needs_you -> OS and sound, no toast", () => {
				const e = makeEvent({ kind: "needs_you" });
				expect(
					decide(e, withGroup("always", { mode: "both" }), makeTab()),
				).toEqual({
					toast: false,
					os: true,
					sound: true,
				});
			});

			it("Background, focused, another thread -> all false", () => {
				const e = makeEvent(another);
				const tab = makeTab({ focused: true, viewing: "thread-1" });
				expect(
					decide(e, withGroup("background", { mode: "both" }), tab),
				).toEqual(NONE);
			});

			it("Background, unfocused, granted, mode both, needs_you -> OS and sound", () => {
				const e = makeEvent({ kind: "needs_you" });
				expect(
					decide(e, withGroup("background", { mode: "both" }), makeTab()),
				).toEqual({
					toast: false,
					os: true,
					sound: true,
				});
			});

			it("Background, unfocused, finished -> OS, no sound", () => {
				const e = makeEvent({ kind: "finished" });
				expect(
					decide(e, withGroup("background", { mode: "both" }), makeTab()),
				).toEqual({
					toast: false,
					os: true,
					sound: false,
				});
			});

			it("channel opt-out: Background, mode notifications, needs_you -> OS, sound false", () => {
				const e = makeEvent({ kind: "needs_you" });
				expect(
					decide(
						e,
						withGroup("background", { mode: "notifications" }),
						makeTab(),
					),
				).toEqual({ toast: false, os: true, sound: false });
			});

			it("channel opt-out: Always, mode off, focused another thread -> all false", () => {
				const e = makeEvent(another);
				const tab = makeTab({ focused: true, viewing: "thread-1" });
				expect(decide(e, withGroup("always", { mode: "off" }), tab)).toEqual(
					NONE,
				);
			});

			it("event opt-out still wins under Always", () => {
				const e = makeEvent({ ...another, kind: "finished" });
				const tab = makeTab();
				expect(decide(e, withGroup("always", {
					events: { needsYou: true, finished: true, failed: true },
				}), tab)).toEqual({toast:false, os:true, sound:false});
				const prefs = withGroup("always", {
					events: { needsYou: true, finished: false, failed: true },
				});
				expect(decide(e, prefs, tab)).toEqual(NONE);
			});
		});

		describe("legacy mode and when, groups absent", () => {
			const NONE = { toast: false, os: false, sound: false };
			const tab = makeTab({ focused: true, viewing: "thread-1" });

			it("mode off, unfocused, needs_you -> all false", () => {
				const e = makeEvent({ kind: "needs_you" });
				expect(decide(e, makePrefs({ mode: "off" }), makeTab())).toEqual(NONE);
			});

			it("mode off with when always, focused, another thread -> all false", () => {
				const e = makeEvent({ threadId: "thread-2" });
				expect(
					decide(e, makePrefs({ mode: "off", when: "always" }), tab),
				).toEqual(NONE);
			});

			it("when always (mode both), focused, another thread -> in-app only, no OS, no sound", () => {
				const e = makeEvent({ threadId: "thread-2", kind: "needs_you" });
				expect(
					decide(e, makePrefs({ mode: "both", when: "always" }), tab),
				).toEqual({
					toast: true,
					os: false,
					sound: false,
				});
			});

			it("when unfocused (mode both), focused, another thread -> all false", () => {
				const e = makeEvent({ threadId: "thread-2" });
				expect(
					decide(e, makePrefs({ mode: "both", when: "unfocused" }), tab),
				).toEqual(NONE);
			});

			it("when unfocused (mode both), unfocused, needs_you -> OS and sound", () => {
				const e = makeEvent({ kind: "needs_you" });
				expect(
					decide(e, makePrefs({ mode: "both", when: "unfocused" }), makeTab()),
				).toEqual({ toast: false, os: true, sound: true });
			});
		});
	});

	describe("eventWords", () => {
		// a04d92755: Limited names the stop, so the detail is only its one time.
		it("limited with detail usage_limit and resetsAt -> word Limited, detail Resumes 06:12", () => {
			const e = makeEvent({
				kind: "limited",
				detail: "usage_limit",
				resetsAt: "2026-11-12T06:12:00Z",
			});
			expect(eventWords(e, fixedClock)).toEqual({
				word: "Limited",
				detail: "Resumes 06:12",
			});
		});

		it("blocked with detail key_rejected -> word Blocked", () => {
			const e = makeEvent({
				kind: "blocked",
				detail: "key_rejected",
			});
			expect(eventWords(e, fixedClock)).toEqual({
				word: "Blocked",
				detail: "API key rejected",
			});
		});

		it("failed uses thread.cause before thread.answer", () => {
			const e = makeEvent({
				kind: "failed",
				thread: {
					id: "thread-1",
					title: "Fail test",
					kind: "chat",
					startedBy: null,
					incident: null,
					cause: "primary cause",
					nextCommand: null,
					answer: "fallback answer",
					status: "failed",
					follow: null,
					error: null,
					endReason: null,
				},
			});
			expect(eventWords(e, fixedClock)).toEqual({
				word: "Failed",
				detail: "primary cause",
			});
		});

		it.each([
			["stopped", "done", "Stopped"],
			["done", "stopped", "Done"],
		] as const)("finished as %s on a thread now %s -> word %s", (then, now, word) => {
			const e = makeEvent({ kind: "finished", status: then });
			e.thread = { ...e.thread, status: now };
			expect(eventWords(e, fixedClock).word).toBe(word);
		});

		it("finished on a stopped thread -> word Stopped", () => {
			const e = makeEvent({ kind: "finished" });
			e.thread = { ...e.thread, status: "stopped" };
			expect(eventWords(e, fixedClock).word).toBe("Stopped");
		});

		it("started with detail scheduled and no answer -> Scheduled run, It ran on its schedule.", () => {
			const e = makeEvent({
				kind: "started",
				detail: "scheduled",
			});
			expect(eventWords(e, fixedClock)).toEqual({
				word: "Scheduled run",
				detail: "It ran on its schedule.",
			});
		});
	});

	describe("notificationText", () => {
		const SECRET = "SECRET";
		// Every field that could carry a name, path, summary, answer, cause, prompt or error.
		const sensitive = (over: Partial<AttentionEvent> = {}) =>
			makeEvent({
				detail: "SECRET-DETAIL /home/u/repo/.env",
				resetsAt: "2026-11-12T06:12:00Z",
				thread: {
					id: "thread-SECRET",
					title: "SECRET-TITLE acme-prod",
					kind: "incident",
					startedBy: { id: "parent-SECRET", title: "SECRET-PARENT" },
					incident: { id: "inc-SECRET", number: 42, severity: "high" },
					cause: "SECRET-CAUSE C:\\Users\\u\\log.txt",
					nextCommand: "SECRET-CMD rm -rf /",
					answer: "SECRET-ANSWER /home/u/repo/.env",
					status: "working",
					follow: null,
					error: "SECRET-ERROR stack",
					endReason: "SECRET-REASON",
				},
				...over,
			});

		it("needs_you -> PrismaLens, A thread needs your answer.", () => {
			expect(
				notificationText(sensitive({ kind: "needs_you" }), fixedClock),
			).toEqual({
				title: "PrismaLens",
				body: "A thread needs your answer.",
			});
		});

		it("limited -> PrismaLens, A thread reached a limit.", () => {
			expect(
				notificationText(sensitive({ kind: "limited" }), fixedClock),
			).toEqual({
				title: "PrismaLens",
				body: "A thread reached a limit.",
			});
		});

		it("blocked -> PrismaLens, A thread is blocked.", () => {
			expect(
				notificationText(sensitive({ kind: "blocked" }), fixedClock),
			).toEqual({
				title: "PrismaLens",
				body: "A thread is blocked.",
			});
		});

		it("failed -> PrismaLens, A thread failed.", () => {
			expect(
				notificationText(sensitive({ kind: "failed" }), fixedClock),
			).toEqual({
				title: "PrismaLens",
				body: "A thread failed.",
			});
		});

		it("finished incident thread with severity, cause and title -> PrismaLens, A thread finished.", () => {
			expect(
				notificationText(sensitive({ kind: "finished" }), fixedClock),
			).toEqual({
				title: "PrismaLens",
				body: "A thread finished.",
			});
		});

		it("finished chat thread with null title and an answer -> PrismaLens, A thread finished.", () => {
			const e = makeEvent({
				kind: "finished",
				thread: {
					...makeEvent().thread,
					title: null,
					kind: "chat",
					answer: "SECRET-ANSWER Completed successfully",
					status: "done",
				},
			});
			expect(notificationText(e, fixedClock)).toEqual({
				title: "PrismaLens",
				body: "A thread finished.",
			});
		});

		it("finished on a stopped thread -> PrismaLens, A thread stopped.", () => {
			const e = sensitive({ kind: "finished" });
			e.thread = { ...e.thread, status: "stopped" };
			expect(notificationText(e, fixedClock)).toEqual({
				title: "PrismaLens",
				body: "A thread stopped.",
			});
		});

		it("started scheduled run with a starter thread -> PrismaLens, A thread started.", () => {
			const e = sensitive({ kind: "started", detail: "scheduled" });
			expect(notificationText(e, fixedClock)).toEqual({
				title: "PrismaLens",
				body: "A thread started.",
			});
		});

		it("limited with a reset time and a clock -> no reset time in the text", () => {
			const clock = (_at: string) => "SECRET-CLOCK";
			expect(notificationText(sensitive({ kind: "limited" }), clock)).toEqual({
				title: "PrismaLens",
				body: "A thread reached a limit.",
			});
		});

		it("serialised text carries none of the thread's names, paths, answers, causes, commands or errors", () => {
			const text = JSON.stringify(
				notificationText(sensitive({ kind: "finished" }), fixedClock),
			);
			expect(text).toBe('{"title":"PrismaLens","body":"A thread finished."}');
			expect(text).not.toContain(SECRET);
		});
	});
});
