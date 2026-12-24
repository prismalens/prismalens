// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { formatDayClock } from "./format-time";
import { deriveTranscript } from "./investigation-events";
import { restartDivider } from "./restart";

const restart = {
	by: "operator" as const,
	stoppedAt: "2026-01-05T10:03:00.000Z",
	resumedAt: "2026-01-05T10:05:00.000Z",
};
const base = (seq: number) => ({
	runId: "run-1",
	branchId: "main",
	path: [],
	seq,
	ts: `2026-01-05T10:0${seq}:00.000Z`,
});
const step: CanonicalEvent = {
	...base(1),
	kind: "agent_step",
	label: null,
	text: "Checking.",
	toolCalls: [],
};
const failed = (seq: number): CanonicalEvent => ({
	...base(seq),
	kind: "error",
	message: "tool crashed",
});
const cut = (seq: number): CanonicalEvent => ({
	...base(seq),
	kind: "run_interrupted",
	reason: "restart",
});
const resume = {
	...base(5),
	kind: "operator_message",
	label: null,
	text: "Go on",
	mode: "queue",
	delivered: true,
	via: { restart },
} as unknown as CanonicalEvent;

const shown = (events: CanonicalEvent[]) =>
	deriveTranscript(events, { nodes: (kind) => kind === "run_interrupted" }).map((i) =>
		i.kind === "operator"
			? `operator stopSaid=${"stopSaid" in i ? i.stopSaid : "absent"}`
			: i.kind === "node"
				? i.event.kind
				: i.kind,
	);

describe("one stop is said once", () => {
	it.each([
		["before", [step, cut(2), failed(3)]],
		["after", [step, failed(2), cut(3)]],
	])(
		"leaves only the end line when the cut comes %s the error",
		(_case, events) => {
			expect(shown(events)).toEqual(["prose", "end"]);
		},
	);

	it("marks a resume after such an end as already said", () => {
		expect(shown([step, failed(2), cut(3), resume])).toEqual([
			"prose",
			"end",
			"operator stopSaid=true",
		]);
	});

	it("keeps the cut without an end line, and marks no resume", () => {
		expect(shown([step, cut(2)])).toEqual(["prose", "run_interrupted"]);
		expect(shown([step, cut(2), resume])).toEqual([
			"prose",
			"operator stopSaid=absent",
		]);
	});

	it("says only when it resumed once the stop has been said", () => {
		const now = Date.parse("2026-01-05T11:00:00.000Z");
		expect(restartDivider(restart, now, undefined, true)).toBe(
			`Resumed at ${formatDayClock(restart.resumedAt, now)}`,
		);
	});
});
