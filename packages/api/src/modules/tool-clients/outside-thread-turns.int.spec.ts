// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's turns with an agent taking them: Disconnect, what runs on, and a new sign-in. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	bootWithAgent,
	completed,
	dispatching,
	ended,
	heldAtTool,
	personsThread,
	promptsWith,
	restart,
} from "../../../test/scenarios/support/outside-turns.js";
import { admission, queuedTurn } from "./__fixtures__/admission.js";
import { prisma } from "./__fixtures__/outside-apps.js";
import {
	allowOwn,
	api,
	ask,
	closeOwnerApp,
	codeOfRequest,
	exchangeCode,
	here,
	pl,
} from "./__fixtures__/owner.js";
import {
	type App,
	call,
	linkedIn,
	newApp,
	newId,
	statusOf,
} from "./__fixtures__/thread-calls.js";

vi.setConfig({ testTimeout: 120_000 });

beforeAll(bootWithAgent, 90_000);
afterAll(closeOwnerApp);
afterEach(async () => {
	vi.restoreAllMocks();
	await dispatching(true);
});

interface Shown {
	state: string;
	running: number;
}
interface Disconnected {
	client: Shown;
	threads: { thread: { id: string; title: string }; result: string; wakes: string[] }[];
}

const runningOf = async (app: App) =>
	(await api<Shown>("GET", `/tool-clients/apps/${app.rowId}`)).body.running;

async function disconnected(app: App, stopRunning: boolean) {
	const { status, body } = await api<Disconnected>(
		"POST",
		`/tool-clients/apps/${app.rowId}/disconnect`,
		{ stopRunning },
	);
	return {
		status,
		state: body.client.state,
		running: body.client.running,
		threads: body.threads,
	};
}

/** Starts a thread as the app and waits until its agent is held in the middle of the turn. */
async function takenTurn(app: App, words: string): Promise<string> {
	const { text } = await call(app, "pl_thread_start", {
		requestId: newId(),
		title: "Look at the pool",
		text: `${words} fake-session:live-resume`,
	});
	const [id] = linkedIn(text);
	if (!id) throw new Error(`not started: ${text}`);
	await heldAtTool(id, words);
	return id;
}

/** The same app signed in anew, on its old row. */
async function signedInAgain(app: App): Promise<App> {
	const r = await ask(here, { clientId: app.clientId });
	await allowOwn(r);
	const { json } = await exchangeCode(r, await codeOfRequest(r));
	return { ...r, rowId: app.rowId, access: json.access_token, refresh: json.refresh_token };
}

describe("the turns an app set off", () => {
	it("count as running while they run, run on after a Disconnect that leaves them, and give up their place at the end", async () => {
		const app = await newApp({}, "Leaves");
		expect(await runningOf(app)).toBe(0);
		const id = await takenTurn(app, "leaves-1");
		expect(await runningOf(app)).toBe(1);
		const off = { status: 200, state: "off", running: 1, threads: [] };
		expect(await disconnected(app, false)).toEqual(off);
		expect(await statusOf(id)).toBe("running");
		expect(await disconnected(app, false)).toEqual(off);
		releaseRun("leaves-1", pl.fakeState);
		await completed(id);
		expect(await runningOf(app)).toBe(0);
	});

	it("end at a Disconnect that stops them, which names each with what would still wake it, and again answers the same shape", async () => {
		const app = await newApp({}, "Stops");
		const [plain, waking] = [await takenTurn(app, "stops-1"), await takenTurn(app, "stops-2")];
		// The Stop ends a wake the agent asked for itself; an idle compaction stays.
		const wake = (investigationId: string, kind: string) => ({
			investigationId,
			kind,
			at: new Date(Date.now() + 60 * 60_000),
			reason: "Look again",
			payload: "{}",
		});
		await prisma.threadWake.createMany({
			data: [wake(plain, "agent"), wake(waking, "idle_compact")],
		});
		expect(await runningOf(app)).toBe(2);
		const { threads, ...rest } = await disconnected(app, true);
		expect(rest).toEqual({ status: 200, state: "off", running: 0 });
		const told = (id: string, wakes: string[]) => ({
			thread: { id, title: "Look at the pool" },
			result: "stopped",
			wakes,
		});
		expect(threads).toHaveLength(2);
		expect(threads).toEqual(
			expect.arrayContaining([told(plain, []), told(waking, ["timer"])]),
		);
		expect([await statusOf(plain), await statusOf(waking)]).toEqual([
			"cancelled",
			"cancelled",
		]);
		expect(await disconnected(app, true)).toEqual({ ...rest, threads: [] });
	});

	it("end when an app that is already off is disconnected again with its turns to stop", async () => {
		const app = await newApp({}, "Later");
		const id = await takenTurn(app, "later-1");
		expect((await disconnected(app, false)).running).toBe(1);
		expect(await disconnected(app, true)).toEqual({
			status: 200,
			state: "off",
			running: 0,
			threads: [
				{ thread: { id, title: "Look at the pool" }, result: "stopped", wakes: [] },
			],
		});
		expect(await statusOf(id)).toBe("cancelled");
	});
});

describe("a turn still queued beside one an agent has taken", () => {
	const startQueued = (app: App) =>
		call(app, "pl_thread_start", {
			requestId: newId(),
			title: "Wait your turn",
			text: "Queued words",
		});

	it("isn't counted as running until an agent takes it", async () => {
		const app = await newApp({}, "Counts");
		const taken = await takenTurn(app, "counts-1");
		await dispatching(false);
		const [queued = ""] = linkedIn((await startQueued(app)).text);
		expect([await statusOf(taken), await statusOf(queued)]).toEqual(["running", "pending"]);
		try {
			expect(await runningOf(app)).toBe(1);
		} finally {
			await disconnected(app, true);
		}
	});

	it("still takes one of the app's four places", async () => {
		const app = await newApp({}, "Places");
		await takenTurn(app, "places-1");
		await dispatching(false);
		const errors: (string | null)[] = [];
		for (let i = 0; i < 4; i++) errors.push((await startQueued(app)).error);
		expect(errors).toEqual([null, null, null, "limit_reached"]);
		await disconnected(app, true);
	});
});

describe("a stop by an app's new sign-in", () => {
	/** A message of the old sign-in, still queued because Disconnect had not come to cancelling it. */
	async function leftBehind(tag: string) {
		const old = await newApp({}, tag);
		const id = await personsThread(`${tag} resting`);
		await dispatching(false);
		const sent = await call(old, "pl_thread_send", {
			requestId: newId(),
			thread: id,
			text: `${tag}-old-words`,
		});
		expect(sent.error).toBeNull();
		const cancel = vi.spyOn(admission(), "cancelQueued").mockResolvedValue(undefined);
		expect((await disconnected(old, false)).status).toBe(200);
		const again = await signedInAgain(old);
		cancel.mockRestore();
		const stop = await call(again, "pl_thread_stop", { requestId: newId(), threads: [id] });
		// The person's thread, below full access: refused, so the message is still there to be judged.
		expect(stop.text.split("\n")[0]).toBe("1 refused.");
		expect((await queuedTurn(id))?.resume?.text).toBe(`${tag}-old-words`);
		return id;
	}

	it.each([
		{ tag: "late", when: "Disconnect cancels it after the stop", finish: () => admission().cancelQueued() },
		{ tag: "died", when: "PrismaLens ended first and starts again", finish: () => restart() },
	])(
		"doesn't keep what the old one had queued in that thread when $when",
		async ({ tag, finish }) => {
			const id = await leftBehind(tag);
			await finish();
			expect(await queuedTurn(id)).toBeNull();
			expect(await statusOf(id)).toBe("completed");
			await dispatching(true);
			await pl.tick();
			await ended(id);
			expect(promptsWith(`${tag}-old-words`)).toEqual([]);
		},
	);
});
