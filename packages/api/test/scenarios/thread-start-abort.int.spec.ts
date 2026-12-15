// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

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

const PROBE_SETTLE_MS = 750;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
	const harness = await harnessService();
	const off = Object.fromEntries(HARNESS_IDS.filter((id) => id !== "opencode").map((id) => [id, true]));
	const settings = harness.updateSettings({ binaryPaths: { opencode: agent.binaryPath }, off });
	await vi.waitFor(() => expect(agent.spawns()).toBe(1), 20_000);
	return { agent, settings };
}

const body = (text: string) => ({ subject: { kind: "none" }, text, harness: "opencode" });

it("POST /threads aborted while ensureReady waits on the probe creates no thread or job, and the shared probe still finishes", async () => {
	const { agent, settings } = await heldProbe("abort-during-wait", "1.19.7");
	try {
		const before = await counts();
		const abort = new AbortController();
		const request = pl.fetchAs("POST", "/threads", body("abort during readiness"), abort.signal);
		const outcome = request.then(
			(res) => ({ aborted: false as const, status: res.status }),
			(err: unknown) => ({ aborted: true as const, name: (err as Error).name }),
		);
		await sleep(PROBE_SETTLE_MS);
		expect(agent.spawns()).toBe(1);
		abort.abort();
		expect(await outcome).toEqual({ aborted: true, name: "AbortError" });

		agent.release();
		// Watch past the start's own probe: a thread that the abort failed to stop appears several seconds after release.
		const deadline = Date.now() + 12_000;
		while (Date.now() < deadline) {
			expect(await counts()).toEqual(before);
			await sleep(500);
		}
		// The held probe is shared with Settings: the abort must not have cancelled it.
		await expect(settings).resolves.toBeDefined();
		const harness = await harnessService();
		await vi.waitFor(async () => expect((await harness.getStatus()).harnesses.find(({ id }) => id === "opencode")?.checked).toMatchObject({ outcome: "answers-acp", version: "1.19.7" }), 10_000);
	} finally {
		agent.release();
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
		return undefined as never;
	});
	try {
		const start = (threads.start as (input: unknown, tree?: unknown, signal?: AbortSignal) => Promise<unknown>).call(
			threads,
			body("abort after readiness"),
			undefined,
			abort.signal,
		);
		await expect(start).rejects.toMatchObject({ name: "AbortError" });
		expect(compose).toHaveBeenCalledTimes(1);
		await sleep(PROBE_SETTLE_MS);
		expect(await counts()).toEqual(before);
	} finally {
		compose.mockRestore();
	}
});

it("ThreadsService.start with an already aborted signal never probes or writes", async () => {
	const threads = await threadsService();
	const before = await counts();
	const start = (threads.start as (input: unknown, tree?: unknown, signal?: AbortSignal) => Promise<unknown>).call(
		threads,
		body("already aborted"),
		undefined,
		AbortSignal.abort(),
	);
	await expect(start).rejects.toMatchObject({ name: "AbortError" });
	await sleep(PROBE_SETTLE_MS);
	expect(await counts()).toEqual(before);
});
