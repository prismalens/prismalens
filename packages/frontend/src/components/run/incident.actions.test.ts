// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import {
	type IncidentCtx,
	incidentDetails,
	incidentExport,
} from "./incident.actions";
import { incidentHeader } from "./incident.surface";

const ctx = (over: Partial<IncidentCtx> = {}): IncidentCtx =>
	({
		detailsLabel: "Run details",
		toggleDetails: vi.fn(),
		facts: { is: { hasRun: true, detailsOpen: true } },
		...over,
	}) as unknown as IncidentCtx;

describe("an incident page's ⋯ (#1101)", () => {
	it("holds the details toggle, ticked while the panel is open", () => {
		const c = ctx();
		expect(incidentDetails.checked?.(c)).toBe(true);
		incidentDetails.run(c);
		expect(c.toggleDetails).toHaveBeenCalledTimes(1);
	});

	it("offers the report's export only once a report exists", () => {
		expect(incidentExport.when?.({ is: { hasReport: true } })).toBe(true);
		expect(incidentExport.when?.({ is: { hasRun: true } })).toBe(false);
	});

	it("puts the same rows in ⋯ and on right-click, with no status or lifecycle action", () => {
		expect(incidentHeader.menus.more).toEqual([
			"incident.details",
			"incident.newConversation",
			"-",
			"incident.investigateAgain",
			"-",
			"incident.mergedInto",
			"incident.export",
		]);
		expect(incidentHeader.menus.context).toEqual(incidentHeader.menus.more);
	});
});
