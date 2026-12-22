// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { type CanonicalEvent, type MessageOrigin, THREAD_DESCENDANTS_MAX } from "@prismalens/contracts";
import type { OutgoingMessage } from "@prismalens/engine";
import { isFailure, type ToolOutcome } from "@prismalens/integrations/harness";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AsksPort } from "../asks/asks.contract.js";

vi.setConfig({ testTimeout: 15_000 }); // the 201-row descendants seed is the slowest

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-promote-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { PendingActionsService } = await import("../thread-tree/pending-actions.service.js");
const { ThreadTreeService } = await import("../thread-tree/thread-tree.service.js");
const { TreeIo } = await import("../thread-tree/tree-io.service.js");
const { TreeSettings } = await import("../thread-tree/tree-settings.service.js");
const { actionReason } = await import("./threads.service.js");

let prisma: InstanceType<typeof PrismaService>;

/** What the run side did: messages to live runs, reopened sessions, stops. */
const sent: { id: string; text: string; origin: MessageOrigin; mode: string }[] = [];
const resumed: { id: string; text: string; origin: MessageOrigin }[] = [];
let live = new Set<string>();

const dispatch = {
	sendMessage: vi.fn((id: string, { text, origin }: OutgoingMessage, mode: string) => {
		if (!live.has(id)) return null;
		sent.push({ id, text, origin, mode });
		return "queued";
	}),
	resumeInvestigation: vi.fn(async (id: string, { text, origin }: OutgoingMessage) => {
		resumed.push({ id, text, origin });
		await prisma.investigation.update({ where: { id }, data: { status: "pending" } });
		return true;
	}),
	cancelPendingJob: vi.fn(async () => true),
	requestCancel: vi.fn(async () => 1),
	cancelOrphanedRun: vi.fn(async () => true),
};

const investigations = {
	lastEventSeq: async (id: string) =>
		(await prisma.investigationEvent.aggregate({ where: { investigationId: id }, _max: { seq: true } }))._max.seq ?? -1,
	appendEvents: async (id: string, events: CanonicalEvent[]) => {
		for (const e of events)
			await prisma.investigationEvent.create({
				data: { investigationId: id, seq: e.seq, branchId: e.branchId, event: JSON.stringify(e) },
			});
		return { inserted: events.length, duplicates: 0 };
	},
	cancelPending: vi.fn(async (id: string) =>
		prisma.investigation.update({ where: { id }, data: { status: "cancelled", completedAt: new Date() } }),
	),
	markStopRequested: vi.fn(async () => {}),
	onEventsAppended: vi.fn(),
};

/** Stores events as the run's record does, telling the tree as InvestigationsService would. */
async function append(id: string, bodies: Record<string, unknown>[]) {
	let seq = (await investigations.lastEventSeq(id)) + 1;
	const added = bodies.map((b) => ({ runId: id, branchId: "run", path: [], ts: new Date().toISOString(), seq: seq++, ...b }) as unknown as CanonicalEvent);
	await investigations.appendEvents(id, added);
	for (const [listener] of investigations.onEventsAppended.mock.calls.slice(-1)) await listener(id, added);
}

/** ThreadsService.start as far as starting sees it: one row, marked with who started it. */
const starts: { input: Record<string, unknown>; tree: Record<string, unknown>; pinned?: string }[] = [];
const threads = {
	start: vi.fn(async (input: Record<string, unknown>, tree: { parentId: string; rootId: string | null; role: string | null; depth: number; title: string; actionId: string; at?: (r: { url: string }) => string | undefined }) => {
		starts.push({ input, tree, pinned: tree.at?.({ url: "repo-url" }) });
		const subject = input.subject as { kind: string; repositoryId?: string; serviceId?: string };
		const row = await prisma.investigation.create({
			data: {
				status: "pending",
				kind: "chat",
				title: tree.title,
				triggerReason: actionReason(tree.actionId),
				parentId: tree.parentId,
				rootId: tree.rootId,
				role: tree.role,
				depth: tree.depth,
				accessLevel: (input.accessLevel as string) ?? null,
				...(subject.kind === "service" ? { serviceId: subject.serviceId } : {}),
				...(subject.kind === "project" ? { repositoryId: subject.repositoryId } : {}),
			},
		});
		return { investigationId: row.id, jobId: "j", queued: true };
	}),
};

const relay = { isActive: () => false, emit: vi.fn() };
let actions: InstanceType<typeof PendingActionsService>;
let tree: InstanceType<typeof ThreadTreeService>;
let settings: InstanceType<typeof TreeSettings>;

/** No test here opens an ask: the gate runs under "allow". */
const asks = {
	open: async () => {
		throw new Error("no ask expected");
	},
	pending: async () => [],
	get: async () => null,
	onClosed: () => () => {},
} as unknown as AsksPort;

function build() {
	settings = new TreeSettings(prisma);
	const io = new TreeIo(prisma, dispatch as never, investigations as never, relay as never);
	actions = new PendingActionsService(prisma, settings, io, asks);
	tree = new ThreadTreeService(prisma, threads as never, dispatch as never, investigations as never, settings, actions, io);
}

/** The start tool, keyed by where the caller's chain began, as the gateway calls it. */
async function start(callerId: string, title = "Check the db") {
	const links = await tree.links(callerId);
	const args = {
		title,
		brief: "Find why the db pool is exhausted; return the cause.",
		workspace: { kind: "same_project_fresh" },
		requestId: randomUUID(),
	};
	return actions.gate({ callerId, rootId: links?.chainId ?? callerId, tool: "pl_thread_start", args, requestId: args.requestId });
}

const value = (o: ToolOutcome) => {
	if (isFailure(o)) throw new Error(`failed: ${JSON.stringify(o.failure)}`);
	return o.value as Record<string, unknown>;
};
const startedId = async (callerId: string, title?: string) => value(await start(callerId, title)).id as string;
const refusal = (o: ToolOutcome) => (isFailure(o) ? o.failure : null);

const caps = (children: number, perTree: number) =>
	settings.set({ agentsStartThreads: "allow", children, perTree, turnsPerDay: 200 });

async function thread(data: Record<string, unknown> = {}) {
	return prisma.investigation.create({ data: { status: "running", kind: "chat", title: "root", accessLevel: "auto", ...data } });
}

/** What "Show in my threads" stores on the row. */
const promote = (id: string) => prisma.investigation.update({ where: { id }, data: { promotedAt: new Date() } });

const stop = (id: string, data: Record<string, unknown>) =>
	prisma.investigation.update({ where: { id }, data: { completedAt: new Date(), ...data } });

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import("@prismalens/database/migrator");
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
});

afterAll(async () => {
	await prisma?.$disconnect();
	rmSync(env.root, { recursive: true, force: true });
});

beforeEach(async () => {
	for (const m of ["threadMessage", "pendingAction", "subagentSession", "investigationEvent", "setting"] as const)
		await (prisma[m] as unknown as { deleteMany: () => Promise<unknown> }).deleteMany();
	await prisma.investigation.updateMany({ data: { parentId: null } });
	await prisma.investigation.deleteMany();
	sent.length = 0;
	resumed.length = 0;
	starts.length = 0;
	live = new Set();
	vi.clearAllMocks();
	build();
});

describe("a promoted thread and the thread that started it", () => {
	it("does not count in its starter's running cap for pl_thread_start", async () => {
		await caps(1, 10);
		const root = await thread();
		const first = await startedId(root.id);
		expect(refusal(await start(root.id))).toMatchObject({
			error: "limit_reached",
			message: "This thread already has 1 running threads it started, the cap.",
		});

		await promote(first);

		expect(value(await start(root.id)).status).toBe("started");
		expect(await prisma.investigation.count({ where: { parentId: root.id } })).toBe(2);
	});

	it("does not count in the total running cap for pl_thread_start", async () => {
		await caps(4, 2);
		const root = await thread();
		const other = await thread({ title: "other" });
		const first = await startedId(root.id);
		await startedId(root.id);
		expect(refusal(await start(other.id))).toMatchObject({
			error: "limit_reached",
			message: "Agents already have 2 threads running, the cap.",
		});

		await promote(first);

		expect(value(await start(other.id)).status).toBe("started");
	});

	it("queues no stop notice for its starter when it fails or is cancelled", async () => {
		await caps(4, 10);
		const root = await thread({ status: "completed" });
		const failed = await startedId(root.id, "failed one");
		const cancelled = await startedId(root.id, "cancelled one");
		const kept = await startedId(root.id, "kept one");
		await promote(failed);
		await promote(cancelled);
		await stop(failed, { status: "failed", error: "boom" });
		await stop(cancelled, { status: "cancelled", stopRequestedAt: new Date() });
		await stop(kept, { status: "failed", error: "boom" });

		await tree.tick();

		const notices = await prisma.threadMessage.findMany({ where: { type: "notice" }, select: { fromId: true, toId: true } });
		expect(notices).toEqual([{ fromId: kept, toId: root.id }]);
		expect(resumed.map((r) => r.id)).toEqual([root.id]);
	});

	it("is left out of the starter's \"Threads you started, changed\" line", async () => {
		await caps(4, 10);
		const root = await thread();
		const mine = await startedId(root.id, "promoted one");
		const kept = await startedId(root.id, "kept one");
		await promote(mine);
		await prisma.investigation.updateMany({ where: { id: { in: [mine, kept] } }, data: { status: "running" } });

		expect(await tree.statusLine(root.id)).toBe(`Threads you started, changed: kept one (/threads/${kept}) working.`);
	});

	it("gives a thread its own agent starts depth 1 and the same rootId, where a normal child's gets depth 2", async () => {
		await caps(4, 10);
		const root = await thread();
		const mine = await startedId(root.id, "promoted one");
		const kept = await startedId(root.id, "kept one");
		await promote(mine);

		const under = await startedId(mine);
		const below = await startedId(kept);

		const pick = (id: string) => prisma.investigation.findUniqueOrThrow({ where: { id }, select: { parentId: true, rootId: true, depth: true } });
		expect(await pick(under)).toEqual({ parentId: mine, rootId: root.id, depth: 1 });
		expect(await pick(below)).toEqual({ parentId: kept, rootId: root.id, depth: 2 });
	});
});

const said = (id: string, seq: number, text: string, path: string[] = []) =>
	prisma.investigationEvent.create({
		data: {
			investigationId: id,
			seq,
			branchId: "run",
			event: JSON.stringify({ kind: "agent_step", runId: id, branchId: "run", path, label: null, seq, ts: new Date().toISOString(), text, toolCalls: [] }),
		},
	});

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

describe("GET /threads/{id}/links", () => {
	it("marks the promoted thread's link in `started` as promoted, and no other", async () => {
		const root = await thread();
		const mine = await thread({ parentId: root.id, rootId: root.id, depth: 1, createdAt: at(1), promotedAt: at(5) });
		const kept = await thread({ parentId: root.id, rootId: root.id, depth: 1, createdAt: at(2) });

		const links = await tree.links(root.id);

		expect(links?.started.map((l) => [l.id, l.promoted ?? false])).toEqual([
			[mine.id, true],
			[kept.id, false],
		]);
	});

	it("lists every thread below the started ones, not the started ones, oldest first, each with its parentId", async () => {
		const root = await thread();
		const a = await thread({ parentId: root.id, createdAt: at(1) });
		const b = await thread({ parentId: root.id, createdAt: at(2) });
		const deep = await thread({ parentId: a.id, createdAt: at(3) });
		const other = await thread({ parentId: b.id, createdAt: at(4) });
		const deeper = await thread({ parentId: deep.id, createdAt: at(5) });

		const links = await tree.links(root.id);

		expect(links?.descendants?.map((l) => [l.id, l.parentId])).toEqual([
			[deep.id, a.id],
			[other.id, b.id],
			[deeper.id, deep.id],
		]);
		expect(links?.started.map((l) => l.id)).toEqual([a.id, b.id]);
	});

	it("lists at most 200 descendants, the oldest ones", async () => {
		const root = await thread();
		const child = await thread({ parentId: root.id, createdAt: at(0) });
		const ids = Array.from({ length: THREAD_DESCENDANTS_MAX + 1 }, () => randomUUID());
		await prisma.investigation.createMany({
			data: ids.map((id, i) => ({ id, status: "completed", kind: "chat", title: `t${i}`, parentId: child.id, createdAt: at(i + 1) })),
		});

		const links = await tree.links(root.id);

		expect(THREAD_DESCENDANTS_MAX).toBe(200);
		expect(links?.descendants?.map((l) => l.id)).toEqual(ids.slice(0, 200));
	});

	it("carries the agent's latest sentence as lastText on started and descendant links, null with none", async () => {
		const root = await thread();
		const talking = await thread({ parentId: root.id, createdAt: at(1) });
		const silent = await thread({ parentId: root.id, createdAt: at(2) });
		const deep = await thread({ parentId: talking.id, createdAt: at(3) });
		const quiet = await thread({ parentId: silent.id, createdAt: at(4) });
		await said(talking.id, 0, "Reading the pool config.");
		await said(talking.id, 1, "The pool holds ten connections.");
		await said(deep.id, 0, "Ten are busy.");

		const links = await tree.links(root.id);

		expect(links?.started.map((l) => [l.id, l.lastText])).toEqual([
			[talking.id, "The pool holds ten connections."],
			[silent.id, null],
		]);
		expect(links?.descendants?.map((l) => [l.id, l.lastText])).toEqual([
			[deep.id, "Ten are busy."],
			[quiet.id, null],
		]);
	});

	it("says each sub-agent takes no messages", async () => {
		const root = await thread();
		await prisma.subagentSession.createMany({
			data: [
				{ investigationId: root.id, sessionId: "one", title: "One", task: "t", state: "running", startedAt: at(1) },
				{ investigationId: root.id, sessionId: "two", title: "Two", task: "t", state: "completed", startedAt: at(2) },
			],
		});

		const links = await tree.links(root.id);

		expect(links?.subagents?.map((s) => [s.sessionId, s.takesMessages])).toEqual([
			["one", false],
			["two", false],
		]);
	});
});
