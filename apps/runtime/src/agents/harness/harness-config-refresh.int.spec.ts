// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { homePaths } from "../../host/config/index.js";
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

vi.setConfig({ testTimeout: 30_000 });

const INSTANCE = "cbbbbbbbbbbbbbbbbbbbbbbbb";

const answer = (model: string) => ({
	id: "codex",
	outcome: "answers-acp",
	detail: "answers ACP",
	hard: false,
	servedModel: model,
	effort: null,
	images: false,
	models: [{ id: model, name: model }],
});
const silent = { id: "codex", outcome: "no-answer", detail: "no answer", hard: false };

/** A promise the test settles, for a probe held open. */
function held<T>() {
	let settle!: (value: T) => void;
	const promise = new Promise<T>((resolve) => {
		settle = resolve;
	});
	return { promise, settle };
}

describe("a Settings read after the agent's config file changed", () => {
	const path = process.env.PATH;
	let dir: string;
	let rows: Map<string, string>;
	let instances: unknown[];
	let hosts: HarnessService[];

	beforeEach(() => {
		mocks.probeHarness.mockReset();
		dir = mkdtempSync(join(tmpdir(), "pl-config-refresh-"));
		for (const name of ["codex", "codex-acp"]) {
			writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n");
			chmodSync(join(dir, name), 0o755);
			writeFileSync(join(dir, `${name}.cmd`), "@exit /b 0\r\n");
		}
		process.env.PATH = [dir, path].join(delimiter);
		instances = [];
		hosts = [];
		rows = new Map([["HARNESS", JSON.stringify({ harness: "auto", configDirs: { codex: dir } })]]);
		writeFileSync(join(dir, "config.toml"), "a = 1\n");
	});
	afterEach(async () => {
		// A background check left running would take the next test's answer.
		for (const svc of hosts)
			await vi.waitFor(async () => {
				const { harnesses, instances } = await svc.getStatus();
				expect([...harnesses, ...instances].filter((a) => a.checking)).toEqual([]);
			});
		process.env.PATH = path;
		rmSync(dir, { recursive: true, force: true });
	});

	/** A host over the same stored rows; a second one is the host after a restart. */
	function host() {
		const prisma = {
			agentInstance: {
				findMany: async () => instances,
				findUnique: async () => instances[0] ?? null,
			},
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
		hosts.push(svc);
		return svc;
	}
	const codex = async (svc: HarnessService) => {
		const row = (await svc.getStatus()).harnesses.find((h) => h.id === "codex");
		return {
			source: row?.models.source,
			state: row?.models.state,
			ids: row?.models.source === "harness" ? row.models.entries.map((m) => m.id) : [],
			checking: row?.checking ?? false,
		};
	};
	const edit = () => writeFileSync(join(dir, "config.toml"), "a = 1\nmodel_provider = 'lab'\n");

	it("says it is checking on the read that saw the edit, then lists the new models", async () => {
		const svc = host();
		mocks.probeHarness.mockResolvedValueOnce(answer("old"));
		await svc.check("codex");
		expect(await codex(svc)).toEqual({ source: "harness", state: "confirmed", ids: ["old"], checking: false });
		const next = held<ReturnType<typeof answer>>();
		mocks.probeHarness.mockReturnValueOnce(next.promise);
		edit();
		expect(await codex(svc)).toEqual({ source: "harness", state: "stale", ids: ["old"], checking: true });
		next.settle(answer("new"));
		await vi.waitFor(async () =>
			expect(await codex(svc)).toEqual({ source: "harness", state: "confirmed", ids: ["new"], checking: false }),
		);
		expect(mocks.probeHarness).toHaveBeenCalledTimes(2);
	});

	it.each(["answers", "fails"])("says it is checking while the check is still reading its settings, until it %s", async (end) => {
		const svc = host();
		mocks.probeHarness.mockResolvedValueOnce(answer("old")).mockResolvedValueOnce(answer("new"));
		await svc.check("codex");
		const inner = svc as unknown as { probeInputs(inst: unknown): Promise<unknown> };
		const read = inner.probeInputs.bind(svc);
		const setup = held<void>();
		const warn = vi.spyOn(svc["logger"], "warn").mockImplementation(() => {});
		vi.spyOn(inner, "probeInputs").mockImplementationOnce(async (inst) => {
			await setup.promise;
			if (end === "fails") throw new Error("settings unreadable");
			return read(inst);
		});
		edit();
		expect(await codex(svc)).toEqual({ source: "harness", state: "stale", ids: ["old"], checking: true });
		expect(mocks.probeHarness).toHaveBeenCalledTimes(1);
		setup.settle();
		const after =
			end === "fails"
				? { source: "harness", state: "stale", ids: ["old"], checking: false }
				: { source: "harness", state: "confirmed", ids: ["new"], checking: false };
		await vi.waitFor(async () => expect(await codex(svc)).toEqual(after));
		expect(warn.mock.calls).toEqual(
			end === "fails" ? [["codex: check after a config edit failed: settings unreadable"]] : [],
		);
	});

	it("keeps a model's options, unconfirmed, after the edit", async () => {
		const svc = host();
		const options = [{ id: "fast", name: "Fast", type: "boolean", value: true }];
		mocks.probeHarness
			.mockResolvedValueOnce({ ...answer("old"), modelOptions: { old: { options } } })
			.mockResolvedValue(silent);
		await svc.check("codex", { model: "old" });
		const read = () => svc["models"].modelOptions("codex", "old");
		const before = read();
		expect([before?.options, before?.confirmed]).toEqual([options, true]);
		edit();
		await codex(svc);
		expect(read()).toEqual({ ...before, confirmed: false });
	});

	/** A busy machine can take over the default second to start a check. */
	const SLOW = { timeout: 15_000 };
	const offering = (model: string, models = [{ id: model, name: model }]) => ({
		...answer(model),
		models,
		modelOptions: { [model]: { options: [{ id: "fast", name: "Fast", type: "boolean", value: true }] } },
	});
	const confirmed = (svc: HarnessService, model: string) =>
		svc["models"].modelOptions("codex", model)?.confirmed;

	it.each(["before", "after"])("unconfirms a model whose check started before the edit and ended %s it, once a later check read another model", async (end) => {
		const svc = host();
		const first = held<ReturnType<typeof offering>>();
		mocks.probeHarness.mockReturnValueOnce(first.promise).mockResolvedValueOnce(offering("b"));
		const a = svc.check("codex", { model: "a" });
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(1), SLOW);
		if (end === "before") {
			first.settle(offering("a"));
			await a;
			expect(confirmed(svc, "a")).toBe(true);
		}
		edit();
		// Model checks of one login run in turn, so b starts once a ends.
		const b = svc.check("codex", { model: "b" });
		first.settle(offering("a"));
		await Promise.all([a, b]);
		expect([confirmed(svc, "a"), confirmed(svc, "b")]).toEqual([false, true]);
	});

	it("keeps a model's options unconfirmed when its check started before a read saw the edit and ends before the check that read started", async () => {
		const svc = host();
		mocks.probeHarness.mockResolvedValueOnce(offering("a"));
		await svc.check("codex", { model: "a" });
		const stale = held<ReturnType<typeof offering>>();
		const refresh = held<ReturnType<typeof answer>>();
		mocks.probeHarness.mockReturnValueOnce(stale.promise).mockReturnValueOnce(refresh.promise);
		const b = svc.check("codex", { model: "b" });
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(2), SLOW);
		edit();
		expect([(await codex(svc)).checking, confirmed(svc, "a")]).toEqual([true, false]);
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(3), SLOW);
		stale.settle(offering("b"));
		await b;
		expect([confirmed(svc, "a"), confirmed(svc, "b")]).toEqual([false, false]);
		refresh.settle(answer("b"));
	});

	it("unconfirms options after the edit and checks once more when the agent listed no models", async () => {
		const svc = host();
		mocks.probeHarness.mockResolvedValueOnce(offering("a", [])).mockResolvedValue(silent);
		await svc.check("codex", { model: "a" });
		expect([(await codex(svc)).checking, confirmed(svc, "a")]).toEqual([false, true]);
		edit();
		expect([(await codex(svc)).checking, confirmed(svc, "a")]).toEqual([true, false]);
		await vi.waitFor(async () => expect((await codex(svc)).checking).toBe(false), SLOW);
		expect(mocks.probeHarness).toHaveBeenCalledTimes(2);
	});

	it.each([
		["external", undefined],
		["isolated", INSTANCE],
	])("shows the %s login as checking while a check of one model runs", async (_, instance) => {
		instances = [{ id: INSTANCE, harness: "codex", label: "Work", createdAt: new Date("2026-01-01T00:00:00Z") }];
		const svc = host();
		const checking = async () => {
			const status = await svc.getStatus();
			return [
				status.harnesses.find((h) => h.id === "codex")?.checking ?? false,
				status.instances.find((i) => i.id === INSTANCE)?.checking ?? false,
			];
		};
		const open = held<ReturnType<typeof answer>>();
		mocks.probeHarness.mockReturnValueOnce(open.promise);
		const check = svc.check("codex", { model: "a", instance });
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(1), SLOW);
		expect(await checking()).toEqual([!instance, !!instance]);
		open.settle(answer("a"));
		await check;
		expect(await checking()).toEqual([false, false]);
	});

	it("keeps the old list, stale, when the check after the edit got no answer", async () => {
		const svc = host();
		mocks.probeHarness.mockResolvedValueOnce(answer("old")).mockResolvedValue(silent);
		await svc.check("codex");
		edit();
		await svc.check("codex");
		expect(await codex(svc)).toMatchObject({ source: "harness", state: "stale", ids: ["old"] });
	});

	it("checks again when the edit landed while a check was running", async () => {
		const svc = host();
		const first = held<ReturnType<typeof answer>>();
		mocks.probeHarness.mockReturnValueOnce(first.promise).mockResolvedValue(answer("new"));
		const running = svc.check("codex", { requireIsolation: true });
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(1));
		edit();
		const joined = svc.check("codex", { requireIsolation: true });
		first.settle(answer("old"));
		await Promise.all([running, joined]);
		expect((await codex(svc)).ids).not.toEqual(["old"]);
		await vi.waitFor(async () => expect((await codex(svc)).ids).toEqual(["new"]));
		expect(mocks.probeHarness).toHaveBeenCalledTimes(2);
	});

	it("marks a list restored at boot stale when the file changed while the host was down", async () => {
		const before = host();
		mocks.probeHarness.mockResolvedValueOnce(answer("old"));
		await before.check("codex");
		await vi.waitFor(() => expect(rows.get("HARNESS_CHECKS")).toContain('"old"'));
		const after = host();
		await (after as unknown as { restoreChecks(): Promise<void> }).restoreChecks();
		expect((await codex(after)).ids).toEqual(["old"]);
		edit();
		const last = host();
		await (last as unknown as { restoreChecks(): Promise<void> }).restoreChecks();
		mocks.probeHarness.mockResolvedValue(silent);
		expect(await codex(last)).toMatchObject({ source: "harness", state: "stale", ids: ["old"] });
	});

	it("refreshes an isolated instance from its own config.toml", async () => {
		instances = [{ id: INSTANCE, harness: "codex", label: "Work", createdAt: new Date("2026-01-01T00:00:00Z") }];
		const home = join(homePaths().agentInstance(INSTANCE), "home");
		mkdirSync(home, { recursive: true });
		const svc = host();
		const read = async () => (await svc.getStatus()).instances.find((i) => i.id === INSTANCE);
		mocks.probeHarness.mockResolvedValueOnce(answer("old"));
		await svc.check("codex", { instance: INSTANCE });
		expect((await read())?.models?.entries.map((m) => m.id)).toEqual(["old"]);
		const next = held<ReturnType<typeof answer>>();
		mocks.probeHarness.mockReturnValueOnce(next.promise);
		writeFileSync(join(home, "config.toml"), "model_provider = 'lab'\n");
		const seen = await read();
		expect([seen?.models?.state, seen?.checking]).toEqual(["stale", true]);
		next.settle(answer("new"));
		await vi.waitFor(async () =>
			expect((await read())?.models?.entries.map((m) => m.id)).toEqual(["new"]),
		SLOW);
	});
});
