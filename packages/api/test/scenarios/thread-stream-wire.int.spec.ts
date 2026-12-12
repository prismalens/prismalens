// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 10_000 });

const pl = new ScenarioApp();
let runId: string;

beforeAll(async () => {
	await pl.boot();
	const run = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "Run the stream replay" },
	});
	runId = run.investigationId;
	const ended = await eventually(
		() => pl.investigation(runId),
		(run) => !["pending", "queued", "running"].includes(run.status),
		"the fake agent run to end",
		60_000,
	);
	expect(ended.status).toBe("completed");
	expect(existsSync(join(pl.fakeState, "prompts.jsonl"))).toBe(true);
}, 90_000);

afterAll(() => pl.dispose());

interface Commit {
	gen: number;
	through: number;
	acks: [string, number][];
	events: { ordinal: number; event: unknown }[];
}

async function replay(after: string, lastId?: string) {
	const res = await pl.fetchRaw(
		`/threads/${runId}/stream?v=2&after=${after}`,
		AbortSignal.timeout(4_000),
		lastId ? { "Last-Event-ID": lastId } : undefined,
	);
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toBe("text/event-stream");
	const frames = (await res.text()).split("\n\n");
	const commit = frames.find((frame) => frame.includes("event: commit"));
	return {
		id: commit?.match(/^id: (.*)$/m)?.[1],
		data: JSON.parse(commit?.match(/^data: (.*)$/m)?.[1] ?? "null") as Commit,
		done: frames.some((frame) => frame.includes("event: done")),
	};
}

describe("Thread stream wire", () => {
	it("replays the fake agent's committed events after query and Last-Event-ID cursors", async () => {
		const full = await replay("0.0");
		expect(full.done).toBe(true);
		expect(full.data.gen).toBe(0);
		const ordinals = full.data.events.map((event) => event.ordinal);
		expect(ordinals.slice(0, 3)).toEqual([1, 2, 3]);
		expect(full.id).toBe(`0.${full.data.through}`);
		expect(full.data.through).toBe(ordinals.at(-1));

		const query = await replay(`0.${ordinals[0]}`);
		expect(query).toEqual({
			id: full.id,
			done: true,
			data: {
				...full.data,
				events: full.data.events.filter((event) => event.ordinal > ordinals[0]),
				acks: full.data.acks.filter(([, ordinal]) => ordinal > ordinals[0]),
			},
		});
		const header = await replay(`0.${ordinals[0]}`, `0.${ordinals[1]}`);
		expect(header).toEqual({
			id: full.id,
			done: true,
			data: {
				...full.data,
				events: full.data.events.filter((event) => event.ordinal > ordinals[1]),
				acks: full.data.acks.filter(([, ordinal]) => ordinal > ordinals[1]),
			},
		});
	});

	it("the former stream path returns 404 for an existing thread", async () => {
		const res = await pl.fetchRaw(
			`/investigations/${runId}/stream?v=2`,
			AbortSignal.timeout(4_000),
		);
		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({
			message: `Cannot GET /api/investigations/${runId}/stream?v=2`,
		});
	});
});
