// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger, type LoggerService } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import { HarnessProbeService } from "./harness-probe.service.js";
import { HarnessService } from "./harness.service.js";

const mocks = vi.hoisted(() => ({ probeHarness: vi.fn() }));

vi.mock("../engine/index.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../engine/index.js")>()),
	probeHarness: mocks.probeHarness,
}));

const answered = {
	id: "claude-code",
	outcome: "answers-acp",
	detail: "answers ACP through the adapter PrismaLens ships",
	hard: false,
	servedModel: "default",
	effort: null,
	images: true,
};

/** Every line any Nest logger writes while `run` is at work, as "level: message". */
async function logged(run: () => Promise<unknown>): Promise<string[]> {
	const lines: string[] = [];
	const at = (level: string) => (message: unknown) => void lines.push(`${level}: ${message}`);
	const capture: LoggerService = {
		log: at("log"),
		warn: at("warn"),
		error: at("error"),
		debug: at("debug"),
		verbose: at("verbose"),
		fatal: at("fatal"),
	};
	Logger.overrideLogger(capture);
	try {
		await run();
	} finally {
		Logger.overrideLogger(new Logger());
	}
	return lines;
}

describe("HarnessProbeService.check signed out (w8-9)", () => {
	let models: HarnessModelsService;
	let svc: HarnessProbeService;
	beforeEach(() => {
		models = new HarnessModelsService();
		svc = new HarnessProbeService(models);
	});

	it("records a handshake the agent says is signed out as sign-in-needed", async () => {
		mocks.probeHarness.mockResolvedValue({ ...answered, signedOut: true });
		const result = await svc.check("claude-code");
		expect(result).toMatchObject({
			outcome: "sign-in-needed",
			detail: "sign in needed",
		});
		expect(models.checked("claude-code")).toMatchObject({
			outcome: "sign-in-needed",
			detail: "sign in needed",
		});
	});

	it("keeps answers-acp when signed in or when the agent pushed nothing", async () => {
		for (const signedOut of [false, undefined]) {
			mocks.probeHarness.mockResolvedValue({ ...answered, signedOut });
			expect((await svc.check("claude-code")).outcome).toBe("answers-acp");
			expect(models.checked("claude-code")?.outcome).toBe("answers-acp");
		}
	});

	it("older probe resolving after a newer one does not overwrite it (#1171)", async () => {
		let resolve1!: (v: unknown) => void;
		let resolve2!: (v: unknown) => void;
		mocks.probeHarness
			.mockImplementationOnce(() => new Promise((r) => { resolve1 = r; }))
			.mockImplementationOnce(() => new Promise((r) => { resolve2 = r; }));
		const p1 = svc.check("claude-code", undefined, undefined, 1);
		const p2 = svc.check("claude-code", undefined, undefined, 2);
		resolve2({ ...answered, detail: "check from probe 2" });
		await p2;
		expect(models.checked("claude-code")?.detail).toBe("check from probe 2");
		resolve1({ ...answered, detail: "check from probe 1" });
		await p1;
		expect(models.checked("claude-code")?.detail).toBe("check from probe 2");
	});

	it("publishes nothing when guard key differs from current key (#1171)", async () => {
		mocks.probeHarness.mockResolvedValue({ ...answered, detail: "guard check" });
		const guard = { key: "old-key", current: () => "new-key" };
		const lines = await logged(() => svc.check("claude-code", undefined, guard));
		expect(models.checked("claude-code")).toBeNull();
		expect(lines).toEqual([
			"log: Claude Code: a readiness check's result was not kept, because the agent's program or settings read differently after it",
		]);
	});

	it("says nothing of a result dropped because its instance was removed", async () => {
		mocks.probeHarness.mockResolvedValue(answered);
		const lines = await logged(() =>
			svc.check("claude-code", undefined, { key: "key", current: () => null }),
		);
		expect(models.checked("claude-code")).toBeNull();
		expect(lines).toEqual([]);
	});

	it("a late check of one instance leaves the other's verdict", async () => {
		let finish!: (value: unknown) => void;
		let runtimeKey = "old";
		mocks.probeHarness
			.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
			.mockResolvedValueOnce({ ...answered, detail: "instance B ready" });
		const a = svc.check("claude-code", undefined, { key: "old", current: () => runtimeKey }, 1, { key: "instance-a" });
		const b = await svc.check("claude-code", undefined, undefined, 1, { key: "instance-b" });
		expect(b).toMatchObject({ agentInstance: "instance-b", detail: "instance B ready" });
		const verdict = models.checked("instance-b");
		expect(verdict).toMatchObject({ outcome: "answers-acp", detail: "instance B ready" });
		runtimeKey = "new";
		finish({ ...answered, detail: "stale instance A" });
		expect(await a).toMatchObject({ agentInstance: "instance-a", detail: "stale instance A" });
		expect(models.checked("instance-a")).toBeNull();
		expect(models.checked("instance-b")).toEqual(verdict);
	});

	it("pass then no-answer keeps outcome as answers-acp with lastTry set (#1171)", async () => {
		mocks.probeHarness.mockResolvedValueOnce({
			...answered,
			outcome: "answers-acp",
			models: [{ id: "model-1", name: "Model 1" }],
		});
		await svc.check("claude-code");
		expect(models.checked("claude-code")?.outcome).toBe("answers-acp");
		expect(
			models.modelsFor("claude-code")?.entries.map((e) => e.id),
		).toContain("model-1");

		mocks.probeHarness.mockResolvedValueOnce({
			id: "claude-code",
			outcome: "no-answer",
			detail: "probe timed out",
			hard: false,
		});
		await svc.check("claude-code");
		const c = models.checked("claude-code");
		expect(c?.outcome).toBe("answers-acp");
		expect(c?.lastTry).toEqual({
			at: expect.any(String),
			outcome: "no-answer",
			detail: "probe timed out",
		});
		expect(
			models.modelsFor("claude-code")?.entries.map((e) => e.id),
		).toContain("model-1");

		const freshModels = new HarnessModelsService();
		const freshSvc = new HarnessProbeService(freshModels);
		mocks.probeHarness.mockResolvedValueOnce({
			id: "claude-code",
			outcome: "no-answer",
			detail: "probe timed out",
			hard: false,
		});
		await freshSvc.check("claude-code");
		const fresh = freshModels.checked("claude-code");
		expect(fresh?.outcome).toBe("no-answer");
		expect(fresh?.lastTry).toBeNull();
	});
});

describe("the options each model offers, through HarnessService.check", () => {
	const ISOLATED = "caaaaaaaaaaaaaaaaaaaaaaaa";
	const T1 = "2026-03-01T10:00:00.000Z";
	const T2 = "2026-03-01T11:00:00.000Z";
	const VERSIONS = { version: "1.0.0", companionVersion: "2.0.0" };
	const options = (value: string) => [
		{ id: "effort", name: "Effort", type: "select", value, choices: [{ id: value, name: value }] },
	];
	const kept = (value: string, over: object = {}) => ({
		options: options(value),
		at: T1,
		...VERSIONS,
		confirmed: true,
		// The stamp of a login with no config file.
		config: "-",
		...over,
	});

	/** What the engine answers: the asked model's options, `value` telling the answers apart. */
	const answer = (model?: string, value = model ?? "", over: object = {}) => ({
		id: "codex",
		outcome: "answers-acp",
		detail: "answers ACP",
		hard: false,
		servedModel: "served",
		effort: null,
		images: false,
		...VERSIONS,
		...(model
			? { modelOptions: { [model]: { options: options(value) } }, modelCheck: { model, outcome: "read" } }
			: {}),
		...over,
	});
	const answers = () =>
		mocks.probeHarness.mockImplementation(async (_id, opts: { model?: string }) => answer(opts.model));

	let rows: Map<string, string>;
	let dir: string;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(T1));
		mocks.probeHarness.mockReset();
		dir = mkdtempSync(join(tmpdir(), "pl-model-options-"));
		rows = new Map([["HARNESS", JSON.stringify({ harness: "auto", configDirs: { codex: dir } })]]);
	});
	afterEach(() => {
		vi.useRealTimers();
		rmSync(dir, { recursive: true, force: true });
	});

	/** A host over the stored rows; a second one is the host after a restart. */
	function host() {
		const login = { id: ISOLATED, harness: "codex", label: "Isolated", createdAt: new Date("2026-01-01T00:00:00Z") };
		const prisma = {
			agentInstance: { findMany: async () => [login], findUnique: async () => login },
			setting: {
				findUnique: async ({ where }: { where: { key: string } }) => {
					const value = rows.get(where.key);
					return value === undefined ? null : { key: where.key, value, type: "json" };
				},
				upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => {
					rows.set(where.key, create.value);
				},
			},
			$transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
		};
		const models = new HarnessModelsService();
		const svc = new HarnessService(prisma as unknown as PrismaService, models, new HarnessProbeService(models));
		return { svc, models };
	}

	it("keeps each model's options and each login's own", async () => {
		const { svc, models } = host();
		mocks.probeHarness.mockResolvedValueOnce(answer("m-a", "external-a"));
		const first = await svc.check("codex", { model: "m-a" });
		expect(first.modelOptions).toEqual({ "m-a": { options: options("external-a") } });
		expect(first.modelCheck).toEqual({ model: "m-a", outcome: "read" });
		mocks.probeHarness.mockResolvedValueOnce(answer("m-b", "external-b"));
		await svc.check("codex", { model: "m-b" });
		mocks.probeHarness.mockResolvedValueOnce(answer("m-a", "isolated-a"));
		await svc.check("codex", { instance: ISOLATED, model: "m-a" });

		expect(models.modelOptions("codex", "m-a")).toEqual(kept("external-a"));
		expect(models.modelOptions("codex", "m-b")).toEqual(kept("external-b"));
		expect(models.modelOptions(ISOLATED, "m-a")).toEqual(kept("isolated-a"));
		expect(models.modelOptions(ISOLATED, "m-b")).toBeNull();
	});

	it("keeps the context windows listed with a model's options", async () => {
		const { svc, models } = host();
		const contextWindows = [{ model: "sonnet", name: "200k" }, { model: "sonnet[1m]", name: "1M" }];
		mocks.probeHarness.mockResolvedValueOnce(
			answer("sonnet", "low", { modelOptions: { sonnet: { options: [], contextWindows } } }),
		);
		await svc.check("codex", { model: "sonnet" });
		expect(models.modelOptions("codex", "sonnet")).toEqual({ ...kept("low"), options: [], contextWindows });
	});

	it.each([
		["the agent's version", { version: "1.1.0" }],
		["its CLI's version", { companionVersion: "2.1.0" }],
	])("unconfirms kept options once a later check reads a change in %s, until that model is read again", async (_, change) => {
		const { svc, models } = host();
		answers();
		await svc.check("codex", { model: "m-a" });
		mocks.probeHarness.mockResolvedValueOnce(answer("m-b", "m-b", change));
		await svc.check("codex", { model: "m-b" });
		expect(models.modelOptions("codex", "m-a")).toEqual(kept("m-a", { confirmed: false }));
		expect(models.modelOptions("codex", "m-b")).toEqual(kept("m-b", change));

		vi.setSystemTime(new Date(T2));
		mocks.probeHarness.mockResolvedValueOnce(answer("m-a", "again", change));
		await svc.check("codex", { model: "m-a" });
		expect(models.modelOptions("codex", "m-a")).toEqual(kept("again", { at: T2, ...change }));
	});

	it.each(["refused", "no-model-option"])("unconfirms a model's old options when a later check of it ends %s", async (outcome) => {
		const { svc, models } = host();
		answers();
		await svc.check("codex", { model: "m-a" });
		await svc.check("codex", { model: "m-b" });
		const modelCheck = { model: "m-a", outcome, detail: "the agent stayed on served" };
		mocks.probeHarness.mockResolvedValueOnce(answer(undefined, "", { modelCheck }));
		const result = await svc.check("codex", { model: "m-a" });
		expect(result.modelCheck).toEqual(modelCheck);
		expect(models.modelOptions("codex", "m-a")).toEqual(kept("m-a", { confirmed: false }));
		expect(models.modelOptions("codex", "m-b")).toEqual(kept("m-b"));
	});

	it("starts a second model's check on one login only after the first ends, and another login's at once", async () => {
		const { svc, models } = host();
		const settle = new Map<string, () => void>();
		mocks.probeHarness.mockImplementation(
			(_id, opts: { model?: string; instanceHome?: string }) =>
				new Promise((resolve) => {
					settle.set(`${opts.instanceHome ? ISOLATED : "codex"}:${opts.model}`, () => resolve(answer(opts.model)));
				}),
		);
		const first = svc.check("codex", { model: "m-a" });
		const second = svc.check("codex", { model: "m-b" });
		const other = svc.check("codex", { instance: ISOLATED, model: "m-b" });
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(2), { timeout: 500 });
		expect([...settle.keys()]).toEqual(["codex:m-a", `${ISOLATED}:m-b`]);
		// Waiting moves the faked clock.
		vi.setSystemTime(new Date(T1));
		settle.get("codex:m-a")?.();
		await first;
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(3), { timeout: 500 });
		expect([...settle.keys()]).toEqual(["codex:m-a", `${ISOLATED}:m-b`, "codex:m-b"]);
		vi.setSystemTime(new Date(T1));
		settle.get("codex:m-b")?.();
		settle.get(`${ISOLATED}:m-b`)?.();
		await Promise.all([second, other]);
		expect(models.modelOptions("codex", "m-a")).toEqual(kept("m-a"));
		expect(models.modelOptions("codex", "m-b")).toEqual(kept("m-b"));
	});

	it("starts one probe for two callers naming the same model", async () => {
		const { svc } = host();
		answers();
		const both = await Promise.all([
			svc.check("codex", { model: "m-a" }),
			svc.check("codex", { model: "m-a" }),
		]);
		expect(mocks.probeHarness.mock.calls.map(([, opts]) => opts.model)).toEqual(["m-a"]);
		expect(both.map((r) => r.modelCheck)).toEqual([
			{ model: "m-a", outcome: "read" },
			{ model: "m-a", outcome: "read" },
		]);
	});

	it("saves both logins' options in HARNESS_CHECKS and loads them after a restart", async () => {
		const before = host();
		answers();
		await before.svc.check("codex", { model: "m-a" });
		await before.svc.check("codex", { instance: ISOLATED, model: "m-b" });
		const saved = () => JSON.parse(rows.get("HARNESS_CHECKS") ?? "{}").modelOptions;
		await vi.waitFor(() =>
			expect(saved()).toEqual({ codex: { "m-a": kept("m-a") }, [ISOLATED]: { "m-b": kept("m-b") } }),
			{ timeout: 500 },
		);
		const after = host();
		await after.svc["restoreChecks"]();
		expect(after.models.modelOptions("codex", "m-a")).toEqual(kept("m-a"));
		expect(after.models.modelOptions(ISOLATED, "m-b")).toEqual(kept("m-b"));
	});

	it("loads a live isolated login's options, unconfirmed, when no isolated login has a saved check", async () => {
		const before = host();
		answers();
		await before.svc.check("codex", { model: "m-a" });
		await before.svc.check("codex", { instance: ISOLATED, model: "m-b" });
		before.models.forget(ISOLATED);
		rows.set("HARNESS_CHECKS", JSON.stringify(before.models.snapshot()));
		const after = host();
		await after.svc["restoreChecks"]();
		expect(after.models.checked(ISOLATED)).toBeNull();
		expect(after.models.modelOptions(ISOLATED, "m-b")).toEqual(kept("m-b", { confirmed: false }));
		expect(after.models.modelOptions("codex", "m-a")).toEqual(kept("m-a"));
	});
});
