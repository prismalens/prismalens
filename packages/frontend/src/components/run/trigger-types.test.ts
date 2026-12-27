// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { startedByUser } from "./trigger-types";

describe("startedByUser", () => {
	it.each([
		[null, true],
		["manual", true],
		["scheduled", false],
	])("a run stored with trigger type %s reads %s", (type, byUser) => {
		expect(startedByUser(type)).toBe(byUser);
	});

	it.each(["auto_critical", "alert_threshold", "re_trigger"])(
		"a run an older version stored as %s was started by PrismaLens",
		(type) => {
			expect(startedByUser(type)).toBe(false);
		},
	);
});
