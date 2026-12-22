// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applied,
	BATCH,
	BATCH_2,
	byId,
	clearToasts,
	counted,
	later,
	press,
	refuse,
	region,
	settle,
	THREAD,
	Toasts,
	until,
} from "@/test/batch";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { AgentBatchToasts, useAlsoStop } from "./batch-toast";

vi.setConfig({ testTimeout: 20_000 });
afterEach(clearToasts);

async function alsoStop(api: ApiMap, threads = 2) {
	const counts: unknown[] = [];
	const applies: string[] = [];
	let run: () => Promise<unknown> = async () => {};
	function Probe() {
		run = useAlsoStop(THREAD);
		return null;
	}
	await renderWithApp(
		<Toasts>
			<Probe />
		</Toasts>,
		{
			api: {
				"threads.countBatch": (req: ApiRequest) => {
					counts.push(req.body);
					return counted("stop", threads);
				},
				"threads.applyBatch": (req: ApiRequest) => {
					applies.push(req.params.batchId as string);
					return applied("stop");
				},
				...api,
			},
		},
	);
	await act(async () => {
		await run();
	});
	await settle();
	return { counts, applies };
}

describe("Also stop", () => {
	it("counts what the thread started and offers to stop that many, applying nothing", async () => {
		const { counts, applies } = await alsoStop({});
		await until(() => !!byId("also-stop"));
		expect(counts).toEqual([{ action: "stop", filter: { startedBy: THREAD } }]);
		expect(byId("also-stop")?.textContent).toBe("Also stop 2");
		expect(applies).toEqual([]);
	});

	it("applies the counted batch when pressed", async () => {
		const { applies } = await alsoStop({});
		await until(() => !!byId("also-stop"));
		await press(byId("also-stop"));
		await until(() => applies.length > 0);
		await settle();
		expect(applies).toEqual([BATCH]);
		expect(region()).not.toContain("Not stopped");
	});

	it("raises no toast when the thread started nothing", async () => {
		const { applies } = await alsoStop({}, 0);
		expect([region(), !!byId("also-stop"), applies]).toEqual(["", false, []]);
	});

	it("raises no toast when the count fails", async () => {
		const { applies } = await alsoStop({
			"threads.countBatch": refuse("Count is unavailable"),
		});
		expect([region(), !!byId("also-stop"), applies]).toEqual(["", false, []]);
	});

	it("says Not stopped when the apply fails", async () => {
		await alsoStop({ "threads.applyBatch": refuse("The host refused") });
		await until(() => !!byId("also-stop"));
		await press(byId("also-stop"));
		await until(() => region().includes("Not stopped"));
		expect(region()).toContain("The host refused");
	});

	it("says Not stopped when the apply refuses every thread", async () => {
		await alsoStop({ "threads.applyBatch": applied("stop", "refused") });
		await until(() => !!byId("also-stop"));
		await press(byId("also-stop"));
		await until(() => region().includes("Not stopped"));
	});
});

const batch = (batchId: string, done = 2) => ({
	batchId,
	action: "archive",
	byThread: THREAD,
	done,
	undoUntil: later(),
});

async function agentToasts(
	batches: () => object[],
	via: "local" | null = "local",
	api: ApiMap = {},
) {
	let asked = 0;
	const undos: string[] = [];
	const app = await renderWithApp(
		<Toasts>
			<AgentBatchToasts />
		</Toasts>,
		{
			api: {
				"operator.whoami": { via, scopes: [], reason: null },
				"threads.undoableBatches": () => {
					asked++;
					return { batches: batches() };
				},
				"threads.undoBatch": (req: ApiRequest) => {
					undos.push(req.params.batchId as string);
					return { batchId: req.params.batchId, restored: 2 };
				},
				...api,
			},
		},
	);
	return { app, undos, asked: () => asked };
}

const PREFIX = "An agent changed threads: ";

describe("the toast for what an agent changed", () => {
	it("says an agent changed threads and undoes that batch", async () => {
		const { undos } = await agentToasts(() => [batch(BATCH)]);
		await until(() => !!byId("batch-undo"));
		expect(region().startsWith(PREFIX)).toBe(true);
		await press(byId("batch-undo"));
		await until(() => undos.length > 0);
		expect(undos).toEqual([BATCH]);
	});

	it("is shown once per batch, not again when the list answers again", async () => {
		const { app, asked } = await agentToasts(() => [batch(BATCH)]);
		await until(() => !!byId("batch-undo"));
		await clearToasts();
		await until(() => !byId("batch-undo"));
		const before = asked();
		await act(async () => {
			await app.queryClient.refetchQueries();
		});
		await settle(200);
		expect(asked()).toBeGreaterThan(before);
		expect([region(), !!byId("batch-undo")]).toEqual(["", false]);
	});

	it("is shown for a batch that appears in a later answer", async () => {
		let list = [batch(BATCH)];
		const { app, undos } = await agentToasts(() => list);
		await until(() => !!byId("batch-undo"));
		await clearToasts();
		list = [batch(BATCH), batch(BATCH_2)];
		await act(async () => {
			await app.queryClient.refetchQueries();
		});
		await until(() => !!byId("batch-undo"));
		await press(byId("batch-undo"));
		await until(() => undos.length > 0);
		expect(undos).toEqual([BATCH_2]);
	});

	it("offers an Undo for each of two batches in one answer", async () => {
		const { undos } = await agentToasts(() => [batch(BATCH), batch(BATCH_2)]);
		await until(() => !!byId("batch-undo"));
		for (let i = 0; i < 2; i++) {
			const undo = byId("batch-undo");
			if (!undo) break;
			await press(undo);
			await settle(300);
		}
		expect([...undos].sort()).toEqual([BATCH, BATCH_2]);
	});

	it("says Not undone when the Undo is refused", async () => {
		await agentToasts(() => [batch(BATCH)], "local", {
			"threads.undoBatch": refuse("Too late to undo"),
		});
		await until(() => !!byId("batch-undo"));
		await press(byId("batch-undo"));
		await until(() => region().includes("Not undone"));
		expect(region()).toContain("Too late to undo");
	});

	it("never asks for the list while signed out", async () => {
		const { app, asked } = await agentToasts(() => [batch(BATCH)], null);
		await until(() => app.calls.includes("operator.whoami"));
		await settle(300);
		expect([asked(), region()]).toEqual([0, ""]);
	});
});
