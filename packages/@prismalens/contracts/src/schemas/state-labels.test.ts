// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY } from "@prismalens/config/harness";
import { describe, expect, it } from "vitest";
import {
	ACCESS_LEVEL_LABEL,
	ACCESS_LEVEL_LINE,
	LIVE_TURN_LABEL,
	NO_SANDBOX,
	PRIORITY_LABEL,
	runStateLabel,
	TURN_OUTCOME_LABEL,
} from "./state-labels.js";
import {
	type RunState,
} from "./state-semantics.js";

describe("runStateLabel covers every kind × state (#673 w59)", () => {
	const table: Record<RunState, [string, string]> = {
		starting: ["Starting", "Starting"],
		working: ["Working", "Working"],
		stopping: ["Stopping", "Stopping"],
		stopped: ["Stopped by you", "Stopped by you"],
		failed: ["Failed", "Error"],
		done: ["Done", "Ended"],
	};

	it.each(Object.entries(table))("%s reads %j", (state, [inv, chat]) => {
		expect(runStateLabel("report", state as RunState)).toBe(inv);
		expect(runStateLabel("chat", state as RunState)).toBe(chat);
	});

	it("reads a row without a kind as an investigation", () => {
		expect(runStateLabel(undefined, "done")).toBe("Done");
		expect(runStateLabel(null, "failed")).toBe("Failed");
	});

	it("names each live turn and each last-message outcome", () => {
		expect(LIVE_TURN_LABEL).toEqual({ answer: "Working on an answer" });
		expect(TURN_OUTCOME_LABEL.stopped).toBe("stopped by you");
		expect(TURN_OUTCOME_LABEL.error).toBe("error");
	});
});

describe("permission labels and word guard (#673 w21 ruling 2026-10-10)", () => {
	it("asserts labels exact", () => {
		expect(ACCESS_LEVEL_LABEL).toEqual({
			supervised: "Ask always",
			"auto-edits": "Auto-accept edits",
			auto: "Auto",
			"full-access": "Full access",
		});
	});

	it("describes each level in one line of 10-15 words (#831 w6-12)", () => {
		for (const line of Object.values(ACCESS_LEVEL_LINE)) {
			const words = line.split(/\s+/).length;
			expect(words).toBeGreaterThanOrEqual(10);
			expect(words).toBeLessThanOrEqual(15);
			expect(line.split(/[.!?]\s/)).toHaveLength(1);
		}
	});

	it("says each level in its exact line, with Auto naming both reviewers", () => {
		expect(ACCESS_LEVEL_LINE).toEqual({
			supervised: "Reads and searches run; every other action the agent asks about waits for you.",
			"auto-edits": "Reads and file changes are approved and logged; every other ask waits for you.",
			auto: "The agent's reviewer or PrismaLens's rules pass routine actions; the rest waits for you.",
			"full-access": "Every ask is approved and logged; the agent can do anything your user can.",
		});
	});

	it("says a mode with no proven sandbox in the operator's words (#811)", () => {
		expect(NO_SANDBOX).toBe("No sandbox on this machine.");
	});

	it("word guard over ACCESS_LEVEL_LINE, NO_SANDBOX, and every row line", () => {
		const forbidden = /\bnever\b|\bonly\b|without sending|PrismaLens refuses/i;

		const lines: string[] = [
			...Object.values(ACCESS_LEVEL_LINE),
			NO_SANDBOX,
		];

		for (const descriptor of Object.values(HARNESS_REGISTRY)) {
			for (const access of Object.values(descriptor.access)) {
				lines.push(access.line(null));
			}
		}

		for (const line of lines) {
			expect(line.length).toBeGreaterThan(0);
			expect(line).not.toMatch(forbidden);
		}
	});
});
