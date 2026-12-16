// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { HARNESS_IDS } from "@prismalens/config/harness";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import type { HarnessService } from "../../src/core/harness/harness.service.js";
import type { ReferencesService } from "../../src/modules/references/references.service.js";
import type { ThreadsService } from "../../src/modules/threads/threads.service.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });
const pl = new ScenarioApp();
beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

// Loaded after boot: the config must be read once the scenario workspace is set.
async function service<T>(load: () => Promise<Record<string, unknown>>, name: string): Promise<T> {
	const found = pl.resolve<T>((await load())[name]);
	if (!found) throw new Error(`${name} is not provided`);
	return found;
}
const harnessService = () => service<HarnessService>(() => import("../../src/core/harness/harness.service.js"), "HarnessService");
const threadsService = () => service<ThreadsService>(() => import("../../src/modules/threads/threads.service.js"), "ThreadsService");
const referencesService = () => service<ReferencesService>(() => import("../../src/modules/references/references.service.js"), "ReferencesService");

/** A fake OpenCode whose every ACP launch is logged to `spawns.log` and held while `gate` exists. */
function gatedAgent(name: string, version: string) {
	const bin = join(pl.workspace, name);
	mkdirSync(bin);
	const [path] = installFakeAgent(bin, { binaries: ["opencode"], version });
	const binaryPath = process.platform === "win32" ? `${path}.cmd` : (path as string);
	const counter = join(bin, "count-acp-spawns.mjs");
	copyFileSync(new URL("../../src/core/harness/__fixtures__/count-acp-spawns.mjs", import.meta.url), counter);
	const script = readFileSync(binaryPath, "utf8");
	const entry = `"${process.execPath}" `;
	if (!script.includes(entry)) throw new Error("Fake OpenCode entry point is missing");
	writeFileSync(binaryPath, script.replace(entry, () => `${entry}--import "${pathToFileURL(counter).href}" `));
	const log = join(bin, "spawns.log");
	return {
		binaryPath,
		hold: () => writeFileSync(join(bin, "gate"), ""),
		release: () => writeFileSync(join(bin, "release"), ""),
		spawns: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0),
	};
}

async function counts() {
	const db = await pl.prisma();
	return { investigations: await db.investigation.count(), jobs: await db.job.count() };
}

/** Point opencode at a new, gated binary: the settings write starts a probe that ensureReady will join, held at the gate. */
async function heldProbe(name: string, version: string) {
	const agent = gatedAgent(name, version);
	agent.hold();
	const off = Object.fromEntries(HARNESS_IDS.filter((id) => id !== "opencode").map((id) => [id, true]));
	const settings = await pl.api<{ canEditRuntime: boolean; binaryPaths: { opencode: string } }>("/settings/harness", {
		method: "PATCH",
		body: { binaryPaths: { opencode: agent.binaryPath }, off },
	});
	expect(settings.canEditRuntime).toBe(true);
	expect(settings.binaryPaths.opencode).toBe(agent.binaryPath);
	await vi.waitFor(() => expect(agent.spawns()).toBe(1), 20_000);
	return agent;
}

const body = (text: string) => ({ subject: { kind: "none" }, text, harness: "opencode" } as const);

it("POST /threads aborted while ensureReady waits on the probe creates no thread or job, and the shared probe still finishes", async () => {
	const agent = await heldProbe("abort-during-wait", "1.19.7");
	try {
		const before = await counts();
		const abort = new AbortController();
		const harness = await harnessService();
		const ready = vi.spyOn(harness, "ensureReady");
		const start = vi.spyOn(await threadsService(), "start");
		const request = pl.fetchAs("POST", "/threads", body("abort during readiness"), abort.signal);
		const outcome = request.then(
			(res) => ({ aborted: false as const, status: res.status }),
			(err: unknown) => ({ aborted: true as const, name: (err as Error).name }),
		);
		await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(1), 10_000);
		expect(agent.spawns()).toBe(1);
		abort.abort();
		expect(await outcome).toEqual({ aborted: true, name: "AbortError" });

		const signal = start.mock.calls[0]?.[2];
		await vi.waitFor(() => expect(signal?.aborted).toBe(true));
		agent.release();
		await expect(start.mock.results[0]?.value).rejects.toBe(signal?.reason);
		expect(await counts()).toEqual(before);
		expect(agent.spawns()).toBe(1);
		await vi.waitFor(async () => expect((await harness.getStatus()).harnesses.find(({ id }) => id === "opencode")?.checked).toMatchObject({ outcome: "answers-acp", version: "1.19.7" }), 10_000);
	} finally {
		agent.release();
		vi.restoreAllMocks();
	}
});

it("ThreadsService.start refuses with an abort and writes nothing when the signal fires between readiness and creation", async () => {
	const threads = await threadsService();
	const references = await referencesService();
	const before = await counts();
	const abort = new AbortController();
	// compose runs right after the readiness answer and before the thread is written.
	const compose = vi.spyOn(references, "compose").mockImplementationOnce(async () => {
		abort.abort();
		return undefined;
	});
	try {
		const start = threads.start(
			body("abort after readiness"),
			undefined,
			abort.signal,
		);
		await expect(start).rejects.toMatchObject({ name: "AbortError" });
		expect(compose).toHaveBeenCalledTimes(1);
		expect(await counts()).toEqual(before);
	} finally {
		compose.mockRestore();
	}
});

it("ThreadsService.start with an already aborted signal never probes or writes", async () => {
	const threads = await threadsService();
	const before = await counts();
	const ready = vi.spyOn(await harnessService(), "ensureReady");
	const start = threads.start(
		body("already aborted"),
		undefined,
		AbortSignal.abort(),
	);
	await expect(start).rejects.toMatchObject({ name: "AbortError" });
	expect(ready).not.toHaveBeenCalled();
	ready.mockRestore();
	expect(await counts()).toEqual(before);
});

it("ThreadsService.start aborted inside the transaction after the job is enqueued rejects with the abort reason and writes nothing", async () => {
	const agent = await heldProbe("abort-after-enqueue", "1.19.6");
	agent.release();
	const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
	const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService);
	if (!dispatch) throw new Error("DispatchService is not provided");
	const threads = await threadsService();
	const before = await counts();
	const abort = new AbortController();
	const reason = new Error("cancelled after enqueue");
	const real = dispatch.enqueueThreadJob.bind(dispatch);
	const enqueue = vi.spyOn(dispatch, "enqueueThreadJob").mockImplementationOnce(async (data, tx) => {
		const jobId = await real(data, tx);
		abort.abort(reason);
		return jobId;
	});
	try {
		await expect(threads.start(body("abort after enqueue"), undefined, abort.signal)).rejects.toBe(reason);
		expect(enqueue).toHaveBeenCalledTimes(1);
		expect(await counts()).toEqual(before);
	} finally {
		enqueue.mockRestore();
	}
});

it("POST /threads retried with the same attemptId after its admitted response was lost returns the same thread and job and writes nothing more", async () => {
	const agent = await heldProbe("retry-lost-response", "1.19.7");
	agent.release();
	const threads = await threadsService();
	const before = await counts();
	const input = { ...body("retry after lost response"), attemptId: randomUUID() };
	const abort = new AbortController();
	const real = threads.start.bind(threads);
	let admitted: { investigationId: string; jobId: string } | undefined;
	// The answer is held until the server has seen the cancel, so the client can never receive it.
	const start = vi.spyOn(threads, "start").mockImplementationOnce(async (...args) => {
		const result = await real(...args);
		admitted = { investigationId: result.investigationId, jobId: result.jobId };
		abort.abort();
		const signal = args[2];
		if (!signal) throw new Error("Missing request signal");
		if (!signal.aborted) await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
		return result;
	});
	try {
		await expect(pl.fetchAs("POST", "/threads", input, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
		const after = { investigations: before.investigations + 1, jobs: before.jobs + 1 };
		expect(await counts()).toEqual(after);

		const retried = await pl.api<{ investigationId: string; jobId: string }>("/threads", { method: "POST", body: input });

		expect({ investigationId: retried.investigationId, jobId: retried.jobId }).toEqual(admitted);
		expect(await counts()).toEqual(after);
	} finally {
		start.mockRestore();
	}
});
