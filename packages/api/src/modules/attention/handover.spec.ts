// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { triggered } from "./attention.service.js";

describe("triggered (#1101 category 4)", () => {
	describe("triggered", () => {
		it("scheduleId set -> true", () => {
			expect(
				triggered({
					scheduleId: "sched-123",
					triggerType: null,
				}),
			).toBe(true);
		});

		it("triggerType manual -> false", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: "manual",
				}),
			).toBe(false);
		});

		it("a type an older version stored, auto_critical -> true", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: "auto_critical",
				}),
			).toBe(true);
		});

		it("all null -> false", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: null,
				}),
			).toBe(false);
		});
	});
});
