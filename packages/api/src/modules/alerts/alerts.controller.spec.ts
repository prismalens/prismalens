// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Test, type TestingModule } from "@nestjs/testing";
import { AlertsController } from "./alerts.controller.js";
import { AlertsService } from "./alerts.service.js";

const mockAlertsService = {
	findAll: vi.fn(),
	getStats: vi.fn(),
};

const now = new Date("2026-08-01T00:00:00.000Z");

function alertRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "00000000-0000-0000-0000-0000000000a1",
		dedupKey: "dedup-1",
		fingerprint: "fp-1",
		externalId: null,
		title: "Disk usage nominal",
		description: null,
		severity: "info",
		status: "suppressed",
		source: "prometheus",
		sourceUrl: null,
		serviceId: null,
		incidentId: null,
		tags: null,
		labels: null,
		triggeredAt: now,
		acknowledgedAt: null,
		resolvedAt: null,
		occurrenceCount: 1,
		lastOccurrence: now,
		rawPayload: null,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

describe("AlertsController", () => {
	let controller: AlertsController;

	beforeEach(async () => {
		vi.clearAllMocks();

		const module: TestingModule = await Test.createTestingModule({
			controllers: [AlertsController],
			providers: [
				{ provide: AlertsService, useValue: mockAlertsService },
			],
		}).compile();

		controller = module.get<AlertsController>(AlertsController);
	});

	// Unwrap oRPC ImplementedProcedure objects: each value is a DecoratedProcedure
	// whose actual handler function lives at ['~orpc'].handler
	function getHandlers(): any {
		const procedures = controller.alerts() as Record<string, any>;
		return Object.fromEntries(
			Object.entries(procedures).map(([key, proc]) => [
				key,
				proc?.["~orpc"]?.handler ?? proc,
			]),
		);
	}

	describe("serializeAlert whitelist (#302 follow-up 4b)", () => {
		it("never leaks tenantId (or other non-contract columns) on GET /alerts", async () => {
			const alert = alertRow({
				status: "triggered",
				title: "High CPU",
				severity: "critical",
				// Internal-only columns that must never reach the API response.
				tenantId: "tenant-secret-123",
				internalNotes: "do-not-leak",
			});
			mockAlertsService.findAll.mockResolvedValue({ data: [alert], total: 1 });

			const handlers = getHandlers();
			const { data: [result] } = await handlers.list({ input: { limit: 1, offset: 0 } });

			expect(result).not.toHaveProperty("tenantId");
			expect(result).not.toHaveProperty("internalNotes");
			// Sanity: the whitelist still carries every contract-required field.
			expect(result).toMatchObject({
				id: alert.id,
				dedupKey: "dedup-1",
				title: "High CPU",
				severity: "critical",
				status: "triggered",
				occurrenceCount: 1,
			});
		});
	});
});
