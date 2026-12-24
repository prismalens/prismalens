// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's queued and cut turns across Disconnect and a restart of PrismaLens. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "./support/scenario-app.js";
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clearReceipt } from "../../src/infrastructure/dispatch/harness-receipt.js";
import { runDirFor } from "../../src/infrastructure/dispatch/investigation-run.js";
import {
	caller,
	everything,
	queuedTurn,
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
	heldAtTool,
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

describe("a request made again after a restart", () => {
	it("answers the same thread as replayed for a start and for a send, and the agent gets nothing more", async () => {
		const app = await newApp();
		const [start, send] = [randomUUID(), randomUUID()];
		const again = async () => [
			await startAs(app, { text: "replay-start" }, start),
			await sendAs(app, id, { text: "replay-send" }, send),
		];
		const id = threadOf(await startAs(app, { text: "replay-start" }, start));
		await completed(id);
		threadOf(await sendAs(app, id, { text: "replay-send" }, send));
		await completed(id);
		await restart();
		const before = await everything();
		const replayed = { state: "started", threadId: id, replayed: true };
		expect(await again()).toEqual([replayed, replayed]);
		expect(await everything()).toEqual(before);
		expect(promptsWith("replay-start")).toHaveLength(1);
		expect(promptsWith("replay-send")).toHaveLength(1);
	});
});

describe("a turn the agent had taken when PrismaLens went down", () => {
	it("isn't asked again when an app set it off, and is when the person did; the app and the person can each go on", async () => {
		const app = await newApp();
		const cut = "fake-session:live-resume";
		const start = randomUUID();
		const input = { text: `cut-app ${cut}` };
		const [first, second] = [
			threadOf(await startAs(app, input, start)),
			threadOf(await startAs(app, { text: `cut-too ${cut}` })),
		];
		const persons = await pl.startChat(`cut-person ${cut}`, "auto");
		await heldAtTool(first, "cut-app");
		await heldAtTool(second, "cut-too");
		await heldAtTool(persons, "cut-person");

		await restart();
		for (const id of [first, second]) {
			const left = await row(id);
			expect([left.status, left.endReason, left.liveTurn]).toEqual([
				"failed",
				"interrupted",
				null,
			]);
			expect(left.error).toContain("the agent may already have acted on it");
		}
		expect((await row(persons)).status).toBe("pending");
		await prisma.job.updateMany({
			where: { investigationId: persons, status: "pending" },
			data: { runAt: new Date() },
		});
		await dispatching(true);
		await pl.tick();
		await completed(persons);
		expect(promptsWith("cut-app")).toHaveLength(1);
		expect(promptsWith("cut-too")).toHaveLength(1);

		const before = await everything();
		expect(await startAs(app, input, start)).toEqual({
			state: "started",
			threadId: first,
			replayed: true,
		});
		expect(await everything()).toEqual(before);
		expect(await sendAs(app, first, { text: "cut-goes-on" })).toEqual({
			state: "started",
			threadId: first,
			replayed: false,
		});
		await completed(first);
		expect(promptsWith("cut-goes-on")).toHaveLength(1);
		expect(promptsWith("cut-app")).toHaveLength(1);

		await dispatching(false);
		const turnId = (await threadView(second)).cut?.turnId;
		await pl.api(`${threadPath(second)}/resume`, {
			method: "POST",
			body: { turnId },
		});
		expect((await disconnect(app.clientId)).status).toBe(200);
		expect(await queuedTurn(second)).not.toBeNull();
		await dispatching(true);
		await pl.tick();
		await completed(second);
	});

	it("is refused an app's message every time while nothing shows its agent stopped, and the person can still go ahead", async () => {
		const app = await newApp();
		const id = threadOf(await startAs(app, { text: "cut-lost fake-session:live-resume" }));
		await heldAtTool(id, "cut-lost");
		await restart();
		clearReceipt(runDirFor(id));
		await dispatching(true);
		const refused = {
			code: "refused",
			message:
				"PrismaLens can't tell whether Claude Code from before the restart has stopped. If it hasn't, both would change the same files and one could undo the other's work. Only the user can go ahead: ask them to send a message in this thread in PrismaLens.",
		};
		expect(await sendAs(app, id, { text: "lost-app" })).toEqual(refused);
		// Past the time in which a person's second press would count as an answer.
		await new Promise((r) => setTimeout(r, 1_200));
		expect(await sendAs(app, id, { text: "lost-app" })).toEqual(refused);
		expect(await queuedTurn(id)).toBeNull();
		expect(promptsWith("lost-app")).toEqual([]);

		const told = await say(id, "lost-person");
		expect([told.status, ((await told.json()) as { message: string }).message]).toEqual([
			409,
			expect.stringMatching(/ Send again to go ahead\.$/),
		]);
		await new Promise((r) => setTimeout(r, 1_200));
		expect((await say(id, "lost-person")).status).toBe(202);
		await completed(id);
		expect(promptsWith("lost-person")).toHaveLength(1);
	});
});
