// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessId } from "@prismalens/wire/config/harness";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import { HarnessProbeService } from "./harness-probe.service.js";
import { HarnessService } from "./harness.service.js";

// Only the ACP handshake is faked; selection, checks and status are the real services.
const probeHarness = vi.hoisted(() => vi.fn());
vi.mock("../engine/index.js", async (original) => ({
	...(await original<typeof import("../engine/index.js")>()),
	probeHarness,
}));

const OPUS = "anthropic/claude-opus-5-6";
const GEMINI = "google/gemini-4-neon";
const WORK = "caaaaaaaaaaaaaaaaaaaaaaaa";
const FREE = "opencode/deepseek-v4.1-flash-free";

// OpenCode's login list is unread unless a test says otherwise, so a ready Claude Code outranks it.
let logins: string[] | undefined;

const credentials = {
	encryptToBase64: (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64"),
	decryptFromBase64: (c: string) => JSON.parse(Buffer.from(c, "base64").toString()),
};

function world(store: Record<string, { value: string }> = {}) {
	const work = { id: WORK, harness: "claude-code", label: "Work", createdAt: new Date("2026-01-01T00:00:00Z") };
	const prisma = {
		agentInstance: {
			findMany: async () => [work],
			findUnique: async ({ where }: { where: { id: string } }) => (where.id === WORK ? work : null),
		},
		setting: {
			findUnique: async ({ where }: { where: { key: string } }) => store[where.key] ?? null,
			upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => {
				store[where.key] = { value: create.value };
			},
		},
		$transaction: (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(prisma),
	};
	const models = new HarnessModelsService();
	const svc = new HarnessService(
		prisma as unknown as PrismaService,
		models,
		new HarnessProbeService(models),
		credentials as never,
	);
	return { svc, store };
}

/** A new process on the same database, its kept checks loaded as at boot. */
async function restarted(store: Record<string, { value: string }>) {
	const { svc } = world(store);
	await (svc as unknown as { restoreChecks(): Promise<void> }).restoreChecks();
	return svc;
}

async function checkedWorld() {
	const w = world();
	await w.svc.check("claude-code");
	await w.svc.check("opencode");
	return w;
}

const nextRun = async (svc: HarnessService) => {
	const { selection, harnesses } = await svc.getStatus();
	const row = harnesses.find((h) => h.id === selection.harness);
	return { harness: selection.harness, state: row?.readiness?.state };
};
const rowOf = async (svc: HarnessService, id: HarnessId) => (await svc.getStatus()).harnesses.find((h) => h.id === id);
const claude = { harness: "claude-code", model: null } as const;
/** Puts these programs, and nothing else, on PATH. */
function onPath(...names: string[]): string {
	const dir = mkdtempSync(join(tmpdir(), "account-stop-path-"));
	for (const name of names)
		for (const file of process.platform === "win32" ? [name, `${name}.cmd`] : [name]) {
			writeFileSync(join(dir, file), "#!/bin/sh\nexit 0\n");
			chmodSync(join(dir, file), 0o755);
		}
	vi.stubEnv("PATH", dir);
	return dir;
}

let path: string;
describe("the default agent after its provider account stopped it", () => {
	beforeEach(() => {
		for (const name of ["PRISMALENS_HARNESS", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"])
			vi.stubEnv(name, undefined);
		path = onPath("claude-agent-acp", "claude", "opencode");
		logins = undefined;
		probeHarness.mockReset();
		probeHarness.mockImplementation(async (id: HarnessId) => ({
			id,
			detail: "answers ACP",
			hard: false,
			outcome: "answers-acp",
			...(id === "opencode"
				? {
						servedModel: OPUS,
						...(logins ? { providers: logins } : {}),
						models: [OPUS, GEMINI, FREE].map((m) => ({ id: m, name: m })),
					}
				: {}),
		}));
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("skips Claude Code once it is out of credit, says so on its status, and takes OpenCode", async () => {
		const { svc } = await checkedWorld();
		expect(await nextRun(svc)).toEqual({ harness: "claude-code", state: "ready" });
		await svc.noteAccount(claude, "out_of_credit");
		expect(await nextRun(svc)).toEqual({ harness: "opencode", state: "login-unread" });
		const row = await rowOf(svc, "claude-code");
		expect(row?.readiness).toMatchObject({ state: "account-stopped", ready: false });
		expect(row?.accountStops).toEqual([{ provider: null, mode: "out_of_credit" }]);
	});

	it("skips it for an automatic run too", async () => {
		const { svc } = await checkedWorld();
		expect(await svc.resolveSelection()).toEqual({ runnable: true, harness: "claude-code", auto: true });
		await svc.noteAccount(claude, "spend_cap");
		expect(await svc.resolveSelection()).toEqual({ runnable: true, harness: "opencode", auto: true });
	});

	it("keeps an agent the person chose in Settings", async () => {
		const { svc } = await checkedWorld();
		await svc.updateSettings({ harness: "claude-code" });
		await svc.noteAccount(claude, "out_of_credit");
		expect(await nextRun(svc)).toEqual({ harness: "claude-code", state: "account-stopped" });
	});

	it("takes Claude Code again after a person's check", async () => {
		const { svc } = await checkedWorld();
		await svc.noteAccount(claude, "key_rejected");
		await svc.check("claude-code");
		expect(await nextRun(svc)).toEqual({ harness: "claude-code", state: "ready" });
	});

	it("takes Claude Code again after a run on it succeeds", async () => {
		const { svc } = await checkedWorld();
		await svc.noteAccount(claude, "out_of_credit");
		await svc.noteAccount(claude, null);
		expect(await nextRun(svc)).toEqual({ harness: "claude-code", state: "ready" });
	});

	it("writes the stop beside the checks a restart loads", async () => {
		const { svc, store } = await checkedWorld();
		await svc.noteAccount(claude, "out_of_credit");
		expect(JSON.parse(store.HARNESS_CHECKS?.value ?? "{}").accountStops).toEqual({
			"claude-code": [{ provider: null, mode: "out_of_credit", hostKey: null, account: expect.any(String), at: expect.any(String) }],
		});
	});

	it("moves OpenCode off a stopped provider's model and keeps OpenCode itself", async () => {
		logins = ["Anthropic", "Google"];
		const { svc } = await checkedWorld();
		expect(svc.runModelOf("opencode")).toBe(OPUS);
		await svc.noteAccount({ harness: "opencode", model: OPUS }, "out_of_credit");
		expect(svc.runModelOf("opencode")).toBe(GEMINI);
		expect(svc.runModelOverride("opencode")).toBe(GEMINI);
		expect((await rowOf(svc, "opencode"))?.readiness).toMatchObject({ state: "ready" });
	});

	it("takes the free model on OpenCode when Claude Code's stop was on the host key both read", async () => {
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-not-a-key");
		const { svc } = await checkedWorld();
		await svc.noteAccount(claude, "out_of_credit");
		expect(svc.runModelOverride("opencode")).toBe(FREE);
		expect((await rowOf(svc, "opencode"))?.accountStops).toEqual([{ provider: "anthropic", mode: "out_of_credit" }]);
	});

	it("leaves OpenCode's Anthropic model alone when Claude Code stopped on its own login", async () => {
		const { svc } = await checkedWorld();
		await svc.noteAccount(claude, "out_of_credit");
		expect(svc.runModelOf("opencode")).toBe(OPUS);
	});

	it("moves OpenCode off Google when Antigravity stopped on the Gemini key both read", async () => {
		vi.stubEnv("GEMINI_API_KEY", "test-not-a-key");
		onPath("agy_acp_server", "opencode");
		logins = ["Google"];
		const { svc } = world();
		await svc.check("opencode");
		expect(svc.runModelOf("opencode")).toBe(GEMINI);
		await svc.noteAccount({ harness: "antigravity", model: null }, "out_of_credit");
		expect((await rowOf(svc, "opencode"))?.accountStops).toEqual([{ provider: "google", mode: "out_of_credit" }]);
	});

	it("clears a stop another agent left on the shared host key when a person checks this one", async () => {
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-not-a-key");
		const { svc } = await checkedWorld();
		await svc.noteAccount(claude, "out_of_credit");
		await svc.check("opencode");
		expect(svc.runModelOf("opencode")).toBe(OPUS);
		expect((await rowOf(svc, "opencode"))?.accountStops).toBeUndefined();
	});

	it("keeps an added login's stop when a person checks the external one", async () => {
		const { svc } = await checkedWorld();
		await svc.check("claude-code", { instance: WORK });
		await svc.noteAccount({ ...claude, instance: WORK }, "out_of_credit");
		await svc.check("claude-code");
		const { instances, harnesses } = await svc.getStatus();
		expect(instances[0]?.accountStops).toEqual([{ provider: null, mode: "out_of_credit" }]);
		expect(harnesses.find((h) => h.id === "claude-code")?.accountStops).toBeUndefined();
	});

	it("keeps the stop when only the agent's program changes, at once and after a restart", async () => {
		const { svc, store } = await checkedWorld();
		await svc.noteAccount(claude, "out_of_credit");
		await svc.updateSettings({ binaryPaths: { "claude-code": process.execPath } });
		const stops = [{ provider: null, mode: "out_of_credit" }];
		expect((await rowOf(svc, "claude-code"))?.accountStops).toEqual(stops);
		writeFileSync(join(path, "claude"), "#!/bin/sh\n# a newer program\nexit 0\n");
		expect((await rowOf(await restarted(store), "claude-code"))?.accountStops).toEqual(stops);
	});

	it("drops the stop when the person saves another key for the agent", async () => {
		const { svc, store } = await checkedWorld();
		await svc.noteAccount(claude, "out_of_credit");
		await svc.updateSettings({ env: { "claude-code": { ANTHROPIC_API_KEY: "sk-test-another" } } });
		expect((await rowOf(svc, "claude-code"))?.accountStops).toBeUndefined();
		expect((await rowOf(await restarted(store), "claude-code"))?.accountStops).toBeUndefined();
	});

	it.each([
		["keeps", "is unset", undefined, [{ provider: null, mode: "out_of_credit" }]],
		["drops", "names a login folder", "/home/me/other-gemini", undefined],
	])("%s a local agent's stop saved before its login folder counted when GEMINI_CLI_HOME %s", async (_verb, _when, home, stops) => {
		vi.stubEnv("GEMINI_CLI_HOME", undefined);
		const { svc, store } = world();
		const localAgent = { command: process.execPath, args: ["--acp"] };
		await svc.updateSettings({ localAgent });
		await svc.check("local");
		await svc.noteAccount({ harness: "local", model: null }, "out_of_credit");
		const saved = JSON.parse(store.HARNESS_CHECKS?.value ?? "{}");
		// The account's inputs as an earlier release hashed them, with no login folders.
		saved.accountStops.local[0].account = createHash("sha256")
			.update(JSON.stringify({ configDir: null, strict: false, env: [], local: localAgent }))
			.digest("hex");
		store.HARNESS_CHECKS = { value: JSON.stringify(saved) };
		vi.stubEnv("GEMINI_CLI_HOME", home);
		expect((await rowOf(await restarted(store), "local"))?.accountStops).toEqual(stops);
	});

	it("ignores how a run ended when its session opened before the account was changed", async () => {
		const { svc } = await checkedWorld();
		const openedAt = new Date(Date.now() - 60_000);
		await svc.updateSettings({ env: { "claude-code": { ANTHROPIC_API_KEY: "sk-test-another" } } });
		await svc.noteAccount({ ...claude, openedAt }, "out_of_credit");
		expect((await rowOf(svc, "claude-code"))?.accountStops).toBeUndefined();
		await svc.noteAccount({ ...claude, openedAt: new Date(Date.now() + 60_000) }, "out_of_credit");
		await svc.noteAccount({ ...claude, openedAt }, null);
		expect((await rowOf(svc, "claude-code"))?.accountStops).toEqual([{ provider: null, mode: "out_of_credit" }]);
	});
});
