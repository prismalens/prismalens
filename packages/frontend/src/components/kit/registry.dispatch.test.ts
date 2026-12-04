// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Severity } from "@prismalens/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import type { IncidentCtx } from "../run/incident.actions";
import { resetAdmission } from "./admission";
import { entryOf, runAction } from "./registry";

const severity: Severity = "high";

function ctx(investigateAgain: () => unknown): IncidentCtx {
	return {
		id: "inc-1",
		open: () => undefined,
		toggleDetails: () => undefined,
		detailsLabel: "Run details",
		allRuns: () => undefined,
		newConversation: () => undefined,
		resolve: () => undefined,
		note: () => undefined,
		statusUpdate: () => undefined,
		setSeverity: () => undefined,
		severity,
		investigateAgain,
		merge: () => undefined,
		exportReport: () => undefined,
		openMerged: () => undefined,
		editCause: () => undefined,
		facts: { is: { canInvestigateAgain: true } },
	};
}

describe("runAction", () => {
	beforeEach(() => {
		resetAdmission();
	});

	it("returns true and sends nothing when the target is already running, and entryOf shows pending and Running @behaviour:action#busy-consumed", async () => {
		let release: (value: string) => void = () => {};
		const held = new Promise<string>((resolve) => {
			release = resolve;
		});
		let calls = 0;
		const target = ctx(() => {
			calls += 1;
			return held;
		});
		const first = runAction("incident.investigateAgain", target);
		const second = runAction("incident.investigateAgain", target);
		const entry = entryOf("incident.investigateAgain", target);
		expect(first).toBe(true);
		expect(second).toBe(true);
		expect(calls).toBe(1);
		expect(entry?.id).toBe("investigateAgain");
		expect(entry?.label).toBe("Investigate again");
		expect(entry?.disabled).toBe(true);
		expect(entry?.pending).toBe(true);
		expect(entry?.why).toBe("Running");
		release("done");
		await held;
	});
});
