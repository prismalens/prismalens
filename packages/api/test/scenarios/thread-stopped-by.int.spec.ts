// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Who a stopped thread says stopped it: the app or thread whose tool did, or nobody named when it was
 * the user. Real SQLite, routes and gateway; dispatch is paused, so no agent runs and a queued turn waits.
 */
import { randomUUID } from "node:crypto";
import type { StoppedBy, ThreadStatusInfo } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { executeTool } from "@prismalens/integrations/harness";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DispatchService } from "../../src/infrastructure/dispatch/dispatch.service.js";
import type { InvestigationsService } from "../../src/modules/investigations/investigations.service.js";
import type { ThreadCaller } from "../../src/modules/thread-tools/caller.js";
import type { ThreadTools } from "../../src/modules/thread-tools/thread-tools.service.js";
import type { ThreadStatusService } from "../../src/modules/threads/thread-status.service.js";
import type { OutsideCallers } from "../../src/modules/tool-clients/outside-callers.service.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 20_000 }); // a stop waits up to 5 s for a slow turn; 3x the slowest (#1154)

const pl = new ScenarioApp();
const { project, thread, call } = threadKit(pl);
const NOW = new Date();

let shared: string;
let dispatch: DispatchService;
let investigations: InvestigationsService;
let statuses: ThreadStatusService;
let tools: ThreadTools;
let callers: OutsideCallers;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
	const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
	const { InvestigationsService } = await import("../../src/modules/investigations/investigations.service.js");
	const { ThreadStatusService } = await import("../../src/modules/threads/thread-status.service.js");
	const { ThreadTools } = await import("../../src/modules/thread-tools/thread-tools.service.js");
	const { OutsideCallers } = await import("../../src/modules/tool-clients/outside-callers.service.js");
	dispatch = pl.resolve<DispatchService>(DispatchService) as DispatchService;
	investigations = pl.resolve<InvestigationsService>(InvestigationsService) as InvestigationsService;
	statuses = pl.resolve<ThreadStatusService>(ThreadStatusService) as ThreadStatusService;
	tools = pl.resolve<ThreadTools>(ThreadTools) as ThreadTools;
	callers = pl.resolve<OutsideCallers>(OutsideCallers) as OutsideCallers;
}, 120_000);

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
const info = async (id: string): Promise<ThreadStatusInfo | undefined> =>
	(await statuses.byIds([id])).statuses[id];

async function app(name = "Claude Code") {
	const signInId = randomUUID();
	const made = await (await pl.prisma()).toolClient.create({
		data: { name, claimedName: name, kind: "claude-code", address: "local", scope: "work", level: "full-access", signInId, allowedAt: NOW },
	});
	const caller = callers.of({ clientId: made.id, signInId } as never, "http://localhost:3000");
	return { id: made.id, by: { by: "app", id: made.id, name } satisfies StoppedBy, caller };
}
async function stops(caller: ThreadCaller, id: string): Promise<string> {
	const tool = tools.outside(caller).find((t) => t.name === "pl_thread_stop");
	return (
		await executeTool(tool as never, { requestId: randomUUID(), threads: [id] }, { runId: "", signal: new AbortController().signal })
	).output;
}
const personStops = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });

/** A first run an agent has: nobody hears its cancel, as its process is gone. */
async function running(title: string, data: Record<string, unknown> = {}): Promise<string> {
	const id = await thread(title, { repositoryId: shared, status: "running", ...data });
	await (await pl.prisma()).job.create({
		data: { investigationId: id, status: "running", claimedAt: NOW, payload: JSON.stringify({ investigationId: id, turn: { id: `turn-${id}` } }) },
	});
	return id;
}
/** A finished chat whose next message waits in the queue. */
async function followUp(title: string, data: Record<string, unknown> = {}): Promise<string> {
	const id = await thread(title, {
		completedAt: NOW,
		acpSessionId: "s1",
		workspace: JSON.stringify({ layout: "folder", cwd: pl.workspace, repos: [] }),
		...data,
	});
	await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "go on" } });
	expect((await row(id)).status).toBe("pending");
	return id;
}
const errorsOf = async (id: string) =>
	(await (await pl.prisma()).investigationEvent.findMany({ where: { investigationId: id }, orderBy: { seq: "asc" } }))
		.map((e) => JSON.parse(e.event) as { kind: string; message?: string; stoppedBy?: StoppedBy })
		.filter((e) => e.kind === "error")
		.map(({ message, stoppedBy }) => ({ message, stoppedBy }));

describe("a thread an app stops", () => {
	it("names the app on a first run", async () => {
		const claude = await app();
		const id = await running("First run");
		expect(await stops(claude.caller, id)).toContain("1 stopped.");
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
		expect(await errorsOf(id)).toEqual([{ message: "investigation cancelled", stoppedBy: claude.by }]);
	});

	it("names the app on a first run still in the queue", async () => {
		const claude = await app();
		const id = await thread("Queued", { status: "pending" });
		await (await pl.prisma()).job.create({
			data: { investigationId: id, status: "pending", payload: JSON.stringify({ investigationId: id }) },
		});
		expect(await stops(claude.caller, id)).toContain("1 stopped.");
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
		expect(await errorsOf(id)).toEqual([{ message: "investigation cancelled", stoppedBy: claude.by }]);
	});

	it("names the app on a queued follow-up, and in the conversation's own line for it", async () => {
		const claude = await app();
		const id = await followUp("Follow-up");
		expect(await stops(claude.caller, id)).toContain("1 stopped.");
		expect((await row(id)).status).toBe("completed");
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
		expect(await errorsOf(id)).toEqual([{ message: "Stopped before the follow-up started.", stoppedBy: claude.by }]);
	});

	it("names the app on a follow-up its agent had, whose run is gone", async () => {
		const claude = await app();
		const id = await followUp("Taken");
		await (await pl.prisma()).job.update({ where: { investigationId: id }, data: { status: "running", claimedAt: NOW } });
		await (await pl.prisma()).investigation.update({ where: { id }, data: { status: "running" } });
		expect(await stops(claude.caller, id)).toContain("1 stopped.");
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
		expect(await errorsOf(id)).toEqual([{ message: "Stopped; no run held the follow-up.", stoppedBy: claude.by }]);
	});

	it("names the app on the end a run that heard the stop writes, and on no other error", async () => {
		const claude = await app();
		const id = await running("Heard");
		vi.spyOn(dispatch, "requestCancel").mockResolvedValue(1);
		await stops(claude.caller, id);
		const error = (seq: number, message: string) =>
			({ kind: "error", runId: id, branchId: "run", path: [], ts: NOW.toISOString(), seq, message }) as never;
		await investigations.appendEvents(id, [error(0, "the tool failed"), error(1, "investigation cancelled")]);
		expect(await errorsOf(id)).toEqual([
			{ message: "the tool failed", stoppedBy: undefined },
			{ message: "investigation cancelled", stoppedBy: claude.by },
		]);
	});

	it("keeps the name it had then, and says when the user has removed the app", async () => {
		const claude = await app();
		const id = await running("Removed");
		await stops(claude.caller, id);
		await (await pl.prisma()).toolClient.update({ where: { id: claude.id }, data: { name: "Renamed", removedAt: NOW } });
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: { ...claude.by, gone: true } });
	});
});

describe("the first stop names who did it", () => {
	const heard = () => vi.spyOn(dispatch, "requestCancel").mockResolvedValue(1);

	it("the user, then an app: the user", async () => {
		const claude = await app();
		const id = await running("User first");
		heard();
		await personStops(id);
		await stops(claude.caller, id);
		await investigations.cancelPending(id);
		expect(await info(id)).toEqual({ status: "stopped" });
	});

	it("an app, then the user: the app", async () => {
		const claude = await app();
		const id = await running("App first");
		heard();
		await stops(claude.caller, id);
		await personStops(id);
		await investigations.cancelPending(id);
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
	});
});

describe("a later turn is not the app's", () => {
	it("stopped by an app, then messaged and stopped by the user: the user", async () => {
		const claude = await app();
		const id = await followUp("Messaged again");
		await stops(claude.caller, id);
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "and again" } });
		expect((await row(id)).stoppedBy).toBeNull();
		await personStops(id);
		expect(await info(id)).toEqual({ status: "stopped" });
		expect(await errorsOf(id)).toEqual([
			{ message: "Stopped before the follow-up started.", stoppedBy: claude.by },
			{ message: "Stopped before the follow-up started.", stoppedBy: undefined },
		]);
	});

	it("stopped by an app as its turn was cut, then resumed and stopped by the user: the user", async () => {
		const claude = await app();
		const id = await followUp("Resumed");
		const { payload } = await (await pl.prisma()).job.findUniqueOrThrow({ where: { investigationId: id } });
		await stops(claude.caller, id);
		await (await pl.prisma()).investigation.update({
			where: { id },
			data: { status: "failed", endReason: "interrupted", lastTurnOutcome: null, cutTurnId: "cut-1", cutCause: "restart" },
		});
		const data = { ...JSON.parse(payload), turn: { id: "cut-1" } };
		expect(
			await (dispatch as unknown as { rearmHeld: (...a: unknown[]) => Promise<boolean> }).rearmHeld(id, "answer", data, NOW, { cut: "cut-1" }),
		).toBe(true);
		expect((await row(id)).stoppedBy).toBeNull();
		await personStops(id);
		expect((await info(id))?.stoppedBy).toBeUndefined();
	});
});

describe("a new turn that never ran leaves the thread as the app stopped it", () => {
	const stoppedThenMessaged = async (title: string) => {
		const claude = await app();
		const id = await followUp(title, { status: "cancelled", stoppedBy: JSON.stringify(claude.by) });
		expect((await row(id)).stoppedBy).toBeNull();
		return { claude, id };
	};

	it("refused: the app", async () => {
		const { claude, id } = await stoppedThenMessaged("Refused");
		await dispatch.restoreFollowUp(id, "PrismaLens restarted.", "error");
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
		expect(await errorsOf(id)).toEqual([{ message: "PrismaLens restarted.", stoppedBy: undefined }]);
	});

	it("taken back from the queue: the app", async () => {
		const { claude, id } = await stoppedThenMessaged("Taken back");
		expect(await dispatch.withdrawQueued(id, "The app was disconnected.")).toBe(true);
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
	});

	it("its resume refused after a restart: the app", async () => {
		const { claude, id } = await stoppedThenMessaged("Resume refused");
		const { payload } = await (await pl.prisma()).job.findUniqueOrThrow({ where: { investigationId: id } });
		const { resume } = JSON.parse(payload);
		await (dispatch as unknown as { refuseRecovery: (...a: unknown[]) => Promise<void> }).refuseRecovery(id, resume, "it is gone.", payload);
		expect(await row(id)).toMatchObject({ status: "cancelled", stoppedBy: JSON.stringify(claude.by) });
	});

	it("refused after another app asked it to stop: the newer app", async () => {
		const { id } = await stoppedThenMessaged("Newer stop");
		const codex = await app("Codex");
		await investigations.markStopRequested(id, codex.by);
		await dispatch.restoreFollowUp(id, "PrismaLens restarted.", "error");
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: codex.by });
	});

	it("refused after the user asked it to stop: the user", async () => {
		const { id } = await stoppedThenMessaged("User's newer stop");
		await investigations.markStopRequested(id);
		await dispatch.restoreFollowUp(id, "PrismaLens restarted.", "error");
		expect(await info(id)).toEqual({ status: "stopped" });
	});

	it("ended by its own run before the agent had it: the app", async () => {
		const { claude, id } = await stoppedThenMessaged("Never delivered");
		const { payload } = await (await pl.prisma()).job.findUniqueOrThrow({ where: { investigationId: id } });
		const { followUpEnd } = await import("../../src/infrastructure/dispatch/investigation-run.js");
		const end = followUpEnd(false, JSON.parse(payload).resume.restore, "error", "it could not start");
		expect(await investigations.settleFollowUp(id, end.row, { stopped: false })).toBe(true);
		expect(await info(id)).toEqual({ status: "stopped", stoppedBy: claude.by });
	});

	it("stopped by the user: the user", async () => {
		const { id } = await stoppedThenMessaged("Stopped again");
		await personStops(id);
		expect(await info(id)).toEqual({ status: "stopped" });
	});
});

describe("a thread another thread's agent stops", () => {
	const agentStops = (from: string, id: string) =>
		call(from, "pl_thread_stop", { requestId: randomUUID(), threads: [id] });

	it("names that thread by the title it had, and says when it is deleted", async () => {
		const me = await running("Release prep", { accessLevel: "full-access" });
		const other = await running("Other");
		expect((await agentStops(me, other)).text).toContain("1 stopped.");
		const by = { by: "thread", id: me, title: "Release prep" };
		expect(await info(other)).toEqual({ status: "stopped", stoppedBy: by });
		await (await pl.prisma()).investigation.delete({ where: { id: me } });
		expect(await info(other)).toEqual({ status: "stopped", stoppedBy: { ...by, gone: true } });
	});

	it("has no title to give when that thread has none", async () => {
		const me = await thread(null, { repositoryId: shared, status: "running", accessLevel: "full-access" });
		const other = await running("Other");
		await agentStops(me, other);
		expect((await info(other))?.stoppedBy).toEqual({ by: "thread", id: me, title: null });
	});
});
