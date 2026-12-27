// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A connected app's stop: which turns it ends, and that one request ends them once. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "./__fixtures__/outside-apps.js";
import {
	app as booted,
	attach,
	bootOwnerApp,
	clean,
	closeOwnerApp,
	pl,
} from "./__fixtures__/owner.js";
import {
	type App,
	call,
	limit,
	linesOf,
	newApp,
	newId,
	runningThread,
	statusOf,
	thread,
	turn,
} from "./__fixtures__/thread-calls.js";

vi.setConfig({ testTimeout: 60_000 });

let app: App;

beforeAll(bootOwnerApp, 90_000);
afterAll(closeOwnerApp);
beforeEach(async () => {
	await clean();
	app = await newApp();
});

const own = (title: string) => runningThread(title, { toolClientId: app.rowId });
const stop = (requestId: string, ...threads: string[]) =>
	call(app, "pl_thread_stop", { requestId, threads });
const lineOf = (text: string, id: string) =>
	text.split("\n").find((l) => l.includes(`/threads/${id}`));
const named = (id: string, title: string) =>
	`${id.slice(0, 8)} "${title}" ${booted.pageOrigin}/threads/${id}`;
const stoppedLines = async () =>
	(await linesOf(app)).filter((l) => l.what === "stopped").map((l) => l.threadId);
const rowOf = (key: string) =>
	prisma.toolClientRequest.findUniqueOrThrow({
		where: { toolClientId_key: { toolClientId: app.rowId, key } },
	});

describe("a stop", () => {
	it("ends the app's own running thread, and sent again gives the same answer and leaves a newer turn running", async () => {
		const id = await own("Own words");
		const key = newId();
		const first = await stop(key, id);
		expect(first.text.split("\n").slice(0, 2)).toEqual([
			"1 stopped.",
			`- stopped · ${named(id, "Own words")}`,
		]);
		expect(await statusOf(id)).toBe("cancelled");
		expect(await stop(key, id)).toEqual(first);

		await turn(id, "a-newer-turn");
		expect(await stop(key, id)).toEqual(first);
		expect(await statusOf(id)).toBe("running");
		expect(await stoppedLines()).toEqual([id]);
	});

	it("sent again after a restart gives the same answer and leaves a newer turn running", async () => {
		const id = await own("Own words");
		const key = newId();
		const first = await stop(key, id);
		expect(first.text.split("\n")[0]).toBe("1 stopped.");
		await pl.stop();
		await pl.boot({ pauseDispatch: true });
		await attach();
		await turn(id, "a-newer-turn");
		expect(await stop(key, id)).toEqual(first);
		expect(await statusOf(id)).toBe("running");
		expect(await stoppedLines()).toEqual([id]);
	});

	it("with a used request id and other threads is request_id_conflict, and those run on", async () => {
		const [one, two] = [await own("One"), await own("Two")];
		const key = newId();
		await stop(key, one);
		expect((await stop(key, two)).error).toBe("request_id_conflict");
		expect((await stop(key, one, two)).error).toBe("request_id_conflict");
		expect(await statusOf(two)).toBe("running");
		expect(await stoppedLines()).toEqual([one]);
	});

	it("sent twice at once acts once, and both get the one answer", async () => {
		const id = await own("Own words");
		const key = newId();
		const [first, second] = await Promise.all([stop(key, id), stop(key, id)]);
		expect(first.text.split("\n")[0]).toBe("1 stopped.");
		expect(second).toEqual(first);
		expect(await statusOf(id)).toBe("cancelled");
		expect(await stoppedLines()).toEqual([id]);
	});

	it("sent twice at once with different threads acts on the first only", async () => {
		const [one, two] = [await own("One"), await own("Two")];
		const key = newId();
		const answers = await Promise.all([stop(key, one), stop(key, two)]);
		expect(answers.filter((a) => a.error === "request_id_conflict")).toHaveLength(1);
		expect(answers.filter((a) => a.text.startsWith("1 stopped."))).toHaveLength(1);
		const states = [await statusOf(one), await statusOf(two)];
		expect([...states].sort()).toEqual(["cancelled", "running"]);
		expect(states[answers.findIndex((a) => a.error === null)]).toBe("cancelled");
	});
});

describe("a stop whose process ended after it noted the turns and before it acted", () => {
	it("stops only those turns when it is sent again, and then keeps that answer", async () => {
		const [same, newer] = [await own("Same"), await own("Newer")];
		const key = newId();
		await stop(key, same, newer);
		const { bound } = JSON.parse((await rowOf(key)).result as string);
		expect(JSON.parse(bound)).toEqual({
			[same]: `turn-${same}`,
			[newer]: `turn-${newer}`,
		});
		// The row and the threads as the crash leaves them, one of which has since begun a newer turn.
		await prisma.toolClientRequest.update({
			where: { id: (await rowOf(key)).id },
			data: { state: "running", finishedAt: null, result: JSON.stringify({ bound }) },
		});
		await prisma.toolClientEvent.deleteMany({});
		await turn(same, `turn-${same}`);
		await turn(newer, "a-newer-turn");

		const again = await stop(key, same, newer);
		expect(again.text.split("\n")[0]).toBe("1 stopped, 1 skipped.");
		expect(lineOf(again.text, same)).toBe(`- stopped · ${named(same, "Same")}`);
		expect(lineOf(again.text, newer)).toBe(
			`- skipped · ${named(newer, "Newer")} · that turn has ended and a newer one runs`,
		);
		expect([await statusOf(same), await statusOf(newer)]).toEqual([
			"cancelled",
			"running",
		]);
		expect(await stoppedLines()).toEqual([same]);
		expect((await rowOf(key)).state).toBe("done");
		expect(await stop(key, same, newer)).toEqual(again);
	});
});

describe("a stop that failed before it changed anything", () => {
	it("can be sent again with the same request id once it may act", async () => {
		await limit(app, { projects: [] });
		const id = await own("Own words");
		const key = newId();
		expect((await stop(key, id)).error).toBe("not_found");
		expect(await statusOf(id)).toBe("running");
		await limit(app, {});
		const again = await stop(key, id);
		expect(again.text.split("\n")[0]).toBe("1 stopped.");
		expect(await statusOf(id)).toBe("cancelled");
	});
});

describe("a stop refused for every thread it named", () => {
	it.each([
		{
			why: "the app may only look",
			before: { scope: "view" },
			after: {},
			whose: ["app"],
			told: "view_only",
		},
		{
			why: "the person started it",
			before: {},
			after: { level: "full-access" },
			whose: ["person"],
			told: "1 refused.",
		},
		{
			why: "the app may only look, at its own and at the person's,",
			before: { scope: "view" },
			after: { level: "full-access" },
			whose: ["app", "person"],
			told: "view_only",
		},
	] as const)(
		"because $why works with the same request id once the app may",
		async ({ before, after, whose, told }) => {
			await limit(app, before);
			const ids: string[] = [];
			for (const who of whose)
				ids.push(who === "app" ? await own("Own words") : await runningThread("Theirs"));
			const key = newId();
			const first = await stop(key, ...ids);
			expect(first.error ?? first.text.split("\n")[0]).toBe(told);
			expect(await stoppedLines()).toEqual([]);
			expect(await Promise.all(ids.map(statusOf))).toEqual(ids.map(() => "running"));

			await limit(app, after);
			const again = await stop(key, ...ids);
			expect(again.text.split("\n")[0]).toBe(`${ids.length} stopped.`);
			expect(await Promise.all(ids.map(statusOf))).toEqual(ids.map(() => "cancelled"));
		},
	);
});

describe("a stop that found its thread not running", () => {
	it("keeps that answer: the same request id stops nothing later, also when a new turn runs", async () => {
		const id = await thread("Own words", { toolClientId: app.rowId });
		const key = newId();
		const first = await stop(key, id);
		expect(first.text).toBe(
			`1 skipped.\n- skipped · ${named(id, "Own words")} · not running`,
		);
		await turn(id, "a-new-turn");
		expect(await stop(key, id)).toEqual(first);
		expect(await statusOf(id)).toBe("running");
		expect(await stoppedLines()).toEqual([]);
	});
});

describe("a stop of a thread the person started", () => {
	it.each(["supervised", "auto-edits", "auto"] as const)(
		"is refused for an app that may work at %s, naming the link where the person can, with a denied line that names it, and the thread runs on",
		async (level) => {
			await limit(app, { level });
			const id = await runningThread("The person's own");
			const { text } = await stop(newId(), id);
			expect(text).toBe(
				`1 refused.\n- refused · ${named(id, "The person's own")} · you did not start it, so only the user can stop it, at its link`,
			);
			expect(await statusOf(id)).toBe("running");
			expect(await linesOf(app)).toEqual([
				{ what: "denied", threadId: id, reason: "above_level", count: 1 },
			]);
		},
	);

	it("ends it at full access", async () => {
		await limit(app, { level: "full-access" });
		const id = await runningThread("The person's own");
		expect((await stop(newId(), id)).text.split("\n")[0]).toBe("1 stopped.");
		expect(await statusOf(id)).toBe("cancelled");
	});
});
