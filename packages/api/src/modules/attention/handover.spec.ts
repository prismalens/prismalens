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
					incidentId: null,
				}),
			).toBe(true);
		});

		it("triggerType manual -> false", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: "manual",
					incidentId: null,
				}),
			).toBe(false);
		});

		it("re_trigger -> false", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: "re_trigger",
					incidentId: null,
				}),
			).toBe(false);
		});

		it("auto_critical -> true", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: "auto_critical",
					incidentId: null,
				}),
			).toBe(true);
		});

		it("incidentId set with triggerType null -> true", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: null,
					incidentId: "inc-123",
				}),
			).toBe(true);
		});

		it("all null -> false", () => {
			expect(
				triggered({
					scheduleId: null,
					triggerType: null,
					incidentId: null,
				}),
			).toBe(false);
		});
	});
});
