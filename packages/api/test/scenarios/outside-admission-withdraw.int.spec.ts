// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Disconnect, or turning Connected apps off, takes a connected app's queued message back whole, or leaves it queued for the next start. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./support/scenario-app.js";
import { randomUUID } from "node:crypto";
import { prisma as database } from "@prismalens/database";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { isSettled } from "../../src/modules/threads/settled.js";
import {
	caller,
	queuedTurn,
	restingThread,
	sendAs,
	startAs,
	threadOf,
} from "../../src/modules/tool-clients/__fixtures__/admission.js";
import { prisma, storeSwitch } from "../../src/modules/tool-clients/__fixtures__/outside-apps.js";
import {
	closeOwnerApp,
	disconnect,
	pl,
	turn,
} from "../../src/modules/tool-clients/__fixtures__/owner.js";
import {
	bootWithAgent,
	dispatching,
	ended,
	promptsWith,
	restart,
	row,
	threadView,
} from "./support/outside-turns.js";

vi.setConfig({ testTimeout: 90_000 });

beforeAll(bootWithAgent, 90_000);
afterAll(closeOwnerApp);
afterEach(async () => {
	await database.$executeRawUnsafe("DROP TRIGGER IF EXISTS refuse_write");
	await dispatching(true);
});

const ENDED_NOTE =
	"Settling ended 1 cron job (nightly check). Re-arm what you still need.";
const GONE = "The app that asked for this was disconnected.";

/** The database refuses this write, as a full disk would, until the trigger is dropped. */
const refuseWrite = (on: string, when: string) =>
	database.$executeRawUnsafe(
		`CREATE TRIGGER refuse_write BEFORE ${on} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'write refused'); END`,
	);

/** A settled thread whose last turn a restart had cut, with the note its settling left. */
async function cutAndSettled() {
	const id = await restingThread();
	const cutTurnId = randomUUID();
	const at = new Date();
	await prisma.investigation.update({
		where: { id },
		data: {
			status: "failed",
			endReason: "interrupted",
			error: "Not resumed: Resume after a restart is off in Settings.",
			cutTurnId,
			cutCause: "restart",
			endedNote: ENDED_NOTE,
			settledAt: at,
			updatedAt: at,
			// Far off, so the settling's own teardown never runs here.
			teardownAt: new Date("2099-01-01T00:00:00.000Z"),
		},
	});
	return { id, cutTurnId };
}

/** What a message clears from a thread, and what it must find again. */
async function standing(id: string) {
	const now = await row(id);
	const { status, endReason, error, completedAt, liveTurn } = now;
	const { cutTurnId, cutCause, endedNote, teardownAt } = now;
	return {
		...{ status, endReason, error, completedAt, liveTurn },
		...{ cutTurnId, cutCause, endedNote, teardownAt },
		settled: isSettled(now),
	};
}

/** Every row a cancel writes, whole. */
const stored = async (id: string) => ({
	thread: await row(id),
	job: await prisma.job.findUnique({ where: { investigationId: id } }),
	lines: await linesOf(id),
});

const linesOf = async (id: string) =>
	(
		await prisma.investigationEvent.findMany({
			where: { investigationId: id },
			orderBy: { seq: "asc" },
		})
	).map((e) => JSON.parse(e.event) as Record<string, unknown>);

describe("Disconnect when the database refuses a write of taking one message back", () => {
	it.each([
		{
			what: "the thread's cut",
			on: "UPDATE ON threads",
			when: (id: string) =>
				`NEW.id = '${id}' AND NEW.cutTurnId IS NOT NULL AND OLD.cutTurnId IS NULL`,
		},
		{
			what: "the line that it was not delivered",
			on: "INSERT ON thread_events",
			when: (id: string) => `NEW.threadId = '${id}'`,
		},
	])("leaves it queued and its thread unchanged for $what, takes back the app's others, and the next start takes it back whole", async ({
		what,
		on,
		when,
	}) => {
		const tag = `refused ${what}`;
		const gone = await caller({}, "Helper");
		const threads = [
			await cutAndSettled(),
			await cutAndSettled(),
			await cutAndSettled(),
		];
		const [first, broken, last] = threads.map((t) => t.id) as [
			string,
			string,
			string,
		];
		const before = new Map(
			await Promise.all(
				threads.map(async ({ id }) => [id, await standing(id)] as const),
			),
		);
		expect(before.get(broken)).toMatchObject({
			settled: true,
			endedNote: ENDED_NOTE,
			cutTurnId: threads[1]?.cutTurnId,
		});
		await dispatching(false);
		for (const id of [first, broken, last])
			threadOf(await sendAs(gone, id, { text: `${tag} ${id}`, reopen: true }));
		const queued = await stored(broken);
		expect(queued.job?.status).toBe("pending");
		expect(queued.thread).toMatchObject({ cutTurnId: null, endedNote: null });

		await refuseWrite(on, when(broken));
		expect((await disconnect(gone.clientId)).status).toBe(200);
		expect(await stored(broken)).toEqual(queued);
		const takenBack = async (id: string) => {
			expect(await queuedTurn(id)).toBeNull();
			expect(await standing(id)).toEqual(before.get(id));
			const lines = await linesOf(id);
			expect(lines.map((l) => [l.kind, l.delivered, l.message])).toEqual([
				["operator_message", false, undefined],
				["error", undefined, GONE],
			]);
			expect(lines[0]?.text).toContain(`${tag} ${id}`);
		};
		await takenBack(first);
		await takenBack(last);

		await database.$executeRawUnsafe("DROP TRIGGER refuse_write");
		await restart({ pauseDispatch: false });
		await ended(broken);
		await takenBack(broken);
		expect((await threadView(broken)).cut?.turnId).toBe(threads[1]?.cutTurnId);
		await pl.tick();
		expect(promptsWith(tag)).toEqual([]);
	});
});

describe("Turning Connected apps off", () => {
	const OFF = "Connected apps is turned off, so this didn't run.";

	it("takes a queued message back whole and admits nothing more; on again, the app sends with the sign-in it had", async () => {
		const helper = await caller({}, "Helper");
		const { id } = await cutAndSettled();
		const before = await standing(id);
		await dispatching(false);
		threadOf(await sendAs(helper, id, { text: "switch one", reopen: true }));
		expect((await stored(id)).job?.status).toBe("pending");

		expect((await turn(false)).status).toBe(200);
		expect(await queuedTurn(id)).toBeNull();
		expect(await standing(id)).toEqual(before);
		expect((await linesOf(id)).map((l) => [l.kind, l.delivered, l.message])).toEqual([
			["operator_message", false, undefined],
			["error", undefined, OFF],
		]);
		expect(await startAs(helper, { text: "switch two" })).toEqual({ code: "off" });

		expect((await turn(true)).status).toBe(200);
		await dispatching(true);
		await ended(threadOf(await startAs(helper, { text: "switch three" })));
		await pl.tick();
		expect(promptsWith("switch one")).toEqual([]);
		expect(promptsWith("switch two")).toEqual([]);
		expect(promptsWith("switch three")).toHaveLength(1);
	});

	it("keeps a queued message waiting while the switch can't be read, and delivers it once it is on", async () => {
		const helper = await caller({}, "Helper");
		await dispatching(false);
		const id = threadOf(await startAs(helper, { text: "switch unread" }));
		await storeSwitch("maybe");
		await dispatching(true);
		await pl.tick();
		expect([(await stored(id)).job?.status, promptsWith("switch unread")]).toEqual(["pending", []]);
		await storeSwitch(true);
		await pl.tick();
		await ended(id);
		expect(promptsWith("switch unread")).toHaveLength(1);
	});
});
