// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { TICK_OUTCOMES } from "@prismalens/contracts";
import { statusKinds, statusShort, statusWord } from "@/components/kit/Status";
import { tickLine } from "@/components/schedules/tick-copy";
import { PR_STATUS, PR_TONE_WORD } from "@/components/thread/panel/PullRequests";
import type { AttentionEvent } from "@prismalens/contracts";
import { eventWords } from "@/lib/attention/notify-rules";
import { testLine } from "@/lib/turn-review";
import { drift, leadingWord, STATUS_VOCABS, STATUS_WORDS, unlisted } from "./status-words";

describe("the one status-word list", () => {
	it("holds every status kind's word and short word, so a renamed status fails here", () => {
		const drawn = statusKinds.members.flatMap((k) =>
			[statusWord(k), statusShort(k)].filter((w): w is string => w !== null),
		);
		expect(unlisted(drawn)).toEqual([]);
	});

	it("names each word's meaning", () => {
		expect(Object.entries(STATUS_WORDS).filter(([, means]) => means.trim().length < 8)).toEqual([]);
	});

	it("unlisted returns each word not on the list once, in first-seen order", () => {
		expect(unlisted(["Failed", "Broken", "Done", "Broken", "Gone"])).toEqual(["Broken", "Gone"]);
	});

	it("drift passes a word led by its own vocabulary's word, and fails a caption or another vocabulary's word", () => {
		expect(
			drift([
				["pr", "Merged"],
				["check", "Tests passed (38)"],
				["run", "Missed 3 runs: PrismaLens was off"],
				["run", "Skipped and paused: its notes changed"],
				["event", "Needs you"],
				["event", "Done"],
				["pr", "Done"],
				["run", "Two flaky tests in checkout; opened a fix."],
				["run", "Missedx"],
			]),
		).toEqual(["pr: Done", "run: Two flaky tests in checkout; opened a fix.", "run: Missedx"]);
	});

	it("leadingWord takes the longest word of the vocabulary the text leads with", () => {
		expect(
			["Skipped and paused: its notes changed", "Skipped: the previous run was still going", "Usage limit, resets 13:30", "Stopped"].map(
				(t) => leadingWord("run", t),
			),
		).toEqual(["Skipped and paused", "Skipped", "Usage limit", "Stopped"]);
		expect(leadingWord("run", "Ran late")).toBeNull();
	});

	it("gives each PR tone's word the tone's own status kind", () => {
		const tones = Object.keys(PR_TONE_WORD) as (keyof typeof PR_TONE_WORD)[];
		expect(tones.map((t) => [t, STATUS_VOCABS.pr[PR_TONE_WORD[t]]?.kind])).toEqual(tones.map((t) => [t, PR_STATUS[t]]));
	});

	it("leads every schedule run line with a run word of the line's own status kind", () => {
		const run = (status: "completed" | "failed" | "running" | "pending" | "cancelled", over = {}) => ({
			id: "r",
			status,
			summary: null,
			error: null,
			startedAt: null,
			completedAt: null,
			incidentId: null,
			incidentNumber: null,
			...over,
		});
		const runs = [
			null,
			run("completed"),
			run("completed", { summary: "Two flaky tests in checkout; opened a fix." }),
			run("failed", { error: "boom" }),
			run("running"),
			run("pending"),
			run("cancelled"),
			run("running", { limit: { resetsAt: null } }),
		];
		const lines = TICK_OUTCOMES.flatMap((outcome) =>
			runs.map((r) =>
				tickLine(
					{
						id: "t",
						scheduledFor: "2026-10-30T13:00:00.000Z",
						decidedAt: "2026-10-30T14:34:00.000Z",
						outcome,
						reason: "asleep",
						missedCount: 3,
						missedOverflow: false,
						run: r,
					},
					(iso) => iso.slice(11, 16),
				),
			),
		);
		const off = lines.flatMap((l) => {
			const word = leadingWord("run", l.text);
			return word && STATUS_VOCABS.run[word]?.kind === l.status ? [] : [`${l.status}: ${l.text}`];
		});
		expect(off).toEqual([]);
	});

	it("leads every test line with a check word of the turn's status kind", () => {
		const kind = (ok: boolean | null) => (ok === null ? "working" : ok ? "done" : "failed");
		const runs = [
			{ ok: null, passed: null, failed: null, runs: 1 },
			{ ok: true, passed: 38, failed: 0, runs: 1 },
			{ ok: true, passed: null, failed: null, runs: 1 },
			{ ok: false, passed: 36, failed: 2, runs: 1 },
			{ ok: false, passed: null, failed: 2, runs: 1 },
			{ ok: false, passed: null, failed: null, runs: 1 },
		];
		expect(
			runs.flatMap((v) => {
				const word = leadingWord("check", testLine(v));
				return word && STATUS_VOCABS.check[word]?.kind === kind(v.ok) ? [] : [testLine(v)];
			}),
		).toEqual([]);
	});

	it("a started event, scheduled or not, leads with an event word: Started and Scheduled run", () => {
		const started = (detail: string | null) =>
			eventWords({ kind: "started", detail, thread: { answer: null } } as unknown as AttentionEvent).word;
		expect([started(null), started("scheduled")]).toEqual(["Started", "Scheduled run"]);
		expect(drift([["event", started(null)], ["event", started("scheduled")]])).toEqual([]);
	});
});
