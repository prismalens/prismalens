// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeTree } from "@prismalens/config";
import { describe, expect, it, vi } from "vitest";
import { PreRunDetailSchema, PreRunSummarySchema } from "@prismalens/contracts/schemas";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import type { SettingsService } from "../../core/settings/settings.service.js";
import type { OverlayService } from "../overlay/overlay.service.js";
import type { TimelineService } from "../timeline/timeline.service.js";
import type { InternalInvestigationResultDto } from "./dto/index.js";
import { InvestigationsService, preRunDetailOf } from "./investigations.service.js";

function serviceWith(kind = "report", stopRequestedAt: Date | null = null) {
	// The guarded write honours the WHERE the way SQLite would (#673 w59).
	const refuses = (where: { stopRequestedAt?: null }) =>
		"stopRequestedAt" in where && stopRequestedAt !== null;
	const tx = {
		investigation: {
			count: vi.fn(async () => 0),
			updateMany: vi.fn(async ({ where }: { where: { stopRequestedAt?: null } }) => ({
				count: refuses(where) ? 0 : 1,
			})),
		},
		recommendation: { createMany: vi.fn() },
		timelineEntry: { create: vi.fn() },
		pushOutbox: { create: vi.fn() },
		incident: { update: vi.fn(), updateMany: vi.fn() },
	};
	const prisma = {
		investigation: {
			findUnique: vi.fn(async () => ({
				incidentId: "inc-1",
				status: "running",
				kind,
			})),
			findMany: vi.fn(async () => []),
			count: vi.fn(async () => 0),
			updateMany: vi.fn(async ({ where }: { where: { stopRequestedAt?: null } }) => ({
				count: refuses(where) ? 0 : 1,
			})),
		},
		$transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
			fn(tx),
		),
	};
	const overlay = { computeOverlay: vi.fn(async () => undefined) };
	const service = new InvestigationsService(
		prisma as unknown as PrismaService,
		{ create: vi.fn() } as unknown as TimelineService,
		overlay as unknown as OverlayService,
		{} as SettingsService,
		{} as never,
	);
	vi.spyOn(service, "findById").mockResolvedValue(null);
	return { service, tx, prisma, overlay };
}

describe("writeResultWithRelations", () => {
	it.each(["completed", "failed"] as const)(
		"a %s run leaves the incident's status alone (#673 w20)",
		async (status) => {
			const { service, tx } = serviceWith();

			await service.writeResultWithRelations("inv-1", {
				incidentId: "inc-1",
				status,
				rootCause: "a bad deploy",
			} as InternalInvestigationResultDto);

			expect(tx.investigation.updateMany).toHaveBeenCalled();
			expect(tx.incident.update).not.toHaveBeenCalled();
			expect(tx.incident.updateMany).not.toHaveBeenCalled();
		},
	);
});

describe("a stop asked for wins every terminal write (#673 w59, OBJ-010 a)", () => {
	it("the status write skips once stopRequestedAt is set and says so", async () => {
		const { service, prisma, tx } = serviceWith("report", new Date());
		const findUnique = vi.mocked(prisma.investigation.findUnique);
		findUnique.mockClear();

		expect(
			await service.updateStatusInternal("inv-1", "failed", undefined, "boom"),
		).toBeNull();
		// A failure owes a push, so it writes in a transaction (#859); a refused one owes none.
		expect(tx.pushOutbox.create).not.toHaveBeenCalled();
		expect(tx.investigation.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					stopRequestedAt: null,
					NOT: { status: "cancelled" },
				}),
				data: expect.objectContaining({ liveTurn: null, stopRequestedAt: null }),
			}),
		);
		expect(findUnique).not.toHaveBeenCalled();
	});

	it("a cancelled write is never refused by the stop guard", async () => {
		const { service, prisma } = serviceWith("report", new Date());

		await service.updateStatusInternal("inv-1", "cancelled", undefined, "Investigation cancelled");

		const [[args]] = vi.mocked(prisma.investigation.updateMany).mock.calls as unknown as [
			[{ where: Record<string, unknown> }],
		];
		expect(args.where).not.toHaveProperty("stopRequestedAt");
	});

	it("the result write skips: no recommendations, no timeline entry, no overlay, and null back", async () => {
		const { service, tx, overlay } = serviceWith("report", new Date());

		const written = await service.writeResultWithRelations("inv-1", {
			incidentId: "inc-1",
			status: "completed",
			summary: "s",
			report: { summary: "s" },
			recommendations: [{ title: "raise the pool" }],
		} as unknown as InternalInvestigationResultDto);

		expect(written).toBeNull();
		expect(tx.investigation.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ stopRequestedAt: null, report: null }),
			}),
		);
		expect(tx.recommendation.createMany).not.toHaveBeenCalled();
		expect(tx.timelineEntry.create).not.toHaveBeenCalled();
		expect(overlay.computeOverlay).not.toHaveBeenCalled();
	});
});

describe("runs as threads (#673)", () => {
	it("a chat that completes with no report says Chat ended and computes no overlay", async () => {
		const { service, tx, overlay } = serviceWith("chat");

		await service.writeResultWithRelations("inv-1", {
			incidentId: "inc-1",
			status: "completed",
		} as InternalInvestigationResultDto);

		expect(tx.investigation.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ status: "completed", report: null }),
			}),
		);
		expect(tx.timelineEntry.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ title: "Chat ended" }),
		});
		expect(overlay.computeOverlay).not.toHaveBeenCalled();
	});

	it("lists only the incident's runs when asked for one incident", async () => {
		const { service, prisma } = serviceWith();

		await service.findAll({ incidentId: "inc-9", limit: 10, offset: 0 });

		expect(prisma.investigation.findMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: { incidentId: "inc-9" } }),
		);
		expect(prisma.investigation.count).toHaveBeenCalledWith({
			where: { incidentId: "inc-9" },
		});
	});
});

describe("preRunDetailOf (#848 C16a)", () => {
	it("returns null for null, undefined or unparsable JSON", () => {
		expect(preRunDetailOf(null)).toBeNull();
		expect(preRunDetailOf(undefined)).toBeNull();
		expect(preRunDetailOf("")).toBeNull();
		expect(preRunDetailOf("invalid json")).toBeNull();
		expect(preRunDetailOf(JSON.stringify({ notASnapshot: true }))).toBeNull();
	});

	it("returns the snapshot without excerpts or file contents", () => {
		const rawSnapshot = JSON.stringify({
			fetchedAt: "2026-10-24T10:00:00.000Z",
			window: { start: "2026-10-24T09:00:00.000Z", end: "2026-10-24T10:00:00.000Z" },
			sources: [
				{
					kind: "prometheus",
					label: "prom",
					from: "set",
					status: "found",
					detail: "2 alerts",
					file: "telemetry-prometheus-1.json",
					excerpt: "secret data excerpt that should be dropped",
				},
			],
			notConfigured: [],
			runbooks: [
				{
					title: "rb",
					service: "checkout",
					path: "runbooks/checkout.md",
					origin: "repo",
				},
			],
			checkoutsSkipped: [],
			files: [
				{
					name: "telemetry-prometheus-1.json",
					about: "prom: 2 alerts",
					text: "full file content that should be dropped",
				},
			],
		});

		const detail = preRunDetailOf(rawSnapshot);
		expect(detail?.state).toBe("ready");
		const summary = detail?.state === "ready" ? detail : null;
		expect(PreRunSummarySchema.safeParse(summary).success).toBe(true);
		expect(PreRunDetailSchema.safeParse(detail).success).toBe(true);
		expect(summary?.sources[0]).toEqual({
			kind: "prometheus",
			label: "prom",
			from: "set",
			status: "found",
			detail: "2 alerts",
			file: "telemetry-prometheus-1.json",
		});
		expect((summary?.sources[0] as Record<string, unknown>).excerpt).toBeUndefined();
		expect(summary?.files).toEqual([
			{
				name: "telemetry-prometheus-1.json",
				about: "prom: 2 alerts",
			},
		]);
		expect((summary?.files[0] as Record<string, unknown>).text).toBeUndefined();
	});

	it("returns a not-saved marker itself with saveError and valid schema", () => {
		const marker = {
			state: "not-saved" as const,
			fetchedAt: "2026-10-24T10:00:00.000Z",
			window: { start: "2026-10-24T09:00:00.000Z", end: "2026-10-24T10:00:00.000Z" },
			sources: [
				{
					kind: "prometheus" as const,
					label: "prom",
					from: "set" as const,
					status: "found" as const,
					detail: "2 alerts",
					file: "telemetry-prometheus-1.json",
				},
			],
			notConfigured: [],
			runbooks: [],
			checkoutsSkipped: [],
			files: [{ name: "telemetry-prometheus-1.json", about: "prom: 2 alerts" }],
			saveError: "the database write failed",
		};
		const detail = preRunDetailOf(JSON.stringify(marker));
		expect(detail).toEqual(marker);
		expect(detail?.state).toBe("not-saved");
		if (detail?.state === "not-saved") {
			expect(detail.saveError).toBe("the database write failed");
		}
		expect(PreRunDetailSchema.safeParse(detail).success).toBe(true);
	});

	it("returns an unavailable marker with state unavailable and reason", () => {
		const marker = {
			state: "unavailable" as const,
			reason: "no stored snapshot for this run",
		};
		const detail = preRunDetailOf(JSON.stringify(marker));
		expect(detail).toEqual({
			state: "unavailable",
			reason: "no stored snapshot for this run",
		});
		expect(PreRunDetailSchema.safeParse(detail).success).toBe(true);
	});

	it("returns null for state ready or bogus markers", () => {
		expect(preRunDetailOf(JSON.stringify({ state: "ready", files: [], sources: [] }))).toBeNull();
		expect(preRunDetailOf(JSON.stringify({ state: "bogus" }))).toBeNull();
	});
});

describe("admission per subject (#1020)", () => {
	function admitting(live: unknown) {
		const tx = {
			investigation: {
				findFirst: vi.fn(async () => live),
				create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "new", ...data })),
			},
		};
		const prisma = {
			$transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
		};
		const timeline = { create: vi.fn() };
		const settings = {
			isResetting: () => false,
			resetGeneration: () => 0,
			resetSince: () => false,
		};
		const service = new InvestigationsService(
			prisma as unknown as PrismaService,
			timeline as unknown as TimelineService,
			{} as OverlayService,
			settings as unknown as SettingsService,
			{} as never,
		);
		return { service, tx, timeline };
	}

	it("two project threads on one project never collide: no live lookup, a new run each time", async () => {
		const { service, tx } = admitting({ id: "busy" });

		const a = await service.startOrGet({ incidentId: null, repositoryId: "repo-1", kind: "chat" });

		expect(a.created).toBe(true);
		expect(tx.investigation.findFirst).not.toHaveBeenCalled();
		expect(tx.investigation.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ incidentId: null, repositoryId: "repo-1", kind: "chat", liveTurn: "answer" }),
		});
	});

	it("runs onCreate inside the create's transaction, and a throw there leaves no run behind", async () => {
		const { service, tx, timeline } = admitting(null);
		const onCreate = vi.fn(async () => {});
		await service.startOrGet({ incidentId: null, repositoryId: "repo-1", kind: "chat", onCreate });
		expect(onCreate).toHaveBeenCalledWith(tx, "new");

		const failing = admitting(null);
		await expect(
			failing.service.startOrGet({
				incidentId: null,
				kind: "chat",
				onCreate: async () => {
					throw new Error("claimed elsewhere");
				},
			}),
		).rejects.toThrow(/claimed elsewhere/);
		expect(failing.timeline.create).not.toHaveBeenCalled();
		expect(timeline.create).toHaveBeenCalled();
	});

	it("an incident still admits one live run", async () => {
		const { service, tx } = admitting({ id: "busy" });

		const got = await service.startOrGet({ incidentId: "inc-1", kind: "chat" });

		expect(got).toEqual({ investigation: { id: "busy" }, created: false });
		expect(tx.investigation.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ incidentId: "inc-1" }) }),
		);
		expect(tx.investigation.create).not.toHaveBeenCalled();
	});
});

describe("subagentEvents (#1176 D16)", () => {
	it("filters by lane (path includes sessionId) and respects its cap", async () => {
		const { service, prisma } = serviceWith();
		const validRunId = "11111111-1111-4111-8111-111111111111";
		const sessionId = "sub-123";
		const otherSessionId = "other-456";

		// Create mock events: matching lane, non-matching lane, invalid json, non-matching kind
		const rows = [
			{
				event: JSON.stringify({
					kind: "agent_step",
					runId: validRunId,
					branchId: "run",
					path: [sessionId],
					seq: 1,
					label: null,
					ts: "2026-11-18T00:00:01.000Z",
					text: "step in lane",
					toolCalls: [],
				}),
			},
			{
				event: JSON.stringify({
					kind: "agent_step",
					runId: validRunId,
					branchId: "run",
					path: [otherSessionId],
					seq: 2,
					label: null,
					ts: "2026-11-18T00:00:02.000Z",
					text: "step in other lane",
					toolCalls: [],
				}),
			},
			{
				event: "invalid-json",
			},
			{
				event: JSON.stringify({
					kind: "tool_result",
					runId: validRunId,
					branchId: "run",
					path: [sessionId, "nested"],
					seq: 3,
					label: null,
					ts: "2026-11-18T00:00:03.000Z",
					result: {
						name: "bash",
						toolCallId: "c1",
						source: "ls",
						ok: true,
						error: null,
						preview: "ok",
					},
				}),
			},
		];

		(prisma as any).investigationEvent = {
			findMany: vi.fn(async () => rows),
		};

		const res = await service.subagentEvents(validRunId, sessionId);
		expect(res.capped).toBe(false);
		expect(res.events).toHaveLength(2);
		expect(res.events[0]?.kind).toBe("agent_step");
		expect(res.events[1]?.kind).toBe("tool_result");

		// Test cap: generate SUBAGENT_EVENTS_MAX + 5 events
		const manyRows = Array.from({ length: 2005 }, (_, i) => ({
			event: JSON.stringify({
				kind: "agent_step",
				runId: validRunId,
				branchId: "run",
				path: [sessionId],
				seq: i + 1,
				label: null,
				ts: "2026-11-18T00:00:01.000Z",
				text: `step ${i}`,
				toolCalls: [],
			}),
		}));

		(prisma as any).investigationEvent.findMany.mockResolvedValueOnce(manyRows);
		const cappedRes = await service.subagentEvents(validRunId, sessionId);
		expect(cappedRes.capped).toBe(true);
		expect(cappedRes.events).toHaveLength(2000);
	});
});

describe("delete (#1487)", () => {
	function threadFolders(id: string) {
		return [homeTree.dataRuns(id), join(homeTree.snapshots(), id)];
	}
	const present = (id: string) => threadFolders(id).map((folder) => existsSync(join(folder, "x")));
	type Tables = { threads: Set<string>; deliveries: Set<string> };
	type Write = (tables: Tables) => void;

	/** Queries are lazy, as Prisma's are: only a committed transaction changes the tables. */
	function deleting(ids: string[], commitFails = false) {
		for (const folder of ids.flatMap(threadFolders)) {
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, "x"), "x");
		}
		const rows: Tables = { threads: new Set(ids), deliveries: new Set(ids) };
		const filesAtCommit: boolean[][] = [];
		const prisma = {
			prDelivery: {
				deleteMany:
					({ where }: { where: { investigationId: string } }): Write =>
					(tables) => {
						tables.deliveries.delete(where.investigationId);
					},
			},
			investigation: {
				delete:
					({ where }: { where: { id: string } }): Write =>
					(tables) => {
						if (!tables.threads.delete(where.id)) throw new Error("Record to delete does not exist");
					},
			},
			$transaction: async (writes: Write[]) => {
				const draft = { threads: new Set(rows.threads), deliveries: new Set(rows.deliveries) };
				for (const write of writes) write(draft);
				filesAtCommit.push(...ids.map(present));
				if (commitFails) throw new Error("database is locked");
				Object.assign(rows, draft);
			},
		};
		const service = new InvestigationsService(
			prisma as unknown as PrismaService,
			{} as TimelineService,
			{} as OverlayService,
			{} as SettingsService,
			{} as never,
		);
		return { service, rows, filesAtCommit };
	}
	const stored = (rows: Tables) => ({ threads: [...rows.threads], deliveries: [...rows.deliveries] });

	it("deletes the asked thread's rows and no other's, and removes its files only after the commit", async () => {
		const { service, rows, filesAtCommit } = deleting(["gone", "other"]);

		expect(await service.delete("gone")).toBe(true);

		expect(stored(rows)).toEqual({ threads: ["other"], deliveries: ["other"] });
		expect(filesAtCommit).toEqual([[true, true], [true, true]]);
		expect(threadFolders("gone").map((folder) => existsSync(folder))).toEqual([false, false]);
		expect(present("other")).toEqual([true, true]);
	});

	it("keeps the rows and the files when the commit fails", async () => {
		const { service, rows } = deleting(["stays"], true);

		expect(await service.delete("stays")).toBe(false);

		expect(stored(rows)).toEqual({ threads: ["stays"], deliveries: ["stays"] });
		expect(present("stays")).toEqual([true, true]);
	});
});
