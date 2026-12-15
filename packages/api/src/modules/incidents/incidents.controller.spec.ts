// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/nest";
import type { HarnessSelection } from "@prismalens/config/harness-selection";
import { describe, expect, it, vi } from "vitest";
import { HarnessSettingsError, type HarnessService } from "../../core/harness/harness.service.js";
import { ResetInProgressError } from "../../core/settings/settings.service.js";
import type { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import type { DraftsService } from "../composer/drafts.service.js";
import type { IntegrationsService } from "../integrations/integrations.service.js";
import type { AttachmentsService } from "../investigations/attachments.service.js";
import type { InvestigationsService } from "../investigations/investigations.service.js";
import type { ReferencesService } from "../references/references.service.js";
import { IncidentsController } from "./incidents.controller.js";
import type { IncidentsService } from "./incidents.service.js";

const operateRequest = {
	operator: {
		device: {
			id: "dev-operate",
			scopes: ["investigate:read", "investigate:operate"],
		},
	},
};

const tx = { tag: "tx" };

// A new run executes the caller's onCreate inside the transaction, as the real startOrGet does; `events` records "commit" after it.
function startOrGetFake(id: string, events: string[] = []) {
	return vi.fn(async (dto: { onCreate?: (tx: unknown, id: string) => Promise<void> }) => {
		await dto.onCreate?.(tx, id);
		events.push("commit");
		return { investigation: { id }, created: true };
	});
}

describe("IncidentsController - storm path alert serialization", () => {
	function getHandlers(controller: IncidentsController) {
		const procedures = controller.incidents() as unknown as Record<
			string,
			{
				"~orpc"?: {
					handler: (args: { input: unknown; context?: unknown }) => Promise<unknown>;
				};
			}
		>;
		return Object.fromEntries(
			Object.entries(procedures).map(([key, proc]) => [
				key,
				proc?.["~orpc"]?.handler
					? (args: { input: unknown; context?: unknown }) =>
							proc["~orpc"]!.handler({
								context: { request: operateRequest },
								...args,
							})
					: proc,
			]),
		) as Record<
			string,
			(args: { input: { id: string }; context?: unknown }) => Promise<Record<string, unknown>>
		>;
	}

	it("preserves full alert objects with labels, annotations, and timestamps in serializeIncidentWithRelations", async () => {
		const incidentsService = {
			findDetail(id: string) { return this.findById(id); },
			findById: vi.fn().mockResolvedValue({
				id: "123e4567-e89b-12d3-a456-426614174000",
				number: 1,
				title: "Storm Incident",
				severity: "critical",
				status: "triggered",
				priority: "p1",
				triggeredAt: new Date("2026-07-31T10:00:00Z"),
				createdAt: new Date("2026-07-31T10:00:00Z"),
				updatedAt: new Date("2026-07-31T10:00:00Z"),
				alertCount: 2,
				alerts: [
					{
						id: "alert-1",
						dedupKey: "key-1",
						title: "Alert One",
						severity: "critical",
						status: "correlated",
						labels: JSON.stringify({ service: "checkout", environment: "prod" }),
						description: "High latency on checkout service",
						triggeredAt: new Date("2026-07-31T10:00:00Z"),
						lastOccurrence: new Date("2026-07-31T10:00:00Z"),
						createdAt: new Date("2026-07-31T10:00:00Z"),
						updatedAt: new Date("2026-07-31T10:00:00Z"),
					},
					{
						id: "alert-2",
						dedupKey: "key-2",
						title: "Alert Two",
						severity: "high",
						status: "correlated",
						labels: JSON.stringify({ service: "checkout", component: "db" }),
						description: "Connection pool exhausted",
						triggeredAt: new Date("2026-07-31T10:01:00Z"),
						lastOccurrence: new Date("2026-07-31T10:01:00Z"),
						createdAt: new Date("2026-07-31T10:01:00Z"),
						updatedAt: new Date("2026-07-31T10:01:00Z"),
					},
				],
			}),
			update: vi.fn().mockResolvedValue({}),
		};

		const investigationsService = {
			startOrGet: startOrGetFake("inv-123"),
		};

		const dispatchService = {
			admitInvestigationJob: vi.fn().mockResolvedValue("job-123"),
			startAdmitted: vi.fn(),
		};

		const integrationsService = {
			getIntegrationsForService: vi.fn().mockResolvedValue([]),
		};

		const harnessService = {
			ensureReady: vi.fn().mockResolvedValue({ ready: true }),
			resolveSelection: vi.fn().mockResolvedValue({
				runnable: true,
				harness: "grok",
				auto: true,
			} satisfies HarnessSelection),
		};

		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			integrationsService as unknown as IntegrationsService,
			harnessService as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);

		// Test get incident endpoint
		const result = await handlers.get({
			input: { id: "123e4567-e89b-12d3-a456-426614174000" },
		});

		expect(result.alerts).toHaveLength(2);
		expect((result.alerts as Record<string, unknown>[])?.[0]?.labels).toEqual({
			service: "checkout",
			environment: "prod",
		});
		expect((result.alerts as Record<string, unknown>[])?.[1]?.labels).toEqual({
			service: "checkout",
			component: "db",
		});

		// Test investigate endpoint passes alerts into the job payload
		await handlers.investigate({
			input: { id: "123e4567-e89b-12d3-a456-426614174000" },
		});

		expect(dispatchService.admitInvestigationJob).toHaveBeenCalledWith(
			tx,
			expect.objectContaining({
				incidentId: "123e4567-e89b-12d3-a456-426614174000",
				threadId: "inv-123",
				alerts: [
					expect.objectContaining({
						alertname: "Alert One",
						severity: "critical",
						labels: { service: "checkout", environment: "prod" },
					}),
					expect.objectContaining({
						alertname: "Alert Two",
						severity: "high",
						labels: { service: "checkout", component: "db" },
					}),
				],
			}),
		);
	});

	it("never leaks tenantId (or other non-contract columns) via serializeAlert", async () => {
		const incidentsService = {
			findDetail(id: string) { return this.findById(id); },
			findById: vi.fn().mockResolvedValue({
				id: "123e4567-e89b-12d3-a456-426614174000",
				number: 1,
				title: "Storm Incident",
				severity: "critical",
				status: "triggered",
				priority: "p1",
				triggeredAt: new Date("2026-07-31T10:00:00Z"),
				createdAt: new Date("2026-07-31T10:00:00Z"),
				updatedAt: new Date("2026-07-31T10:00:00Z"),
				alertCount: 1,
				alerts: [
					{
						id: "alert-1",
						dedupKey: "key-1",
						title: "Alert One",
						severity: "critical",
						status: "correlated",
						labels: JSON.stringify({ service: "checkout" }),
						description: "High latency on checkout service",
						triggeredAt: new Date("2026-07-31T10:00:00Z"),
						lastOccurrence: new Date("2026-07-31T10:00:00Z"),
						createdAt: new Date("2026-07-31T10:00:00Z"),
						updatedAt: new Date("2026-07-31T10:00:00Z"),
						// Internal-only columns that must never reach the API response.
						tenantId: "tenant-secret-123",
						internalNotes: "do-not-leak",
					},
				],
			}),
			update: vi.fn().mockResolvedValue({}),
		};

		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			{} as unknown as InvestigationsService,
			{} as unknown as DispatchService,
			{} as unknown as IntegrationsService,
			{} as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);
		const result = await handlers.get({
			input: { id: "123e4567-e89b-12d3-a456-426614174000" },
		});

		expect(result.alerts).toHaveLength(1);
		expect(
			(result.alerts as Record<string, unknown>[])?.[0],
		).not.toHaveProperty("tenantId");
		expect(
			(result.alerts as Record<string, unknown>[])?.[0],
		).not.toHaveProperty("internalNotes");
	});
});

describe("IncidentsController - investigate runnability gate (#520)", () => {
	function getHandlers(controller: IncidentsController) {
		const procedures = controller.incidents() as unknown as Record<
			string,
			{
				"~orpc"?: {
					handler: (args: { input: unknown; context?: unknown }) => Promise<unknown>;
				};
			}
		>;
		return Object.fromEntries(
			Object.entries(procedures).map(([key, proc]) => [
				key,
				proc?.["~orpc"]?.handler
					? (args: { input: unknown; context?: unknown }) =>
							proc["~orpc"]!.handler({
								context: { request: operateRequest },
								...args,
							})
					: proc,
			]),
		) as Record<
			string,
			(args: { input: { id: string }; context?: unknown }) => Promise<Record<string, unknown>>
		>;
	}

	const mockIncident = {
		id: "123e4567-e89b-12d3-a456-426614174000",
		number: 42,
		title: "Database Outage",
		severity: "critical",
		status: "triggered",
		priority: "p1",
		serviceId: "srv-123",
		triggeredAt: new Date("2026-08-30T10:00:00Z"),
		createdAt: new Date("2026-08-30T10:00:00Z"),
		updatedAt: new Date("2026-08-30T10:00:00Z"),
		alertCount: 1,
	};

	it("happy path: usable harness enqueues the job and leaves the incident status alone (#673 w19)", async () => {
		const events: string[] = [];
		const incidentsService = {
			findById: vi.fn().mockResolvedValue(mockIncident),
			update: vi.fn().mockResolvedValue({ ...mockIncident, status: "investigating" }),
		};
		const investigationsService = {
			startOrGet: startOrGetFake("inv-456", events),
		};
		const dispatchService = {
			admitInvestigationJob: vi.fn(async (..._args: unknown[]) => {
				events.push("admit");
				return "job-789";
			}),
			startAdmitted: vi.fn(() => events.push("start")),
		};
		const integrationsService = {
			getIntegrationsForService: vi.fn().mockResolvedValue([]),
		};
		const harnessService = {
			ensureReady: vi.fn().mockResolvedValue({ ready: true }),
			resolveSelection: vi.fn().mockResolvedValue({
				runnable: true,
				harness: "grok",
				auto: true,
			} satisfies HarnessSelection),
		};

		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			integrationsService as unknown as IntegrationsService,
			harnessService as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);
		const result = await handlers.investigate({
			input: { id: "123e4567-e89b-12d3-a456-426614174000" },
		});

		expect(result).toEqual({
			incidentId: "123e4567-e89b-12d3-a456-426614174000",
			investigationId: "inv-456",
			jobId: "job-789",
			queued: true,
		});

		// A run never moves the incident's status (#673 w19)
		expect(incidentsService.update).not.toHaveBeenCalled();

		// Investigation created and job admitted in its transaction, then started once it committed
		expect(investigationsService.startOrGet).toHaveBeenCalledTimes(1);
		expect(dispatchService.admitInvestigationJob).toHaveBeenCalledTimes(1);
		expect(dispatchService.admitInvestigationJob.mock.calls[0][0]).toBe(tx);
		expect(dispatchService.startAdmitted).toHaveBeenCalledTimes(1);
		expect(dispatchService.startAdmitted).toHaveBeenCalledWith("inv-456");
		expect(events).toEqual(["admit", "commit", "start"]);
	});

	it("investigates a resolved incident again without reopening it, and passes the brief (#743)", async () => {
		const resolved = { ...mockIncident, status: "resolved" };
		const incidentsService = { findById: vi.fn().mockResolvedValue(resolved), update: vi.fn() };
		const investigationsService = {
			startOrGet: startOrGetFake("inv-2"),
		};
		const dispatchService = { admitInvestigationJob: vi.fn().mockResolvedValue("job-2"), startAdmitted: vi.fn() };
		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
			{
				ensureReady: vi.fn().mockResolvedValue({ ready: true }),
				resolveSelection: vi.fn().mockResolvedValue({ runnable: true, harness: "opencode", auto: true }),
			} as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		await (getHandlers(controller).investigate as (a: { input: { id: string; brief: string } }) => Promise<unknown>)({
			input: { id: mockIncident.id, brief: "The fix did not hold." },
		});

		expect(incidentsService.update).not.toHaveBeenCalled();
		// A manual run records its trigger and its title, the brief's first line (#673).
		expect(investigationsService.startOrGet).toHaveBeenCalledWith({
			incidentId: mockIncident.id,
			accessLevel: null,
			afterResolve: true,
			triggerType: "manual",
			title: "The fix did not hold.",
			onCreate: expect.any(Function),
		});
		expect(dispatchService.admitInvestigationJob).toHaveBeenCalledWith(
			tx,
			expect.objectContaining({ brief: "The fix did not hold." }),
		);
	});

	it.each(["investigate", "chat"] as const)(
		"%s queues the agent admission picked and the access level the client sent, even when a check since ranks another agent first (#1215)",
		async (handler) => {
			const resolveSelection = vi
				.fn()
				.mockResolvedValueOnce({ runnable: true, harness: "claude-code", auto: true })
				.mockResolvedValue({ runnable: true, harness: "codex", auto: true });
			const dispatchService = { admitInvestigationJob: vi.fn().mockResolvedValue("job-race"), startAdmitted: vi.fn() };
			const controller = new IncidentsController(
				{ findById: vi.fn().mockResolvedValue(mockIncident), update: vi.fn() } as unknown as IncidentsService,
				{
					startOrGet: startOrGetFake("inv-race"),
				} as unknown as InvestigationsService,
				dispatchService as unknown as DispatchService,
				{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
				{ ensureReady: vi.fn().mockResolvedValue({ ready: true }), resolveSelection } as unknown as HarnessService,
				{} as unknown as AttachmentsService,
				{ consume: async () => "none" } as unknown as DraftsService,
				{ compose: async () => undefined, cite: async () => undefined } as unknown as ReferencesService,
			);
			await (getHandlers(controller)[handler] as (a: { input: Record<string, unknown> }) => Promise<unknown>)({
				input: { id: mockIncident.id, text: "Is the pool saturated?", accessLevel: "full-access" },
			});
			expect(resolveSelection).toHaveBeenCalledTimes(1);
			expect(resolveSelection).toHaveBeenCalledWith(expect.anything(), { personStarted: true });
			expect(dispatchService.admitInvestigationJob.mock.calls[0][1]).toMatchObject({
				harness: "claude-code",
				accessLevel: "full-access",
			});
		},
	);

	it("an investigation sent from a saved draft consumes that draft once its job is stored, and keeps it when storing the job fails", async () => {
		const run = async (jobId: string | null) => {
			const consume = vi.fn(async () => "deleted");
			const controller = new IncidentsController(
				{ findById: vi.fn().mockResolvedValue(mockIncident), update: vi.fn() } as unknown as IncidentsService,
				{
					startOrGet: startOrGetFake("inv-3"),
				} as unknown as InvestigationsService,
				{
					admitInvestigationJob: jobId
						? vi.fn().mockResolvedValue(jobId)
						: vi.fn().mockRejectedValue(new Error("insert failed")),
					startAdmitted: vi.fn(),
				} as unknown as DispatchService,
				{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
				{
					ensureReady: vi.fn().mockResolvedValue({ ready: true }),
					resolveSelection: vi.fn().mockResolvedValue({ runnable: true, harness: "opencode", auto: true }),
				} as unknown as HarnessService,
				{} as never,
				{ consume } as never,
				{ compose: async () => undefined, cite: async () => undefined } as never,
			);
			const sent = (getHandlers(controller).investigate as (a: { input: Record<string, unknown> }) => Promise<unknown>)({
				input: { id: mockIncident.id, brief: "Look at the pool.", draftScope: "new:home", draftRev: 4 },
			});
			if (jobId) await sent;
			else await expect(sent).rejects.toThrow("insert failed");
			return consume;
		};

		const stored = await run("job-3");
		expect(stored).toHaveBeenCalledTimes(1);
		expect(stored).toHaveBeenCalledWith("new:home", 4);

		const notStored = await run(null);
		expect(notStored).not.toHaveBeenCalled();
	});

	describe("chat (#673: runs as threads)", () => {
		const ready = () =>
			({
				ensureReady: vi.fn().mockResolvedValue({ ready: true }),
				resolveSelection: vi.fn().mockResolvedValue({ runnable: true, harness: "opencode", auto: true }),
			}) as unknown as HarnessService;
		type Chat = (a: { input: { id: string; text: string; accessLevel?: string } }) => Promise<unknown>;

		it("starts a chat run whose job carries the message and no brief", async () => {
			const investigationsService = {
				startOrGet: startOrGetFake("inv-chat"),
			};
			const dispatchService = { admitInvestigationJob: vi.fn().mockResolvedValue("job-c"), startAdmitted: vi.fn() };
			const controller = new IncidentsController(
				{ findById: vi.fn().mockResolvedValue(mockIncident) } as unknown as IncidentsService,
				investigationsService as unknown as InvestigationsService,
				dispatchService as unknown as DispatchService,
				{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
				ready(),
				{} as never,
				{ consume: async () => "none" } as never,
				{ compose: async () => undefined, cite: async () => undefined } as never,
			);
			const text = `Is the pool still saturated? ${"x".repeat(200)}`;
			const result = await (getHandlers(controller).chat as Chat)({
				input: { id: mockIncident.id, text, accessLevel: "auto" },
			});
			expect(result).toMatchObject({ investigationId: "inv-chat", jobId: "job-c", queued: true });
			expect(investigationsService.startOrGet).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: "chat",
					triggerType: "manual",
					title: text.slice(0, 120),
					accessLevel: "auto",
				}),
			);
			expect(dispatchService.admitInvestigationJob.mock.calls[0][0]).toBe(tx);
			const job = dispatchService.admitInvestigationJob.mock.calls[0][1];
			expect(job).toMatchObject({ kind: "chat", chat: { text } });
			expect(job).not.toHaveProperty("brief");
			expect(dispatchService.startAdmitted).toHaveBeenCalledTimes(1);
			expect(dispatchService.startAdmitted).toHaveBeenCalledWith("inv-chat");
		});

		it("answers CONFLICT naming the live run, and never hands it the message", async () => {
			const investigationsService = {
				startOrGet: vi.fn().mockResolvedValue({ investigation: { id: "inv-2" }, created: false }),
				findByIncidentId: vi.fn().mockResolvedValue([{ id: "inv-2" }, { id: "inv-1" }]),
			};
			const dispatchService = { admitInvestigationJob: vi.fn(), startAdmitted: vi.fn() };
			const controller = new IncidentsController(
				{ findById: vi.fn().mockResolvedValue(mockIncident) } as unknown as IncidentsService,
				investigationsService as unknown as InvestigationsService,
				dispatchService as unknown as DispatchService,
				{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
				ready(),
				{} as never,
				{ consume: async () => "none" } as never,
				{ compose: async () => undefined, cite: async () => undefined } as never,
			);
			await expect(
				(getHandlers(controller).chat as Chat)({ input: { id: mockIncident.id, text: "hi" } }),
			).rejects.toMatchObject({
				code: "CONFLICT",
				message: "Run #2 is working; message it or stop it",
				data: { liveInvestigationId: "inv-2" },
			});
			expect(dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
			expect(dispatchService.startAdmitted).not.toHaveBeenCalled();
		});

		it("refuses before any run when the agent is not ready", async () => {
			const investigationsService = { startOrGet: vi.fn() };
			const controller = new IncidentsController(
				{ findById: vi.fn().mockResolvedValue(mockIncident) } as unknown as IncidentsService,
				investigationsService as unknown as InvestigationsService,
				{} as DispatchService,
				{} as IntegrationsService,
				{
					resolveSelection: vi.fn().mockResolvedValue({ runnable: true, harness: "codex", auto: true }),
					ensureReady: vi.fn().mockResolvedValue({ ready: false, reason: "Codex: sign in needed" }),
				} as unknown as HarnessService,
				{} as never,
				{ consume: async () => "none" } as never,
				{ compose: async () => undefined, cite: async () => undefined } as never,
			);
			await expect(
				(getHandlers(controller).chat as Chat)({ input: { id: mockIncident.id, text: "hi" } }),
			).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "Codex: sign in needed" });
			expect(investigationsService.startOrGet).not.toHaveBeenCalled();
		});
	});

	it("starts any permission level, and carries the chosen one on the job and the row (#673 w21)", async () => {
		const make = () => {
			const dispatchService = { admitInvestigationJob: vi.fn().mockResolvedValue("job-3"), startAdmitted: vi.fn() };
			const investigationsService = {
				startOrGet: startOrGetFake("inv-3"),
			};
			const controller = new IncidentsController(
				{ findById: vi.fn().mockResolvedValue(mockIncident), update: vi.fn() } as unknown as IncidentsService,
				investigationsService as unknown as InvestigationsService,
				dispatchService as unknown as DispatchService,
				{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
				{
					ensureReady: vi.fn().mockResolvedValue({ ready: true }),
					resolveSelection: vi.fn().mockResolvedValue({ runnable: true, harness: "opencode", auto: true }),
				} as unknown as HarnessService,
				{} as never,
				{ consume: async () => "none" } as never,
				{ compose: async () => undefined, cite: async () => undefined } as never,
			);
			const investigate = getHandlers(controller).investigate as (a: {
				input: { id: string; accessLevel?: string };
			}) => Promise<unknown>;
			return { dispatchService, investigationsService, investigate, controller };
		};
		const full = make();
		await full.investigate({ input: { id: mockIncident.id, accessLevel: "full-access" } });
		expect(full.dispatchService.admitInvestigationJob).toHaveBeenCalledWith(
			tx,
			expect.objectContaining({ accessLevel: "full-access" }),
		);
		expect(full.investigationsService.startOrGet).toHaveBeenCalledWith(
			expect.objectContaining({ accessLevel: "full-access" }),
		);
		const none = make();
		await none.investigate({ input: { id: mockIncident.id } });
		expect(none.dispatchService.admitInvestigationJob).toHaveBeenCalledWith(
			tx,
			expect.not.objectContaining({ accessLevel: expect.anything() }),
		);

		// Views return accessLevel
		const view = (full.controller as unknown as { serializeIncident: (i: unknown) => Record<string, unknown> }).serializeIncident({
			id: "inc-1",
			number: 1,
			title: "Inc",
			severity: "critical",
			status: "investigating",
			investigations: [
				{
					id: "inv-1",
					status: "running",
					kind: "report",
					accessLevel: "full-access",
				},
			],
		});
		expect((view.investigations as Array<Record<string, unknown>>)[0]).toMatchObject({
			accessLevel: "full-access",
		});
	});

	it("returns the investigation already in progress instead of starting a second one", async () => {
		const incidentsService = {
			findById: vi.fn().mockResolvedValue(mockIncident),
			update: vi.fn(),
		};
		const investigationsService = {
			startOrGet: vi.fn().mockResolvedValue({ investigation: { id: "inv-running" }, created: false }),
		};
		const dispatchService = { admitInvestigationJob: vi.fn(), startAdmitted: vi.fn() };
		const harnessService = {
			ensureReady: vi.fn().mockResolvedValue({ ready: true }),
			resolveSelection: vi.fn().mockResolvedValue({ runnable: true, harness: "opencode", auto: true }),
		};
		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
			harnessService as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const result = await getHandlers(controller).investigate({
			input: { id: mockIncident.id },
		});

		expect(result).toEqual({
			incidentId: mockIncident.id,
			investigationId: "inv-running",
			jobId: null,
			queued: false,
		});
		expect(dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
		expect(dispatchService.startAdmitted).not.toHaveBeenCalled();
		expect(incidentsService.update).not.toHaveBeenCalled();
	});

	it("refuses with PRECONDITION_FAILED naming the agent when it is not signed in, and starts nothing (#673 w9)", async () => {
		const investigationsService = { startOrGet: vi.fn() };
		const dispatchService = { admitInvestigationJob: vi.fn(), startAdmitted: vi.fn() };
		const harnessService = {
			resolveSelection: vi.fn().mockResolvedValue({ runnable: true, harness: "codex", auto: true }),
			ensureReady: vi.fn().mockResolvedValue({
				ready: false,
				reason: "Codex: sign in needed (API Key, ChatGPT)",
			}),
		};
		const controller = new IncidentsController(
			{ findById: vi.fn().mockResolvedValue(mockIncident) } as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			{} as unknown as IntegrationsService,
			harnessService as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const thrown = await getHandlers(controller)
			.investigate({ input: { id: "123e4567-e89b-12d3-a456-426614174000" } })
			.catch((err: unknown) => err);

		expect(thrown).toBeInstanceOf(ORPCError);
		const orpcErr = thrown as ORPCError<"PRECONDITION_FAILED", { reason: string; harness: string }>;
		expect(orpcErr.code).toBe("PRECONDITION_FAILED");
		expect(orpcErr.message).toBe("Codex: sign in needed (API Key, ChatGPT)");
		expect(orpcErr.data).toMatchObject({ harness: "codex" });
		expect(harnessService.ensureReady).toHaveBeenCalledWith("codex", undefined, null);
		expect(investigationsService.startOrGet).not.toHaveBeenCalled();
		expect(dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
	});

	describe("a run's own agent, model and effort (#673 w52)", () => {
		const make = (ready: { ready: boolean; reason?: string }) => {
			const consume = vi.fn(async () => "sent");
			const incidentsService = { findById: vi.fn().mockResolvedValue(mockIncident) };
			const dispatchService = { admitInvestigationJob: vi.fn().mockResolvedValue("job-4"), startAdmitted: vi.fn() };
			const investigationsService = {
				startOrGet: startOrGetFake("inv-4"),
			};
			const harnessService = {
				resolveSelection: vi.fn(async (asked: { harness?: string }) => ({
					runnable: true,
					harness: asked.harness ?? "opencode",
					auto: false,
				})),
				ensureReady: vi.fn().mockResolvedValue(ready),
			};
			const controller = new IncidentsController(
				incidentsService as unknown as IncidentsService,
				investigationsService as unknown as InvestigationsService,
				dispatchService as unknown as DispatchService,
				{ getIntegrationsForService: vi.fn().mockResolvedValue([]) } as unknown as IntegrationsService,
				harnessService as unknown as HarnessService,
				{} as never,
				{ consume } as never,
				{ compose: async () => undefined, cite: async () => undefined } as never,
			);
			const handlers = getHandlers(controller) as unknown as Record<
				"investigate" | "chat",
				(a: { input: Record<string, unknown> }) => Promise<unknown>
			>;
			return { dispatchService, incidentsService, investigationsService, harnessService, handlers, consume };
		};

		it("tombstones the chat's draft only once its job is stored (#1024)", async () => {
			const t = make({ ready: true });
			const input = { id: mockIncident.id, text: "hi", draftScope: `new:incident:${mockIncident.id}`, draftRev: 2 };
			const failed = new Error("insert failed");
			t.dispatchService.admitInvestigationJob.mockRejectedValueOnce(failed);
			await expect(t.handlers.chat({ input })).rejects.toBe(failed);
			expect(t.consume).not.toHaveBeenCalled();
			expect(t.dispatchService.startAdmitted).not.toHaveBeenCalled();
			await t.handlers.chat({ input });
			expect(t.consume).toHaveBeenCalledWith(input.draftScope, 2);
		});

		it("a tombstone that fails after the job is stored does not fail the chat (#1024)", async () => {
			const t = make({ ready: true });
			t.consume.mockRejectedValueOnce(new Error("db locked"));
			await expect(
				t.handlers.chat({
					input: { id: mockIncident.id, text: "hi", draftScope: `new:incident:${mockIncident.id}`, draftRev: 1 },
				}),
			).resolves.toMatchObject({ queued: true });
		});

		it.each(["investigate", "chat"] as const)(
			"rejects with the admission error, starts nothing and keeps the draft when the job insert fails: %s",
			async (action) => {
				const t = make({ ready: true });
				const failed = new Error("insert failed");
				t.dispatchService.admitInvestigationJob.mockRejectedValueOnce(failed);
				await expect(
					t.handlers[action]({
						input: { id: mockIncident.id, text: "hi", draftScope: "new:home", draftRev: 3 },
					}),
				).rejects.toBe(failed);
				expect(t.dispatchService.admitInvestigationJob).toHaveBeenCalledTimes(1);
				expect(t.dispatchService.startAdmitted).not.toHaveBeenCalled();
				expect(t.consume).not.toHaveBeenCalled();
			},
		);

		it.each(["investigate", "chat"] as const)("starts the admitted run once, by its investigation id: %s", async (action) => {
			const t = make({ ready: true });
			await expect(t.handlers[action]({ input: { id: mockIncident.id, text: "hi" } })).resolves.toMatchObject({
				investigationId: "inv-4",
				jobId: "job-4",
				queued: true,
			});
			expect(t.dispatchService.startAdmitted).toHaveBeenCalledTimes(1);
			expect(t.dispatchService.startAdmitted).toHaveBeenCalledWith("inv-4");
		});

		it("gates on the agent the request names, with that agent's reason", async () => {
			const t = make({ ready: false, reason: "Codex: sign in needed" });
			await expect(
				t.handlers.investigate({ input: { id: mockIncident.id, harness: "codex", model: null } }),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				message: "Codex: sign in needed",
				data: { harness: "codex", failure: "not-ready" },
			});
			expect(t.harnessService.resolveSelection).toHaveBeenCalledWith(
				{ harness: "codex", model: null },
				{ personStarted: true },
			);
			expect(t.harnessService.ensureReady).toHaveBeenCalledWith("codex", null, null);
			expect(t.investigationsService.startOrGet).not.toHaveBeenCalled();
		});

		it("gates on Settings' agent when the request names none", async () => {
			const t = make({ ready: true });
			await t.handlers.chat({ input: { id: mockIncident.id, text: "hi" } });
			expect(t.harnessService.resolveSelection).toHaveBeenCalledWith({}, { personStarted: true });
			expect(t.harnessService.ensureReady).toHaveBeenCalledWith("opencode", undefined, null);
			// Admission names the agent it admitted, and the job carries it (#1239 B3).
			expect(t.dispatchService.admitInvestigationJob).toHaveBeenCalledWith(
				tx,
				expect.objectContaining({ harness: "opencode" }),
			);
		});

		it.each(["investigate", "chat"] as const)("returns a conflict and queues no job when reset wins: %s", async (action) => {
			const t = make({ ready: true });
			const reset = new ResetInProgressError();
			t.investigationsService.startOrGet.mockRejectedValueOnce(reset);
			await expect(t.handlers[action]({
				input: { id: mockIncident.id, text: "start" },
			})).rejects.toMatchObject({ code: "CONFLICT", message: reset.message });
			expect(t.dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
			expect(t.dispatchService.startAdmitted).not.toHaveBeenCalled();
		});

		it.each(["investigate", "chat"] as const)("reports a removed incident after a stale admission read: %s", async (action) => {
			const t = make({ ready: true });
			const foreignKey = Object.assign(new Error("foreign key violation"), { code: "P2003" });
			t.incidentsService.findById.mockResolvedValueOnce(mockIncident).mockResolvedValueOnce(null);
			t.investigationsService.startOrGet.mockRejectedValueOnce(foreignKey);
			await expect(t.handlers[action]({
				input: { id: mockIncident.id, text: "start" },
			})).rejects.toMatchObject({ code: "NOT_FOUND", message: `Incident ${mockIncident.id} not found` });
			expect(t.incidentsService.findById).toHaveBeenLastCalledWith(mockIncident.id);
			expect(t.dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
			expect(t.dispatchService.startAdmitted).not.toHaveBeenCalled();
		});

		it("carries the request's choice on the job, investigate and chat alike", async () => {
			const t = make({ ready: true });
			const choice = { harness: "claude-code", model: "opus[1m]", effort: null };
			await t.handlers.investigate({ input: { id: mockIncident.id, ...choice } });
			await t.handlers.chat({ input: { id: mockIncident.id, text: "hi", ...choice } });
			expect(t.dispatchService.admitInvestigationJob).toHaveBeenCalledTimes(2);
			for (const call of t.dispatchService.admitInvestigationJob.mock.calls)
				expect(call[1]).toMatchObject(choice);
			expect(t.harnessService.ensureReady).toHaveBeenCalledWith("claude-code", "opus[1m]", null);
		});

		it.each(["investigate", "chat"] as const)("gates and enqueues the selected agent instance: %s", async (action) => {
			const t = make({ ready: true });
			const agentInstance = "c12345678901234567890123";
			await t.handlers[action]({ input: { id: mockIncident.id, text: "hi", harness: "claude-code", model: "opus[1m]", agentInstance } });
			expect(t.harnessService.ensureReady).toHaveBeenCalledWith("claude-code", "opus[1m]", agentInstance);
			expect(t.dispatchService.admitInvestigationJob).toHaveBeenCalledWith(tx, expect.objectContaining({ agentInstance }));
		});

		it.each(["investigate", "chat"] as const)("refuses a missing agent instance without enqueuing: %s", async (action) => {
			const t = make({ ready: true });
			const agentInstance = "c12345678901234567890123";
			const message = `Agent instance ${agentInstance} does not exist. Choose another agent in Settings → Agents.`;
			t.harnessService.ensureReady.mockRejectedValueOnce(new HarnessSettingsError(message));
			const thrown = await t.handlers[action]({ input: { id: mockIncident.id, text: "hi", harness: "claude-code", model: "opus[1m]", agentInstance } }).catch((err: unknown) => err);
			expect(thrown).toBeInstanceOf(ORPCError);
			expect(thrown).toMatchObject({ code: "PRECONDITION_FAILED", message });
			expect(t.harnessService.ensureReady).toHaveBeenCalledWith("claude-code", "opus[1m]", agentInstance);
			expect(t.dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
		});
	});

	it("refuses with PRECONDITION_FAILED when no harness is on PATH: status UNCHANGED and no job enqueued", async () => {
		const incidentsService = {
			findById: vi.fn().mockResolvedValue(mockIncident),
			update: vi.fn().mockResolvedValue({}),
		};
		const investigationsService = {
			startOrGet: startOrGetFake("inv-456"),
		};
		const dispatchService = {
			admitInvestigationJob: vi.fn().mockResolvedValue("job-789"),
			startAdmitted: vi.fn(),
		};
		const integrationsService = {
			getIntegrationsForService: vi.fn().mockResolvedValue([]),
		};
		const harnessService = {
			ensureReady: vi.fn().mockResolvedValue({ ready: true }),
			resolveSelection: vi.fn().mockResolvedValue({
				runnable: false,
				failure: "no-harness",
				reason:
					"No coding agent found on PATH. Install one: OpenCode: curl -fsSL https://opencode.ai/install | bash.",
			} satisfies HarnessSelection),
		};

		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			integrationsService as unknown as IntegrationsService,
			harnessService as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);

		let thrown: unknown;
		try {
			await handlers.investigate({
				input: { id: "123e4567-e89b-12d3-a456-426614174000" },
			});
		} catch (err) {
			thrown = err;
		}

		// 1. Returns typed refusal
		expect(thrown).toBeInstanceOf(ORPCError);
		const orpcErr = thrown as ORPCError<"PRECONDITION_FAILED", { failure: string; reason: string; harness?: string }>;
		expect(orpcErr.code).toBe("PRECONDITION_FAILED");
		expect(orpcErr.status).toBe(412);
		expect(orpcErr.data).toEqual({
			failure: "no-harness",
			reason:
				"No coding agent found on PATH. Install one: OpenCode: curl -fsSL https://opencode.ai/install | bash.",
			harness: undefined,
		});

		// 2. Incident status is UNCHANGED
		expect(incidentsService.update).not.toHaveBeenCalled();

		// 3. No job was enqueued and no investigation was created
		expect(dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
		expect(dispatchService.startAdmitted).not.toHaveBeenCalled();
		expect(investigationsService.startOrGet).not.toHaveBeenCalled();
	});

	it("refuses with PRECONDITION_FAILED on a pinned-but-missing harness: status UNCHANGED and no job enqueued", async () => {
		const incidentsService = {
			findById: vi.fn().mockResolvedValue(mockIncident),
			update: vi.fn().mockResolvedValue({}),
		};
		const investigationsService = {
			startOrGet: startOrGetFake("inv-456"),
		};
		const dispatchService = {
			admitInvestigationJob: vi.fn().mockResolvedValue("job-789"),
			startAdmitted: vi.fn(),
		};
		const integrationsService = {
			getIntegrationsForService: vi.fn().mockResolvedValue([]),
		};
		const harnessService = {
			ensureReady: vi.fn().mockResolvedValue({ ready: true }),
			resolveSelection: vi.fn().mockResolvedValue({
				runnable: false,
				failure: "pinned-harness-missing",
				harness: "grok",
				reason:
					'PRISMALENS_HARNESS="grok" but Grok Build is not installed. Install: npm i -g @xai-official/grok (or the installer at x.ai/cli)',
			} satisfies HarnessSelection),
		};

		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			integrationsService as unknown as IntegrationsService,
			harnessService as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);

		let thrown: unknown;
		try {
			await handlers.investigate({
				input: { id: "123e4567-e89b-12d3-a456-426614174000" },
			});
		} catch (err) {
			thrown = err;
		}

		expect(thrown).toBeInstanceOf(ORPCError);
		const orpcErr = thrown as ORPCError<"PRECONDITION_FAILED", { failure: string; reason: string; harness?: string }>;
		expect(orpcErr.code).toBe("PRECONDITION_FAILED");
		expect(orpcErr.status).toBe(412);
		expect(orpcErr.data.failure).toBe("pinned-harness-missing");
		expect(orpcErr.data.harness).toBe("grok");

		expect(incidentsService.update).not.toHaveBeenCalled();
		expect(dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
		expect(dispatchService.startAdmitted).not.toHaveBeenCalled();
		expect(investigationsService.startOrGet).not.toHaveBeenCalled();
	});

	it("refuses with PRECONDITION_FAILED on an invalid PRISMALENS_HARNESS pin: status UNCHANGED and no job enqueued", async () => {
		const incidentsService = {
			findById: vi.fn().mockResolvedValue(mockIncident),
			update: vi.fn().mockResolvedValue({}),
		};
		const investigationsService = {
			startOrGet: startOrGetFake("inv-456"),
		};
		const dispatchService = {
			admitInvestigationJob: vi.fn().mockResolvedValue("job-789"),
			startAdmitted: vi.fn(),
		};
		const integrationsService = {
			getIntegrationsForService: vi.fn().mockResolvedValue([]),
		};
		const harnessService = {
			ensureReady: vi.fn().mockResolvedValue({ ready: true }),
			resolveSelection: vi.fn().mockResolvedValue({
				runnable: false,
				failure: "invalid-env-harness",
				reason:
					'PRISMALENS_HARNESS="bogus" is not a known harness (opencode, claude-code, codex, cursor, antigravity, copilot, grok, local)',
			} satisfies HarnessSelection),
		};

		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			investigationsService as unknown as InvestigationsService,
			dispatchService as unknown as DispatchService,
			integrationsService as unknown as IntegrationsService,
			harnessService as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);

		let thrown: unknown;
		try {
			await handlers.investigate({
				input: { id: "123e4567-e89b-12d3-a456-426614174000" },
			});
		} catch (err) {
			thrown = err;
		}

		expect(thrown).toBeInstanceOf(ORPCError);
		const orpcErr = thrown as ORPCError<"PRECONDITION_FAILED", { failure: string; reason: string; harness?: string }>;
		expect(orpcErr.code).toBe("PRECONDITION_FAILED");
		expect(orpcErr.status).toBe(412);
		expect(orpcErr.data.failure).toBe("invalid-env-harness");
		expect(orpcErr.data.harness).toBeUndefined();

		expect(incidentsService.update).not.toHaveBeenCalled();
		expect(dispatchService.admitInvestigationJob).not.toHaveBeenCalled();
		expect(dispatchService.startAdmitted).not.toHaveBeenCalled();
		expect(investigationsService.startOrGet).not.toHaveBeenCalled();
	});

	it("throws NOT_FOUND when incident does not exist", async () => {
		const incidentsService = {
			findById: vi.fn().mockResolvedValue(null),
			update: vi.fn().mockResolvedValue({}),
		};
		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			{} as unknown as InvestigationsService,
			{} as unknown as DispatchService,
			{} as unknown as IntegrationsService,
			{} as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);

		let thrown: unknown;
		try {
			await handlers.investigate({
				input: { id: "non-existent-id" },
			});
		} catch (err) {
			thrown = err;
		}

		expect(thrown).toBeInstanceOf(ORPCError);
		const orpcErr = thrown as ORPCError<"NOT_FOUND", unknown>;
		expect(orpcErr.code).toBe("NOT_FOUND");
		expect(orpcErr.status).toBe(404);
	});

	// Task #532: serializeIncidentWithRelations previously spread `incident.service`,
	// leaking `tenantId`, `discoveryMetadata`, and any raw Prisma columns.
	it("never leaks tenantId, discoveryMetadata, or extra database columns on incident.service via get handler", async () => {
		const incidentsService = {
			findDetail(id: string) { return this.findById(id); },
			findById: vi.fn().mockResolvedValue({
				id: "123e4567-e89b-12d3-a456-426614174000",
				number: 1,
				title: "Storm Incident",
				severity: "critical",
				status: "triggered",
				priority: "p1",
				triggeredAt: new Date("2026-07-31T10:00:00Z"),
				createdAt: new Date("2026-07-31T10:00:00Z"),
				updatedAt: new Date("2026-07-31T10:00:00Z"),
				alertCount: 0,
				service: {
					id: "22222222-2222-4222-8222-222222222222",
					name: "checkout-service",
					displayName: "Checkout Service",
					description: "Processes checkout transactions",
					type: "service",
					tier: "tier_1",
					team: "payments",
					slackChannel: "#payments-alerts",
					tags: JSON.stringify(["tier1", "pci"]),
					metadata: JSON.stringify({ repo: "org/checkout" }),
					createdAt: new Date("2026-07-31T10:00:00Z"),
					updatedAt: new Date("2026-07-31T10:00:00Z"),
					// Internal / unwhitelisted columns
					tenantId: "tenant-secret-service-456",
					discoveryMetadata: JSON.stringify({ autoDiscovered: true }),
					internalSecret: "do-not-leak-service-secret",
				},
			}),
			update: vi.fn().mockResolvedValue({}),
		};

		const controller = new IncidentsController(
			incidentsService as any,
			{} as any,
			{} as any,
			{} as any,
			{} as unknown as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);

		const handlers = getHandlers(controller);
		const result = await handlers.get({
			input: { id: "123e4567-e89b-12d3-a456-426614174000" },
		});

		expect(result.service).toBeDefined();
		expect(result.service).not.toHaveProperty("tenantId");
		expect(result.service).not.toHaveProperty("discoveryMetadata");
		expect(result.service).not.toHaveProperty("internalSecret");
		expect(Object.keys(result.service!).sort()).toEqual(
			[
				"createdAt",
				"description",
				"displayName",
				"id",
				"metadata",
				"name",
				"slackChannel",
				"tags",
				"team",
				"tier",
				"type",
				"updatedAt",
			].sort(),
		);
	});
});

describe("IncidentsController - one-step Resolve (R1a)", () => {
	const id = "123e4567-e89b-12d3-a456-426614174000";
	const base = {
		id,
		number: 1,
		title: "Pool exhausted",
		severity: "high",
		priority: "p2",
		triggeredAt: new Date("2026-10-02T17:00:00Z"),
		createdAt: new Date("2026-10-02T17:00:00Z"),
		updatedAt: new Date("2026-10-02T17:00:00Z"),
		alertCount: 1,
	};
	function handlersFor(status: string) {
		const incidentsService = {
			findById: vi.fn().mockResolvedValue({ ...base, status }),
			update: vi.fn().mockResolvedValue({ ...base, status }),
			close: vi.fn().mockResolvedValue({ ...base, status: "closed" }),
		};
		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			{} as InvestigationsService,
			{} as DispatchService,
			{} as IntegrationsService,
			{} as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);
		const procedures = controller.incidents() as unknown as Record<
			string,
			{ "~orpc": { handler: (a: { input: unknown }) => Promise<unknown> } }
		>;
		return {
			incidentsService,
			call: (name: string, input: Record<string, unknown>) =>
				procedures[name]["~orpc"].handler({ input: { id, ...input } }),
		};
	}

	it("links a service only to an incident with none, refusing a replacement (#1020, review of #1031)", async () => {
		const svc = "223e4567-e89b-12d3-a456-426614174000";
		const taken = handlersFor("triggered");
		Object.assign(taken.incidentsService, {
			linkService: vi.fn().mockResolvedValue("taken"),
		});
		await expect(
			taken.call("update", { serviceId: svc }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(taken.incidentsService.update).not.toHaveBeenCalled();
		const ok = handlersFor("triggered");
		const link = vi.fn().mockResolvedValue("linked");
		Object.assign(ok.incidentsService, { linkService: link });
		await ok.call("update", { serviceId: svc, title: "Pool" });
		expect(link).toHaveBeenCalledWith(id, svc);
		expect(ok.incidentsService.update).toHaveBeenCalledWith(id, {
			title: "Pool",
		});
	});

	it("takes a new service link back when the rest of the same update fails (#1020, review of #1040)", async () => {
		const svc = "223e4567-e89b-12d3-a456-426614174000";
		const failing = handlersFor("triggered");
		const unlink = vi.fn().mockResolvedValue(undefined);
		const link = vi.fn().mockResolvedValue("linked");
		Object.assign(failing.incidentsService, {
			linkService: link,
			unlinkService: unlink,
		});
		failing.incidentsService.update.mockRejectedValueOnce(new Error("relation"));
		await expect(failing.call("update", { serviceId: svc, assignedToId: svc })).rejects.toThrow("relation");
		expect(unlink).toHaveBeenCalledWith(id, svc);
		unlink.mockClear();
		failing.incidentsService.update.mockResolvedValueOnce(null);
		await expect(failing.call("update", { serviceId: svc, title: "Pool" })).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(unlink).toHaveBeenCalledWith(id, svc);
		unlink.mockClear();
		// A link another request made, or the incident already had, is never taken away.
		link.mockResolvedValue("same");
		failing.incidentsService.update.mockRejectedValueOnce(new Error("relation"));
		await expect(failing.call("update", { serviceId: svc, title: "Pool" })).rejects.toThrow("relation");
		failing.incidentsService.update.mockResolvedValueOnce(null);
		await expect(failing.call("update", { serviceId: svc, title: "Pool" })).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(unlink).not.toHaveBeenCalled();
	});

	it("keeps a service link a second request relied on when the first request's update fails (#1020, review of #1040)", async () => {
		const svc = "223e4567-e89b-12d3-a456-426614174000";
		const h = handlersFor("triggered");
		let linkedTo: string | null = null;
		let failFirst: () => void = () => {};
		Object.assign(h.incidentsService, {
			linkService: vi.fn(async (_id: string, s: string) => {
				if (linkedTo === null) {
					linkedTo = s;
					return "linked";
				}
				return linkedTo === s ? "same" : "taken";
			}),
			unlinkService: vi.fn(async (_id: string, s: string) => {
				if (linkedTo === s) linkedTo = null;
			}),
		});
		h.incidentsService.update
			.mockImplementationOnce(
				() =>
					new Promise((_, reject) => {
						failFirst = () => reject(new Error("relation"));
					}),
			)
			.mockResolvedValueOnce({ ...base, status: "triggered" });
		const first = h.call("update", { serviceId: svc, title: "A" });
		const second = h.call("update", { serviceId: svc, title: "B" });
		await vi.advanceTimersByTimeAsync(0);
		failFirst();
		await expect(first).rejects.toThrow("relation");
		await expect(second).resolves.toBeDefined();
		expect(linkedTo).toBe(svc);
	});

	it("resolves from Triggered, Acknowledged and Alerts cleared, never twice", async () => {
		for (const status of ["triggered", "investigating", "resolved"]) {
			const { call, incidentsService } = handlersFor(status);
			await call("close", {});
			expect(incidentsService.close).toHaveBeenCalledTimes(1);
		}
		const { call } = handlersFor("closed");
		await expect(call("close", {})).rejects.toMatchObject({ code: "CONFLICT" });
	});

	it("takes an edited cause on a Resolved incident and refuses anything else but Reopen", async () => {
		const ok = handlersFor("closed");
		await ok.call("update", { actualCause: "the pool" });
		expect(ok.incidentsService.update).toHaveBeenCalledWith(id, {
			actualCause: "the pool",
		});
		const refused = handlersFor("closed");
		await expect(
			refused.call("update", { customerImpact: "checkout down" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			refused.call("update", { status: "resolved" }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		const reopen = handlersFor("closed");
		await reopen.call("update", { status: "investigating" });
		expect(reopen.incidentsService.update).toHaveBeenCalledWith(id, {
			status: "investigating",
		});
	});
});

describe("IncidentsController - merge (#673 w37)", () => {
	const id = "123e4567-e89b-12d3-a456-426614174000";
	const targetId = "223e4567-e89b-12d3-a456-426614174000";
	const row = {
		id,
		number: 9,
		title: "Orders 500s",
		severity: "high",
		priority: "p2",
		status: "closed",
		mergedIntoId: targetId,
		triggeredAt: new Date("2026-10-08T07:00:00Z"),
		createdAt: new Date("2026-10-08T07:00:00Z"),
		updatedAt: new Date("2026-10-08T07:00:00Z"),
		alertCount: 0,
	};
	function call(
		name: string,
		input: Record<string, unknown>,
		merge?: unknown,
	) {
		const incidentsService = {
			findById: vi.fn().mockResolvedValue(row),
			update: vi.fn(),
			merge: vi.fn().mockResolvedValue(merge),
		};
		const controller = new IncidentsController(
			incidentsService as unknown as IncidentsService,
			{} as InvestigationsService,
			{} as DispatchService,
			{} as IntegrationsService,
			{} as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);
		const procedures = controller.incidents() as unknown as Record<
			string,
			{
				"~orpc": {
					handler: (a: { input: unknown; context?: unknown }) => Promise<unknown>;
				};
			}
		>;
		return {
			incidentsService,
			result: procedures[name]["~orpc"].handler({
				input: { id, ...input },
				context: { request: operateRequest },
			}),
		};
	}

	it("returns the target after a merge", async () => {
		const { result, incidentsService } = call(
			"merge",
			{ targetId },
			{ ok: true, moved: 2, target: { ...row, id: targetId, number: 4, status: "triggered", mergedIntoId: null } },
		);
		await expect(result).resolves.toMatchObject({ id: targetId, number: 4 });
		expect(incidentsService.merge).toHaveBeenCalledWith(id, targetId);
	});

	it.each([
		["same-incident", "BAD_REQUEST"],
		["target-missing", "NOT_FOUND"],
		["target-not-open", "CONFLICT"],
		["source-run-live", "CONFLICT"],
	])("answers %s with %s and the reason", async (reason, code) => {
		const { result } = call("merge", { targetId }, { ok: false, reason, message: "why" });
		await expect(result).rejects.toMatchObject({ code, message: "why" });
	});

	it("refuses Reopen and a new run on a merged incident", async () => {
		const reopen = call("update", { status: "investigating" });
		await expect(reopen.result).rejects.toMatchObject({ code: "CONFLICT" });
		expect(reopen.incidentsService.update).not.toHaveBeenCalled();
		await expect(call("investigate", {}).result).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await expect(call("chat", { text: "hi" }).result).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});
});

describe("IncidentsController - runs as threads (#673)", () => {
	it("the incident carries each run's kind, title, mode and whether it left a report", () => {
		const controller = new IncidentsController(
			{} as IncidentsService,
			{} as InvestigationsService,
			{} as DispatchService,
			{} as IntegrationsService,
			{} as HarnessService,
			{} as never,
			{ consume: async () => "none" } as never,
			{ compose: async () => undefined, cite: async () => undefined } as never,
		);
		const at = new Date("2026-10-07T10:00:00Z");
		const out = (
			controller as unknown as {
				serializeIncidentWithRelations: (i: unknown) => {
					investigations?: Array<Record<string, unknown>>;
				};
			}
		).serializeIncidentWithRelations({
			id: "123e4567-e89b-12d3-a456-426614174000",
			status: "triggered",
			triggeredAt: at,
			createdAt: at,
			updatedAt: at,
			investigations: [
				{ id: "chat", status: "completed", kind: "chat", title: "Is it full?", agentMode: "plan", hasReport: false, startedAt: at, createdAt: at, completedAt: at },
				{ id: "old", status: "completed", createdAt: at, completedAt: at },
				{ id: "lvl", status: "completed", accessLevel: "auto", createdAt: at, completedAt: at },
				// Outside the enum (a rollback, an older build): null, not a failed list (#809).
				{ id: "odd", status: "completed", accessLevel: "yolo", createdAt: at, completedAt: at },
			],
		});
		expect(out.investigations?.[2]).toMatchObject({ accessLevel: "auto" });
		expect(out.investigations?.[3]).toMatchObject({ accessLevel: null });
		expect(out.investigations?.[0]).toMatchObject({
			kind: "chat",
			title: "Is it full?",
			agentMode: "plan",
			hasReport: false,
			startedAt: at.toISOString(),
		});
		expect(out.investigations?.[1]).toMatchObject({ kind: "report", title: null });
	});
});
