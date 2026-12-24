// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Turns of a connected app that PrismaLens would continue by itself: after the agent's exit, a usage limit and a restart. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./support/scenario-app.js";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { receiptAt, writeReceipt } from "../../src/infrastructure/dispatch/harness-receipt.js";
import { runDirFor } from "../../src/infrastructure/dispatch/investigation-run.js";
import { ThreadTreeService } from "../../src/modules/thread-tree/thread-tree.service.js";
import {
	admission,
	type Caller,
	caller,
	queuedTurn,
	resolved,
	sendAs,
	startAs,
	threadOf,
} from "../../src/modules/tool-clients/__fixtures__/admission.js";
import { prisma } from "../../src/modules/tool-clients/__fixtures__/outside-apps.js";
import {
	closeOwnerApp,
	disconnect,
	pl,
} from "../../src/modules/tool-clients/__fixtures__/owner.js";
import { LIMIT_RESET_NOTE } from "../../src/modules/wakes/session.js";
import {
	bootWithAgent,
	completed,
	dispatching,
	ended,
	heldAtTool,
	personsThread,
	promptsWith,
	restart,
	row,
	say,
	threadView,
} from "./support/outside-turns.js";
import { eventually } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

let apps = 0;
const newApp = () => caller({}, `App ${apps++}`);

beforeAll(bootWithAgent, 90_000);
afterAll(closeOwnerApp);
afterEach(async () => {
	vi.restoreAllMocks();
	await dispatching(true);
});

const EXITED = "Your agent process exited at ";
const EXITS = "fake-session:exit-when-released";
const LIMITED = "fake-session:limit-no-time";
/** Its first turn ends; one that says it "reaches its limit" stops there. */
const LIMITED_LATER = "fake-session:limit-when-asked";
const NOT_ASKED =
	"Not resumed: a connected app asked for this, and the agent may already have acted on it.";

/** The time a wrongly started continuation would take to reach the agent. */
const settle = () => new Promise((r) => setTimeout(r, 2_000));

const standing = async (id: string) => {
	const now = await row(id);
	const { status, endReason, error, liveTurn, cutTurnId, cutCause } = now;
	const { settledAt, teardownAt, endedNote } = now;
	return {
		...{ status, endReason, error, liveTurn, cutTurnId, cutCause },
		...{ settledAt, teardownAt, endedNote },
	};
};

const resume = (id: string, turnId: string | undefined) =>
	pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId });

const retryNow = (id: string) =>
	pl.fetchAs("POST", `${threadPath(id)}/retry-now`, {});

const eventsOf = async (id: string) =>
	(
		await prisma.investigationEvent.findMany({
			where: { investigationId: id },
			orderBy: { seq: "asc" },
		})
	).map((e) => JSON.parse(e.event) as Record<string, unknown>);

/** Lets the held agent of `words` exit, and waits until its turn is cut. */
async function exitAgent(id: string, words: string) {
	await heldAtTool(id, words);
	releaseRun(words, pl.fakeState);
	return eventually(
		() => row(id),
		(r) => r.status === "failed" && r.cutCause === "agent_exit",
		`the exit to cut ${id}`,
		40_000,
	);
}

/** Waits for a turn to stop at its limit and answers when its wake is due. */
async function limitedUntil(id: string): Promise<Date> {
	const stopped = await eventually(
		() =>
			pl.api<{ session: { limit?: { nextAttemptAt?: string } } }>(
				threadPath(id),
			),
		(t) => !!t.session.limit?.nextAttemptAt,
		`${id} to stop at its limit`,
		40_000,
	);
	expect(await row(id)).toMatchObject({ endReason: "limited", liveTurn: null });
	return new Date(
		Date.parse(stopped.session.limit?.nextAttemptAt as string) + 1_000,
	);
}

const wakesAt = async (due: Date) => (await pl.sessions()).process(due);

const limitWakes = async (id: string) =>
	(
		await prisma.threadWake.findMany({
			where: { investigationId: id, kind: "limit" },
			orderBy: { createdAt: "asc" },
		})
	).map((w) => w.state);

/** An app's start that is stopped at its limit, with when its wake is due. */
async function limitedStart(app: Caller, words: string) {
	const id = threadOf(await startAs(app, { text: `${words} ${LIMITED}` }));
	return { id, due: await limitedUntil(id) };
}

const continuationQueued = (id: string) =>
	eventually(
		() => queuedTurn(id),
		(q) => q !== null,
		`a continuation of ${id} to be queued`,
		40_000,
	);

describe("the agent of an app's turn exits mid-turn", () => {
	it("isn't continued once the app is disconnected: the turn stays cut, and the person's Resume goes on with it", async () => {
		const gone = await newApp();
		const words = "exit-gone";
		const id = threadOf(await startAs(gone, { text: `${words} ${EXITS}` }));
		await heldAtTool(id, words);
		expect((await disconnect(gone.clientId)).status).toBe(200);
		const { cutTurnId } = await exitAgent(id, words);
		expect(cutTurnId).toEqual(expect.any(String));
		await settle();
		expect(await row(id)).toMatchObject({
			status: "failed",
			liveTurn: null,
			cutTurnId,
			cutCause: "agent_exit",
		});
		expect(await queuedTurn(id)).toBeNull();
		expect(promptsWith(words)).toHaveLength(1);

		const turnId = (await threadView(id)).cut?.turnId;
		expect(turnId).toBe(cutTurnId);
		expect((await resume(id, turnId)).status).toBe(200);
		await completed(id);
		expect(promptsWith(words)).toHaveLength(2);
		expect(promptsWith(words)[1]).toContain(EXITED);
	});

	it.each([
		{
			who: "a connected app's",
			words: "exit-still-in",
			begin: async (text: string) => threadOf(await startAs(await newApp(), { text })),
		},
		{
			who: "the person's",
			words: "exit-person",
			begin: (text: string) => pl.startChat(text, "auto"),
		},
	])("continues $who turn once, with the warning", async ({ words, begin }) => {
		const id = await begin(`${words} ${EXITS}`);
		await heldAtTool(id, words);
		releaseRun(words, pl.fakeState);
		// Failed for a moment between the exit and its continuation.
		await eventually(
			() => row(id),
			(r) => r.status === "completed" && r.liveTurn === null,
			`the continued turn of ${id} to end`,
			40_000,
		);
		const prompts = promptsWith(words);
		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toContain(EXITED);
	});
});

describe("an app's turn stopped at a usage limit", () => {
	it("sends the agent nothing when its wake comes due after Disconnect: that wake is over, and the thread says so and not that it resumed", async () => {
		const gone = await newApp();
		const { id, due } = await limitedStart(gone, "limit-gone");
		expect((await disconnect(gone.clientId)).status).toBe(200);
		const before = await standing(id);
		expect(await limitWakes(id)).toEqual(["pending"]);
		await wakesAt(due);
		expect(await limitWakes(id)).toEqual(["skipped"]);
		// Were it retried, a pass a day on would find it again.
		await wakesAt(new Date(due.getTime() + 25 * 60 * 60_000));
		await settle();
		expect(await limitWakes(id)).toEqual(["skipped"]);
		expect(await queuedTurn(id)).toBeNull();
		expect(await standing(id)).toEqual(before);
		expect(promptsWith("limit-gone")).toHaveLength(1);
		const events = await eventsOf(id);
		expect(events.filter((e) => e.kind === "resumed")).toEqual([]);
		expect(events.at(-1)).toMatchObject({
			kind: "resume_scheduled",
			at: null,
			wakeKind: "limit",
			gaveUp: true,
		});
	});

	it("offers the person Retry now once that wake is over, which asks the turn once more", async () => {
		const gone = await newApp();
		const { id, due } = await limitedStart(gone, "limit-over");
		expect((await disconnect(gone.clientId)).status).toBe(200);
		await wakesAt(due);
		expect(await limitWakes(id)).toEqual(["skipped"]);
		const { session } = await pl.api<{
			session: { limit?: { gaveUp?: boolean } };
		}>(threadPath(id));
		expect(session.limit?.gaveUp).toBe(true);
		expect((await retryNow(id)).status).toBe(202);
		await completed(id);
		await settle();
		expect(promptsWith("limit-over")).toHaveLength(2);
	});

	it("resumes for an app still connected", async () => {
		const { id, due } = await limitedStart(await newApp(), "limit-still-in");
		await wakesAt(due);
		await completed(id);
		expect(await limitWakes(id)).toEqual(["done"]);
		const prompts = promptsWith("limit-still-in");
		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toContain(LIMIT_RESET_NOTE);
	});

	it("counts its queued continuation as the app's running turn, which Disconnect takes back without the cut and settling from before the app wrote", async () => {
		const gone = await newApp();
		const id = await personsThread(`limit-before ${LIMITED_LATER}`);
		// A stop keeps the record of the turn's agent, which here has exited. The ended turn first drops its own.
		const dir = runDirFor(id);
		await eventually(async () => receiptAt(dir), (r) => r === "missing", "the turn's own record to go", 10_000);
		mkdirSync(dir, { recursive: true });
		writeReceipt(dir, spawnSync(process.execPath, ["-e", ""]).pid);
		const at = new Date();
		await prisma.investigation.update({
			where: { id },
			data: {
				status: "failed",
				endReason: "interrupted",
				error: "Not resumed: Resume after a restart is off in Settings.",
				cutTurnId: randomUUID(),
				cutCause: "restart",
				settledAt: at,
				updatedAt: at,
				teardownAt: new Date("2099-01-01T00:00:00.000Z"),
			},
		});
		threadOf(
			await sendAs(gone, id, { text: "limit-queued reaches its limit", reopen: true }),
		);
		const due = await limitedUntil(id);
		const before = await standing(id);
		expect(before).toMatchObject({ endReason: "limited", cutTurnId: null });
		expect(await admission().running(gone.clientId)).toEqual([]);

		await dispatching(false);
		await wakesAt(due);
		expect((await queuedTurn(id))?.resume?.text).toContain(LIMIT_RESET_NOTE);
		expect(await admission().running(gone.clientId)).toEqual([id]);
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect(await queuedTurn(id)).toBeNull();
		expect(await admission().running(gone.clientId)).toEqual([]);
		expect(await standing(id)).toEqual(before);
		await dispatching(true);
		await pl.tick();
		await settle();
		expect(promptsWith("limit-queued")).toHaveLength(1);
	});

	it("goes on when the person presses Retry now after Disconnect", async () => {
		const gone = await newApp();
		const { id } = await limitedStart(gone, "limit-retry");
		expect((await disconnect(gone.clientId)).status).toBe(200);
		await dispatching(false);
		expect((await retryNow(id)).status).toBe(202);
		// As the next start does: the person's turn is not the app's to lose.
		await admission().cancelQueued();
		expect(await queuedTurn(id)).not.toBeNull();
		await dispatching(true);
		await pl.tick();
		await completed(id);
		expect(promptsWith("limit-retry")).toHaveLength(2);
	});

	it("leaves the person's own turn in that app's thread to resume after its limit", async () => {
		const gone = await newApp();
		const id = threadOf(
			await startAs(gone, { text: `limit-later ${LIMITED_LATER}` }),
		);
		await completed(id);
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect((await say(id, "limit-person reaches its limit")).status).toBe(202);
		await wakesAt(await limitedUntil(id));
		await ended(id);
		await eventually(
			async () => promptsWith("limit-person reaches its limit").length,
			(n) => n === 2,
			"the person's turn to resume",
			40_000,
		);
		expect(promptsWith("limit-person reaches its limit")[1]).toContain(LIMIT_RESET_NOTE);
	});
});

describe("messages of threads that waited while the person's thread was at its limit", () => {
	it("go out with its resume, but not one that would take an app's words above its limit", async () => {
		const id = await personsThread(`waited ${LIMITED_LATER}`);
		expect((await say(id, "waited reaches its limit")).status).toBe(202);
		const due = await limitedUntil(id);
		// Only the resume may carry them: the pass that delivers messages by itself is held off.
		vi.spyOn(resolved<ThreadTreeService>(ThreadTreeService), "drain").mockResolvedValue(undefined);
		const { clientId } = await newApp();
		const from = async (title: string, toolClientId: string | null) =>
			(
				await prisma.investigation.create({
					data: { kind: "chat", status: "completed", title, accessLevel: "auto", toolClientId },
				})
			).id;
		const [apps, persons] = [await from("apps", clientId), await from("persons", null)];
		await prisma.threadMessage.createMany({
			data: [
				{ rootId: apps, fromId: apps, toId: id, type: "message", text: "waited-app-words", requestId: "w1" },
				{ rootId: persons, fromId: persons, toId: id, type: "message", text: "waited-person-words", requestId: "w2" },
			],
		});
		await prisma.investigation.update({ where: { id }, data: { accessLevel: "full-access" } });
		await wakesAt(due);
		await ended(id);
		await eventually(
			async () => promptsWith("waited-person-words").length,
			(n) => n === 1,
			"the ordinary message to go out",
			40_000,
		);
		expect(promptsWith("waited-app-words")).toEqual([]);
		const states = await prisma.threadMessage.findMany({ where: { toId: id }, orderBy: { requestId: "asc" } });
		expect(states.map((m) => m.state)).toEqual(["queued", "delivered"]);
	});
});

describe("an app's automatic continuation still queued when PrismaLens stops", () => {
	it("isn't asked at the next start after its agent's exit: the thread shows the cut and why", async () => {
		const words = "stop-exit";
		const id = threadOf(
			await startAs(await newApp(), { text: `${words} ${EXITS}` }),
		);
		await heldAtTool(id, words);
		await dispatching(false);
		releaseRun(words, pl.fakeState);
		await continuationQueued(id);
		await restart({ pauseDispatch: false });
		const left = await ended(id);
		await settle();
		expect(promptsWith(words)).toHaveLength(1);
		expect([left.status, left.endReason, left.error]).toEqual([
			"failed",
			"interrupted",
			NOT_ASKED,
		]);
		expect(left.cutTurnId).toEqual(expect.any(String));
		expect((await threadView(id)).cut?.turnId).toBe(left.cutTurnId);
	});

	it("is asked once at the next start after a usage limit, which had ended the turn before it", async () => {
		const { id, due } = await limitedStart(await newApp(), "stop-limit");
		await dispatching(false);
		await wakesAt(due);
		await continuationQueued(id);
		await restart({ pauseDispatch: false });
		await completed(id);
		await settle();
		const prompts = promptsWith("stop-limit");
		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toContain(LIMIT_RESET_NOTE);
	});

	it("isn't asked at the next start after a usage limit when the app was disconnected as PrismaLens stopped", async () => {
		const gone = await newApp();
		const { id, due } = await limitedStart(gone, "stop-gone");
		const before = await standing(id);
		await dispatching(false);
		await wakesAt(due);
		await continuationQueued(id);
		// Killed after the sign-in's end was stored and before its queued turns were taken back.
		const cancel = vi
			.spyOn(admission(), "cancelQueued")
			.mockResolvedValue(undefined);
		await disconnect(gone.clientId);
		expect(cancel).toHaveBeenCalled();
		expect(await queuedTurn(id)).not.toBeNull();
		await restart({ pauseDispatch: false });
		await ended(id);
		await settle();
		expect(promptsWith("stop-gone")).toHaveLength(1);
		expect(await queuedTurn(id)).toBeNull();
		expect(await standing(id)).toEqual(before);
	});
});
