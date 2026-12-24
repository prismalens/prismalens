// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How much a connected app may have running, at which level its threads start, and what it is told when one can't. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../test/scenarios/support/scenario-app.js";
import { HARNESS_IDS } from "@prismalens/config/harness";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setFakeCapability } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	admission,
	asNew,
	type Caller,
	caller,
	everything,
	queuedTurn,
	restingThread,
	sendAs,
	setLimits,
	startAs,
	threadOf,
} from "./__fixtures__/admission.js";
import { prisma } from "./__fixtures__/outside-apps.js";
import {
	api,
	bootOwnerApp,
	closeOwnerApp,
	pl,
} from "./__fixtures__/owner.js";
import { RUNNING_MAX } from "./outside-admission.service.js";

vi.setConfig({ testTimeout: 40_000 });

let app: Caller;
let other: Caller;

/** Dispatch is paused for the whole file: an admitted turn stays queued, which counts as running. */
beforeAll(async () => {
	await bootOwnerApp();
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "claude-code" },
	});
	app = await caller();
	other = await caller({}, "Codex");
}, 90_000);
afterAll(closeOwnerApp);
beforeEach(() => asNew(app, other));

const startMany = async (app: Caller, count: number): Promise<string[]> => {
	const ids: string[] = [];
	for (let i = 0; i < count; i++)
		ids.push(threadOf(await startAs(app, { text: `Turn ${i}` })));
	return ids;
};

/** The person's Stop, which ends a turn no agent has taken. */
const stop = async (threadId: string) => {
	const res = await api<{ status: string }>(
		"POST",
		`${threadPath(threadId)}/cancel`,
	);
	expect([res.status, res.body.status]).toEqual([200, "cancelled"]);
};

const running = async (app: Caller) =>
	(await admission().running(app.clientId)).sort();

describe("four turns at once", () => {
	it("are the most an app may have: a fifth start and a fifth send are limit_reached, and another app still starts", async () => {
		const resting = await restingThread();
		const ids = await startMany(app, 4);
		expect(RUNNING_MAX).toBe(4);
		expect(await running(app)).toEqual([...ids].sort());
		const before = await everything();
		expect(await startAs(app)).toEqual({ code: "limit_reached" });
		expect(await sendAs(app, resting)).toEqual({ code: "limit_reached" });
		expect(await everything()).toEqual(before);
		const theirs = threadOf(await startAs(other));
		expect(await running(other)).toEqual([theirs]);
	});

	it("give up a place when one ends", async () => {
		const [first, ...rest] = await startMany(app, 4);
		expect(await startAs(app)).toEqual({ code: "limit_reached" });
		await stop(first as string);
		expect(await running(app)).toEqual([...rest].sort());
		const next = threadOf(await startAs(app));
		expect(await running(app)).toEqual([...rest, next].sort());
		expect(await startAs(app)).toEqual({ code: "limit_reached" });
	});

	it("leave out a turn the person set off in the app's own thread", async () => {
		const mine = await restingThread();
		await prisma.investigation.update({
			where: { id: mine },
			data: { toolClientId: app.clientId },
		});
		const res = await api("POST", `${threadPath(mine)}/messages`, {
			text: "Go on yourself",
		});
		expect(res.status).toBe(202);
		expect((await queuedTurn(mine))?.resume).toMatchObject({
			text: "Go on yourself",
			origin: { kind: "person" },
		});
		expect(await running(app)).toEqual([]);
		const ids = await startMany(app, 4);
		expect(await running(app)).toEqual([...ids].sort());
		expect(await startAs(app)).toEqual({ code: "limit_reached" });
	});

	it("are kept when two starts arrive at once with three running: one is admitted", async () => {
		const ids = await startMany(app, 3);
		const answers = await Promise.all([
			startAs(app, { text: "One" }),
			startAs(app, { text: "Two" }),
		]);
		const admitted = answers.flatMap((a) => ("state" in a ? [a.threadId] : []));
		const refused = answers.filter((a) => !("state" in a));
		expect(refused).toEqual([{ code: "limit_reached" }]);
		expect(await running(app)).toEqual([...ids, ...admitted].sort());
	});
});

describe("the level a thread starts at", () => {
	const personDefault = (level: string) =>
		pl.api("/settings/harness", {
			method: "PATCH",
			body: { accessLevels: { "claude-code": level } },
		});
	const levels = async (threadId: string) => [
		(await prisma.investigation.findUniqueOrThrow({ where: { id: threadId } }))
			.accessLevel,
		(await queuedTurn(threadId))?.accessLevel,
	];

	it.each([
		{ mine: "full-access", limit: "auto", got: "auto" },
		{ mine: "supervised", limit: "auto", got: "supervised" },
	] as const)(
		"is $got when none is named, the person's default is $mine and the app's limit is $limit",
		async ({ mine, limit, got }) => {
			await personDefault(mine);
			await setLimits(app, { level: limit });
			expect(await levels(threadOf(await startAs(app)))).toEqual([got, got]);
		},
	);

	it("is the one named when it is within the limit, whatever the person's default", async () => {
		await personDefault("supervised");
		const id = threadOf(await startAs(app, { level: "auto-edits" }));
		expect(await levels(id)).toEqual(["auto-edits", "auto-edits"]);
	});

	it("named above the limit is above_level, and nothing starts", async () => {
		await setLimits(app, { level: "auto-edits" });
		const before = await everything();
		expect(await startAs(app, { level: "auto" })).toEqual({
			code: "above_level",
		});
		expect(await everything()).toEqual(before);
	});
});

describe("where a thread works", () => {
	it("is the start's own choice, and the project still remembers the person's", async () => {
		const { id: projectId } = await pl.projectWithRepo("remembered");
		await prisma.repository.update({
			where: { id: projectId },
			data: { workIn: "worktree" },
		});
		const id = threadOf(await startAs(app, { projectId, workIn: "checkout" }));
		expect(await prisma.checkoutLease.count({ where: { investigationId: id } })).toBe(1);
		expect(
			(await prisma.repository.findUniqueOrThrow({ where: { id: projectId } }))
				.workIn,
		).toBe("worktree");
	});
});

describe("a thread that can't go on", () => {
	it("for want of a workspace refuses the app's message in the words the person gets, leaving nothing", async () => {
		const threadId = threadOf(await startAs(app));
		await stop(threadId);
		const before = await everything();
		const said = await api<{ message: string }>(
			"POST",
			`${threadPath(threadId)}/messages`,
			{ text: "Go on" },
		);
		expect([said.status, said.body.message]).toEqual([
			409,
			"No workspace to continue in",
		]);
		expect(await sendAs(app, threadId)).toEqual({
			code: "refused",
			message: said.body.message,
		});
		expect(await everything()).toEqual(before);
	});
});

describe("an agent that can't take a turn", () => {
	/** What the person's own start on that agent answers. */
	const personsStart = async (harness: string) => {
		const res = await api<{ message: string }>("POST", "/threads", {
			subject: { kind: "none" },
			text: "Look at the pool",
			harness,
		});
		expect(res.status).toBe(412);
		return res.body.message;
	};

	it("that isn't ready refuses a start in the words the person gets, leaving nothing", async () => {
		setFakeCapability("exitOnEveryOpen", true, pl.fakeState);
		try {
			const before = await everything();
			const got = await startAs(app, { agent: "opencode" });
			const message = await personsStart("opencode");
			expect(message).toMatch(/OpenCode/);
			expect(got).toEqual({ code: "refused", message });
			expect(await everything()).toEqual(before);
		} finally {
			setFakeCapability("exitOnEveryOpen", false, pl.fakeState);
		}
	});

	it("that PrismaLens doesn't know refuses a start, naming the agents there are and leaving nothing", async () => {
		const before = await everything();
		expect(await startAs(app, { agent: "nope" })).toEqual({
			code: "refused",
			message: `No agent "nope". Use one of: ${HARNESS_IDS.join(", ")}.`,
		});
		expect(await everything()).toEqual(before);
	});

	it("that is off refuses a start and a send in the words the person gets, leaving nothing", async () => {
		await pl.api("/settings/harness", {
			method: "PATCH",
			body: { off: { opencode: true } },
		});
		try {
			const threadId = await restingThread();
			await prisma.investigation.update({
				where: { id: threadId },
				data: { harness: "opencode" },
			});
			const before = await everything();
			expect(await startAs(app, { agent: "opencode" })).toEqual({
				code: "refused",
				message: await personsStart("opencode"),
			});
			const said = await api<{ message: string }>(
				"POST",
				`${threadPath(threadId)}/messages`,
				{ text: "Go on" },
			);
			expect(said.body.message).toMatch(/OpenCode/);
			expect(await sendAs(app, threadId)).toEqual({
				code: "refused",
				message: said.body.message,
			});
			expect(await everything()).toEqual(before);
		} finally {
			await pl.api("/settings/harness", {
				method: "PATCH",
				body: { off: { opencode: false } },
			});
		}
	});
});
