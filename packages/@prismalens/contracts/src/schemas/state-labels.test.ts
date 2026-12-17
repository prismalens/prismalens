// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY } from "@prismalens/config/harness";
import { describe, expect, it } from "vitest";
import {
	ACCESS_LEVEL_LABEL,
	ACCESS_LEVEL_LINE,
	INCIDENT_ACTION_LABEL,
	INCIDENT_ATTENTION_LABEL,
	INCIDENT_STATUS_LABEL,
	LIVE_TURN_LABEL,
	NO_SANDBOX,
	PRIORITY_LABEL,
	runStateLabel,
	TURN_OUTCOME_LABEL,
} from "./state-labels.js";
import {
	BAND_ACTIONS,
	INCIDENT_ACTION_FROM,
	INCIDENT_ACTION_WRITES,
	type RunState,
} from "./state-semantics.js";

describe("incident words (R1a d1)", () => {
	it("calls every stored status one of the four words a user reads", () => {
		for (const word of Object.values(INCIDENT_STATUS_LABEL)) {
			expect(["Triggered", "Acknowledged", "Alerts cleared", "Resolved"]).toContain(
				word,
			);
		}
		expect(INCIDENT_STATUS_LABEL.closed).toBe("Resolved");
		expect(INCIDENT_STATUS_LABEL.resolved).toBe("Alerts cleared");
	});

	it("puts no dot-chain and no Close in any label", () => {
		const words = [
			...Object.values(INCIDENT_STATUS_LABEL),
			...Object.values(INCIDENT_ATTENTION_LABEL),
			...Object.values(INCIDENT_ACTION_LABEL),
			...Object.values(PRIORITY_LABEL),
		];
		for (const w of words) {
			expect(w).not.toContain("·");
			expect(w).not.toMatch(/\bClose/);
		}
	});

	it("never lets a band button write a status whose label contradicts the button", () => {
		const verbOf: Record<string, string> = {
			Acknowledged: "Acknowledge",
			Resolved: "Resolve",
		};
		for (const action of BAND_ACTIONS) {
			const writes = INCIDENT_ACTION_WRITES[action];
			expect(writes, action).toBeDefined();
			if (!writes) continue;
			const button = INCIDENT_ACTION_LABEL[action];
			const word = INCIDENT_STATUS_LABEL[writes];
			// A Resolve button lands on Resolved, an Acknowledge on Acknowledged.
			if (button === "Resolve" || button === "Acknowledge")
				expect(word, action).toBe(`${button}d`);
			// Only the Resolve button lands on Resolved.
			if (verbOf[word] === "Resolve") expect(button, action).toBe("Resolve");
			// Every band action is offered from somewhere.
			expect(INCIDENT_ACTION_FROM[action].length).toBeGreaterThan(0);
		}
		// The source's own ending reads Alerts cleared, so no button may carry it.
		expect(BAND_ACTIONS).not.toContain("resolve");
		expect(INCIDENT_STATUS_LABEL[INCIDENT_ACTION_WRITES.resolve ?? "resolved"]).toBe(
			"Alerts cleared",
		);
	});
});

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
		expect(LIVE_TURN_LABEL).toEqual({
			report: "Working toward a report",
			answer: "Working on an answer",
		});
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
