// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { type DockLead, dockLead, leadVariant } from "./dock-lead";

describe("dockLead", () => {
	it.each<[boolean, boolean, DockLead]>([
		[true, false, "ask"],
		[true, true, "send"],
		[false, false, "send"],
		[false, true, "send"],
	])(
		"when askWaiting=%s and typed=%s, returns %s",
		(askWaiting, typed, expected) => {
			expect(dockLead(askWaiting, typed)).toBe(expected);
		},
	);
});

describe("leadVariant", () => {
	it.each<[DockLead, DockLead, "primary" | "secondary"]>([
		["ask", "ask", "primary"],
		["ask", "send", "secondary"],
		["send", "ask", "secondary"],
		["send", "send", "primary"],
	])("when lead=%s and role=%s, returns %s", (lead, role, expected) => {
		expect(leadVariant(lead, role)).toBe(expected);
	});
});
