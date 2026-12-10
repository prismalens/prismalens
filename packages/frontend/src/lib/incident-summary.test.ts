// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { incidentSummary } from "./incident-summary";

const now = Date.parse("2026-09-30T12:00:00Z");
const alert = (status: string, at = "2026-09-29T12:00:00Z") => ({
	status,
	triggeredAt: at,
});

describe("incidentSummary", () => {
	it("says a webhook event arrived, never that it fires", () => {
		const s = incidentSummary({
			now,
			alerts: [{ ...alert("triggered"), source: "github" }],
			services: [],
			runs: [],
			noRepo: false,
			attention: null,
		});
		expect(s.lines[0]).toBe("A webhook event arrived 1 day ago.");
	});

	it("says what fires, that the agent keeps failing, and that it read no code", () => {
		const s = incidentSummary({
			now,
			alerts: [alert("triggered"), alert("triggered"), alert("resolved")],
			services: ["Edge Gateway"],
			runs: [
				{ status: "failed", error: "provider error 529: overloaded_error" },
				{ status: "failed", error: "529" },
				{ status: "completed", rootCause: "x" },
			],
			noRepo: true,
			attention: "failed_run",
		});
		expect(s.lines).toEqual([
			"2 of 3 alerts firing on Edge Gateway, the first 1 day ago.",
			"2 investigations in a row failed: the model provider was busy.",
			"No repository is linked, so the agent read no code.",
		]);
		expect(s.next?.kind).toBe("link-repo");
	});

	it("names a run a restart cut off interrupted, not failed (#1010)", () => {
		const s = incidentSummary({
			now,
			alerts: [alert("triggered")],
			services: ["booklogr-api"],
			runs: [{ status: "failed", endReason: "interrupted", error: "Not resumed: Resume after a restart is off in Settings." }],
			noRepo: false,
			attention: "failed_run",
		});
		expect(s.lines[1]).toBe(
			"The last investigation was interrupted when PrismaLens restarted, and not resumed: Resume after a restart is off in Settings.",
		);
	});

	it("names an agent exit, not a restart, when the cut says so (#1334 L3)", () => {
		const s = incidentSummary({
			now,
			alerts: [alert("triggered")],
			services: ["booklogr-api"],
			runs: [{ status: "failed", endReason: "interrupted", error: "Not resumed: OpenCode exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.", cut: { cause: "agent_exit" } }],
			noRepo: false,
			attention: "failed_run",
		});
		expect(s.lines[1]).toBe(
			"The last investigation was interrupted when its agent exited, and not resumed: OpenCode exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
		);
	});

	it("names an agent exit on a turn its exits left cut, though the row names no end reason (#1334 L3)", () => {
		const s = incidentSummary({
			now,
			alerts: [alert("triggered")],
			services: ["booklogr-api"],
			runs: [{ status: "failed", endReason: null, error: "Not resumed: OpenCode exited while opening its session 4 times, so PrismaLens stopped trying.", cut: { cause: "agent_exit" } }],
			noRepo: false,
			attention: "failed_run",
		});
		expect(s.lines[1]).toBe(
			"The last investigation was interrupted when its agent exited, and not resumed: OpenCode exited while opening its session 4 times, so PrismaLens stopped trying.",
		);
	});

	it.each([
		["sign_in", "its agent's sign-in expired"],
		["sleep", "the computer went to sleep"],
		["reopen", "its agent could not reopen the conversation"],
	] as const)("names a %s cut (#1334 L3)", (cause, when) => {
		const s = incidentSummary({
			now,
			alerts: [alert("triggered")],
			services: ["booklogr-api"],
			runs: [{ status: "failed", endReason: "interrupted", error: null, cut: { cause } }],
			noRepo: false,
			attention: "failed_run",
		});
		expect(s.lines[1]).toBe(`The last investigation was interrupted when ${when}.`);
	});

	it.each(["sign_in", "sleep", "reopen"] as const)(
		"a %s cut never reads as a restart (#1334 L3)",
		(cause) => {
			const s = incidentSummary({
				now,
				alerts: [alert("triggered")],
				services: ["booklogr-api"],
				runs: [{ status: "failed", endReason: "interrupted", error: null, cut: { cause } }],
				noRepo: false,
				attention: "failed_run",
			});
			expect(s.lines[1]).not.toContain("PrismaLens restarted");
		},
	);

	it("counts a correlated alert as firing, not quiet (walk f14)", () => {
		const s = incidentSummary({
			now,
			alerts: [alert("correlated")],
			services: ["booklogr-api"],
			runs: [],
			noRepo: false,
			attention: null,
		});
		expect(s.lines[0]).toBe(
			"1 of 1 alert firing on booklogr-api, the first 1 day ago.",
		);
	});

	it("floors hours at 4h59m as 4 hours", () => {
		const fourHoursFiftyNineMinutesAgo = new Date(
			now - (4 * 3600 + 59 * 60) * 1000,
		).toISOString();
		const s = incidentSummary({
			now,
			alerts: [alert("triggered", fourHoursFiftyNineMinutesAgo)],
			services: ["api"],
			runs: [],
			noRepo: false,
			attention: null,
		});
		expect(s.lines[0]).toBe("1 of 1 alert firing on api, the first 4 hours ago.");
	});

	it("puts acknowledging first", () => {
		const s = incidentSummary({
			now,
			alerts: [],
			services: [],
			runs: [],
			noRepo: false,
			attention: "unacknowledged",
		});
		expect(s.lines).toEqual(["No alerts are correlated.", "No investigation yet."]);
		expect(s.next?.kind).toBe("acknowledge");
	});

	it("carries a concluded cause and suggests resolving", () => {
		const input = {
			now,
			alerts: [alert("resolved")],
			services: [],
			runs: [{ status: "completed", rootCause: "Pool capped at 10." }],
			noRepo: false,
			attention: null,
		};
		const s = incidentSummary(input);
		expect(s.lines[1]).toBe("The last investigation concluded: Pool capped at 10.");
		expect(s.next?.kind).toBe("resolve");

		const endedSummary = incidentSummary({ ...input, ended: true });
		expect(endedSummary.next).toBeNull();
	});

	describe("a live run that waits on an approval (#673 w6-15)", () => {
		const run = (status: string, rootCause?: string) => ({
			now,
			alerts: [],
			services: [],
			runs: [{ status, rootCause }],
			noRepo: false,
			attention: null,
		});

		it("says it waits for your approval", () => {
			const s = incidentSummary({ ...run("running"), waiting: true, step: "reading config" });
			expect(s.lines[1]).toBe("An investigation waits for your approval.");
		});

		it("says what it is doing when it does not wait", () => {
			const s = incidentSummary({ ...run("running"), waiting: false, step: "reading config" });
			expect(s.lines[1]).toBe("An investigation is working now: reading config.");
		});

		it("ignores the flag once the run has ended", () => {
			const s = incidentSummary({ ...run("completed", "Pool capped at 10."), waiting: true });
			expect(s.lines[1]).toBe("The last investigation concluded: Pool capped at 10.");
		});
	});
});
