// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's turns when the person disconnects it. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./support/scenario-app.js";
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { isSettled } from "../../src/modules/threads/settled.js";
import {
	admission,
	type Caller,
	caller,
	queuedTurn,
	restingThread,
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

vi.setConfig({ testTimeout: 90_000 });

let apps = 0;
const newApp = () => caller({}, `App ${apps++}`);

beforeAll(bootWithAgent, 90_000);
afterAll(closeOwnerApp);
afterEach(async () => {
	vi.restoreAllMocks();
	await dispatching(true);
});

/** What a thread is at rest: equal before a turn was queued and after it was cancelled. */
const atRest = async (id: string) => {
	const { status, liveTurn, completedAt, error, endReason } = await row(id);
	return { status, liveTurn, completedAt, error, endReason };
};

describe("Disconnect with turns no agent has taken", () => {
	/** A start and a send of `gone`, beside a send of another app and one of the person, all queued. */
	async function queueAll(gone: Caller, tag: string) {
		const other = await newApp();
		const [resting, theirs, mine] = await Promise.all([
			personsThread(`${tag} resting`),
			personsThread(`${tag} theirs`),
			personsThread(`${tag} mine`),
		]);
		const before = await atRest(resting);
		await dispatching(false);
		const started = threadOf(await startAs(gone, { text: `${tag}-start` }));
		threadOf(await sendAs(gone, resting, { text: `${tag}-send` }));
		threadOf(await sendAs(other, theirs, { text: `${tag}-other` }));
		expect((await say(mine, `${tag}-person`)).status).toBe(202);
		return { resting, theirs, mine, started, before };
	}

	/** Lets the agent take what is left: only the other app's turn and the person's reach it. */
	async function onlyOthersRan(
		tag: string,
		q: Awaited<ReturnType<typeof queueAll>>,
	) {
		expect(await atRest(q.resting)).toEqual(q.before);
		expect(await atRest(q.started)).toMatchObject({
			status: "cancelled",
			liveTurn: null,
		});
		expect(await queuedTurn(q.resting)).toBeNull();
		expect(await queuedTurn(q.started)).toBeNull();
		await dispatching(true);
		await pl.tick();
		await completed(q.theirs);
		await completed(q.mine);
		expect(promptsWith(`${tag}-other`)).toHaveLength(1);
		expect(promptsWith(`${tag}-person`)).toHaveLength(1);
		expect(promptsWith(`${tag}-start`)).toEqual([]);
		expect(promptsWith(`${tag}-send`)).toEqual([]);
	}

	it("cancels the app's queued start and send, and leaves the person's and another app's", async () => {
		const gone = await newApp();
		const queued = await queueAll(gone, "off");
		expect((await disconnect(gone.clientId)).status).toBe(200);
		await onlyOthersRan("off", queued);
	});

	it("cancels them at the next start, before any work is handed out, when PrismaLens was killed before it could", async () => {
		const gone = await newApp();
		const queued = await queueAll(gone, "killed");
		const cancel = vi
			.spyOn(admission(), "cancelQueued")
			.mockResolvedValue(undefined);
		await disconnect(gone.clientId);
		expect(cancel).toHaveBeenCalled();
		const { offAt } = await prisma.toolClient.findUniqueOrThrow({
			where: { id: gone.clientId },
		});
		expect(offAt).toEqual(expect.any(Date));
		expect((await queuedTurn(queued.started))?.chat?.text).toBe("killed-start");
		expect((await queuedTurn(queued.resting))?.resume?.text).toBe("killed-send");
		await restart({ pauseDispatch: false });
		// A turn handed out before the cancel would run to its end here, its prompt logged.
		await Promise.all([ended(queued.started), ended(queued.resting)]);
		expect(promptsWith("killed-start")).toEqual([]);
		expect(promptsWith("killed-send")).toEqual([]);
		await onlyOthersRan("killed", queued);
	});

	it("puts a settled thread the app had reopened back to settled, its teardown still due", async () => {
		const gone = await newApp();
		const id = await restingThread();
		await dispatching(false);
		await pl.api(`${threadPath(id)}/settle`, {
			method: "POST",
			body: { settled: true },
		});
		const settled = async () => {
			const now = await row(id);
			return [now.status, isSettled(now), now.teardownAt];
		};
		const before = await settled();
		expect(before).toEqual(["completed", true, expect.any(Date)]);
		threadOf(await sendAs(gone, id, { reopen: true }));
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect(await queuedTurn(id)).toBeNull();
		expect(await settled()).toEqual(before);
	});

	it("leaves a thread settled no more when the person un-settled it while the app's message was queued", async () => {
		const gone = await newApp();
		const id = await restingThread();
		await dispatching(false);
		const settle = (settled: boolean) =>
			pl.api(`${threadPath(id)}/settle`, { method: "POST", body: { settled } });
		const state = async () => {
			const { settledAt, teardownAt } = await row(id);
			return { settledAt, teardownAt };
		};
		await settle(true);
		// Putting the send's snapshot back whole would give these two dates again.
		expect(await state()).toEqual({
			settledAt: expect.any(Date),
			teardownAt: expect.any(Date),
		});
		threadOf(await sendAs(gone, id, { reopen: true }));
		await settle(false);
		expect(await state()).toEqual({ settledAt: null, teardownAt: null });
		expect(await queuedTurn(id)).not.toBeNull();
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect(await queuedTurn(id)).toBeNull();
		expect(await state()).toEqual({ settledAt: null, teardownAt: null });
	});

	it("gives back the note of what a settling ended, which the app's message had taken along", async () => {
		const gone = await newApp();
		const id = await restingThread();
		const endedNote =
			"Settling ended 1 cron job (nightly check). Re-arm what you still need.";
		await prisma.investigation.update({ where: { id }, data: { endedNote } });
		await dispatching(false);
		threadOf(await sendAs(gone, id));
		expect((await queuedTurn(id))?.resume?.text).toContain(endedNote);
		expect((await row(id)).endedNote).toBeNull();
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect(await queuedTurn(id)).toBeNull();
		// Null here means the cancelled message kept the note and no agent will ever read it.
		expect((await row(id)).endedNote).toBe(endedNote);
	});

	it("leaves the person the Resume of a turn a restart had cut before the app wrote", async () => {
		const gone = await newApp();
		const id = await restingThread();
		const turnId = randomUUID();
		await prisma.investigation.update({
			where: { id },
			data: {
				status: "failed",
				endReason: "interrupted",
				error: "Not resumed: Resume after a restart is off in Settings.",
				cutTurnId: turnId,
				cutCause: "restart",
			},
		});
		await dispatching(false);
		const before = await atRest(id);
		expect((await threadView(id)).cut?.turnId).toBe(turnId);
		threadOf(await sendAs(gone, id));
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect(await queuedTurn(id)).toBeNull();
		expect(await atRest(id)).toEqual(before);
		expect((await threadView(id)).cut?.turnId).toBe(turnId);
	});
});

describe("Disconnect with a turn an agent has taken", () => {
	it("lets a turn an agent has taken go on to its end, which then gives up its place", async () => {
		const gone = await newApp();
		const id = threadOf(
			await startAs(gone, { text: "taken-1 fake-session:live-resume" }),
		);
		await heldAtTool(id, "taken-1");
		expect(await admission().running(gone.clientId)).toEqual([id]);
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect((await row(id)).status).toBe("running");
		releaseRun("taken-1", pl.fakeState);
		await completed(id);
		expect(promptsWith("taken-1")).toHaveLength(1);
		expect(await admission().running(gone.clientId)).toEqual([]);
	});
});
