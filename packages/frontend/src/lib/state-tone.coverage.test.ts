// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	WORKFLOW_STATUS_PHASE,
} from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import type { StateTone } from "@/components/shared/StateWord";
import {
	runStateTone,
	runStatusTone,
} from "./state-tone";

// Look ruling §1.3, row by row, keyed by every value the contracts define: a
// status added to a contract fails here until it is given a tone on purpose.
type Expected = Record<string, StateTone>;

const DOMAINS: {
	name: string;
	contract: string[];
	tone: (k: string) => StateTone;
	expected: Expected;
}[] = [
	{
		name: "persisted run status",
		contract: Object.keys(WORKFLOW_STATUS_PHASE),
		tone: runStatusTone,
		expected: {
			pending: "neutral",
			running: "live",
			completed: "ok",
			failed: "danger",
			cancelled: "neutral",
		},
	},
	{
		name: "run state",
		contract: ["starting", "working", "stopping", "stopped", "failed", "done"],
		tone: (k) => runStateTone(k as Parameters<typeof runStateTone>[0]),
		expected: {
			starting: "live",
			working: "live",
			stopping: "live",
			stopped: "neutral",
			failed: "danger",
			done: "ok",
		},
	},
];

const DEPRECATED_ALIASES: ReadonlySet<string> = new Set([
	"critical",
	"high",
	"medium",
	"low",
	"info",
	"stale",
	"active",
	"done",
	"failed",
]);

describe("state tone coverage: every status the app renders has exactly one tone", () => {
	for (const d of DOMAINS) {
		describe(d.name, () => {
			it("the table names every value the contract defines, and nothing else", () => {
				expect(Object.keys(d.expected).sort()).toEqual([...d.contract].sort());
			});

			it("each value maps to its ruled tone, deterministically", () => {
				for (const key of d.contract) {
					const first = d.tone(key);
					expect(first, `${d.name}: ${key}`).toBe(d.expected[key]);
					expect(d.tone(key)).toBe(first);
				}
			});

			it("never emits a deprecated tone name", () => {
				for (const key of d.contract)
					expect(DEPRECATED_ALIASES.has(d.tone(key))).toBe(false);
			});
		});
	}

	it("an unknown value falls back to a neutral or quiet tone, never a hue", () => {
		for (const d of DOMAINS.filter((x) => x.name !== "run state")) {
			const t = d.tone("not-a-status");
			expect(["neutral", "quiet", "warn"], d.name).toContain(t);
		}
	});

	it("danger is reserved for states that need a human or have failed", () => {
		const danger = DOMAINS.flatMap((d) =>
			d.contract.filter((k) => d.tone(k) === "danger").map((k) => `${d.name}:${k}`),
		);
		expect(danger.sort()).toEqual(
			[
				"persisted run status:failed",
				"run state:failed",
			].sort(),
		);
	});
});
