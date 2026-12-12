// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { THREAD_RECORDS_PATH } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 10_000 });

const pl = new ScenarioApp();
let runId: string;

beforeAll(async () => {
	await pl.boot();
	const incident = await pl.api<{ id: string }>("/incidents", {
		method: "POST",
		body: { title: "Thread stream replay" },
	});
	const run = await pl.api<{ id: string }>(THREAD_RECORDS_PATH, {
		method: "POST",
		body: { incidentId: incident.id },
	});
	runId = run.id;

	const { InvestigationsService } = await import(
		"../../src/modules/investigations/investigations.service.js"
	);
	const investigations = pl.resolve<InstanceType<typeof InvestigationsService>>(
		InvestigationsService,
	);
	if (!investigations) throw new Error("The app did not provide InvestigationsService");

	// Feed the same event writer the agent uses, with a fixed commit sequence.
	await investigations.appendEvents(runId, [1, 2, 3].map((seq) => ({
		kind: "error",
		runId,
		branchId: "main",
		path: [],
		seq,
		ts: "2026-07-05T00:00:00.000Z",
		message: `Example event ${seq}`,
	})));
	await investigations.updateStatusInternal(runId, "failed");
}, 90_000);

afterAll(() => pl.dispose());

describe("Thread stream wire", () => {
	it.each([
		["full replay", "0.0", undefined, [1, 2, 3]],
		["query cursor", "0.1", undefined, [2, 3]],
		["Last-Event-ID ahead of the query cursor", "0.1", "0.2", [3]],
	])("replays committed generation and ordinals using %s", async (_, after, lastId, ordinals) => {
		const res = await pl.fetchRaw(
			`/threads/${runId}/stream?v=2&after=${after}`,
			AbortSignal.timeout(4_000),
			lastId ? { "Last-Event-ID": lastId } : undefined,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("text/event-stream");
		const frames = (await res.text()).split("\n\n");
		const commit = frames.find((frame) => frame.includes("event: commit"));
		expect(commit?.match(/^id: (.*)$/m)?.[1]).toBe("0.3");
		const data = JSON.parse(commit?.match(/^data: (.*)$/m)?.[1] ?? "null");
		expect(data).toMatchObject({
			gen: 0,
			through: 3,
			acks: ordinals.map((ordinal) => [`main:${ordinal}`, ordinal]),
			events: ordinals.map((ordinal) => ({
				ordinal,
				event: { message: `Example event ${ordinal}` },
			})),
		});
		expect(frames.some((frame) => frame.includes("event: done"))).toBe(true);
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
