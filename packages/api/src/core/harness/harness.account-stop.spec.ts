// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessId } from "@prismalens/config/harness";
import type { PrismaService } from "../prisma/prisma.service.js";
import { HarnessModelsService } from "./harness-models.service.js";
import { HarnessProbeService } from "./harness-probe.service.js";
import { HarnessService } from "./harness.service.js";

// Only the ACP handshake is faked; selection, checks and status are the real services.
const probeHarness = vi.hoisted(() => vi.fn());
vi.mock("@prismalens/engine", async (original) => ({
	...(await original<typeof import("@prismalens/engine")>()),
	probeHarness,
}));

const OPUS = "anthropic/claude-opus-5-6";
const GEMINI = "google/gemini-4-neon";
const FREE = "opencode/deepseek-v4.1-flash-free";

// OpenCode's login list is unread unless a test says otherwise, so a ready Claude Code outranks it.
let logins: string[] | undefined;

function world(store: Record<string, { value: string }> = {}) {
	const prisma = {
		agentInstance: { findMany: async () => [], findUnique: async () => null },
		setting: {
			findUnique: async ({ where }: { where: { key: string } }) => store[where.key] ?? null,
			upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => {
				store[where.key] = { value: create.value };
			},
		},
		$transaction: (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(prisma),
	};
	const models = new HarnessModelsService();
	const svc = new HarnessService(prisma as unknown as PrismaService, models, new HarnessProbeService(models));
	return { svc, store };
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

describe("the default agent after its provider account stopped it", () => {
	beforeEach(() => {
		for (const name of ["PRISMALENS_HARNESS", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"])
			vi.stubEnv(name, undefined);
		const dir = mkdtempSync(join(tmpdir(), "account-stop-path-"));
		for (const name of ["claude-agent-acp", "claude", "opencode"])
			for (const file of process.platform === "win32" ? [name, `${name}.cmd`] : [name]) {
				writeFileSync(join(dir, file), "#!/bin/sh\nexit 0\n");
				chmodSync(join(dir, file), 0o755);
			}
		vi.stubEnv("PATH", dir);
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
			"claude-code": [{ provider: null, mode: "out_of_credit", hostKey: null, at: expect.any(String) }],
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
});
