// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { IncidentWithRelations } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { firingOf, mergeSentence } from "./incident-detail";

const NOW = Date.parse("2026-10-10T12:00:00Z");
const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

type Alert = NonNullable<IncidentWithRelations["alerts"]>[number];

function alert(p: Partial<Alert>): Alert {
	return {
		id: crypto.randomUUID(),
		status: "triggered",
		triggeredAt: at(5),
		resolvedAt: null,
		...p,
	} as Alert;
}

function incident(p: Partial<IncidentWithRelations>): IncidentWithRelations {
	return {
		id: crypto.randomUUID(),
		number: 1,
		title: "WalkGrouped",
		status: "investigating",
		severity: "high",
		triggeredAt: at(13),
		alertCount: 1,
		alerts: [alert({})],
		investigations: [],
		...p,
	} as IncidentWithRelations;
}

describe("firingOf", () => {
	it("is worse only when more alerts fire than an hour ago", () => {
		const i = incident({
			alertCount: 2,
			alerts: [alert({ triggeredAt: at(5) }), alert({ triggeredAt: at(0.2) })],
		});
		expect(firingOf(i, NOW)).toBe("worse");
	});

	it("does not call a brand-new incident worse", () => {
		const i = incident({ alerts: [alert({ triggeredAt: at(0.1) })] });
		expect(firingOf(i, NOW)).toBe("steady");
	});

	it("tells cleared alerts and manual incidents apart", () => {
		expect(
			firingOf(
				incident({ alerts: [alert({ status: "resolved", resolvedAt: at(1) })] }),
				NOW,
			),
		).toBe("clear");
		expect(firingOf(incident({ alertCount: 0, alerts: [] }), NOW)).toBe("none");
	});

	it("counts an alert made through the alerts API as firing", () => {
		const i = incident({ alerts: [alert({ source: "api" })] });
		expect(firingOf(i, NOW)).toBe("steady");
	});

	it("leaves events out of the trend", () => {
		const i = incident({
			alertCount: 2,
			alerts: [
				alert({ source: "prometheus", triggeredAt: at(5) }),
				alert({ source: "webhook", triggeredAt: at(0.2) }),
			],
		});
		expect(firingOf(i, NOW)).toBe("steady");
	});
});

function target(status: "completed" | "running") {
	return {
		number: 4,
		investigations: [{ status }] as IncidentWithRelations["investigations"],
	};
}

describe("merge (#673 w37)", () => {
	it("says what moves, and what the target's working run will not see", () => {
		const source = { number: 9, alertCount: 2 };
		const idle = target("completed");
		expect(mergeSentence(source, idle, "orders")).toBe(
			"Its 2 alerts move to INC-4 and INC-9 ends as merged. Its runs stay here.",
		);
		const live = target("running");
		expect(mergeSentence({ number: 9, alertCount: 1 }, live, "orders")).toBe(
			"Its 1 alert moves to INC-4 and INC-9 ends as merged. Its runs stay here. INC-4's working run keeps its workspace; the next run also clones the orders repositories.",
		);
	});
});
