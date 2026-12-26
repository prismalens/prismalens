// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";

vi.setConfig({ testTimeout: 93_000 }); // slowest test 30912 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp({ mcp: true });
const WAIT_MS = 20_000;

beforeAll(async () => {
	await pl.boot();
}, 120_000);

afterAll(async () => {
	await pl.dispose();
});

const OPEN = { agentsStartThreads: "allow", children: 20, perTree: 50, turnsPerDay: 10_000, pairPerDay: 1_000 };

async function setTree(over: Record<string, unknown> = {}) {
	const value = JSON.stringify({ ...OPEN, ...over });
	await (await pl.prisma()).setting.upsert({
		where: { key: "threads.tree" },
		create: { key: "threads.tree", value },
		update: { value },
	});
}

beforeEach(async () => {
	await setTree();
});

const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });

const ends = async (id: string) => {
	await eventually(
		() => pl.investigation(id),
		(i) => i.status === "completed",
		`thread ${id} to be completed`,
		WAIT_MS,
	);
};

async function idleStarter() {
	const id = await pl.startChat("fake-session:report-starter Why is the pool exhausted?");
	await ends(id);
	return id;
}

const startArgs = () => ({
	title: "Check the pool",
	brief: "Check the database pool and say what you see. fake-session:report-child",
	workspace: { kind: "same_project_fresh" },
	requestId: randomUUID(),
});

async function call(callerId: string, name: string, args: Record<string, unknown>) {
	return (await toolClient(pl, callerId))(name, args);
}

async function start(starter: string) {
	const answer = await call(starter, "pl_thread_start", startArgs());
	expect(answer.value).toMatchObject({ status: "started" });
	return answer.value.id as string;
}

describe("Threads an agent starts reach three deep", () => {
	it("Given a thread three starts below a person's, Then its start is refused with no thread and no card", async () => {
		const root = await idleStarter();
		const one = await start(root);
		const two = await start(one);
		const three = await start(two);
		await ends(three);
		expect(await Promise.all([one, two, three].map(async (id) => (await row(id)).depth))).toEqual([1, 2, 3]);
		await setTree({ agentsStartThreads: "ask" });
		const refused = await call(three, "pl_thread_start", startArgs());
		expect(refused.value.error).toBe("limit_reached");
		const db = await pl.prisma();
		expect(await db.investigation.count({ where: { parentId: three } })).toBe(0);
		expect(await db.pendingAction.count({ where: { callerId: three } })).toBe(0);
	});

	it("Given a person's fork of a thread two deep, Then the fork may still start one", async () => {
		const root = await idleStarter();
		const two = await start(await start(root));
		await ends(two);
		const { investigationId: fork } = await pl.api<{ investigationId: string }>(`${threadPath(two)}/fork`, {
			method: "POST",
			body: { mode: "fork", text: "Try the replica." },
		});
		await ends(fork);
		const made = await start(fork);
		expect((await row(made)).parentId).toBe(fork);
	});
});
