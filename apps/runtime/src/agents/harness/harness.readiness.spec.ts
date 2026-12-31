// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homePaths } from "../../host/config/index.js";
import { HARNESS_IDS, type HarnessId } from "@prismalens/wire/config/harness";
import { HarnessStatusSchema } from "@prismalens/wire/schemas";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { agentReadiness } from "./agent-readiness.js";
import { HarnessModelsService } from "./harness-models.service.js";
import { HarnessProbeService } from "./harness-probe.service.js";
import { HarnessService } from "./harness.service.js";

// Only the ACP handshake is faked; publishing and status reading are the real services.
const probeHarness = vi.hoisted(() => vi.fn());
vi.mock("../engine/index.js", async (original) => ({
	...(await original<typeof import("../engine/index.js")>()),
	probeHarness,
}));

type Answer = {
	outcome?: "answers-acp" | "sign-in-needed" | "failed-to-start";
	version?: string;
	providers?: string[];
	servedModel?: string;
};

const credentials = {
	encryptToBase64: (v: unknown) => `enc:${Buffer.from(JSON.stringify(v)).toString("base64")}`,
	decryptFromBase64: (c: string) => JSON.parse(Buffer.from(c.slice(4), "base64").toString()),
};

const A = "caaaaaaaaaaaaaaaaaaaaaaaa";
const B = "cbbbbbbbbbbbbbbbbbbbbbbbb";
const homeFor = (id: string) => join(homePaths().agentInstance(id), "home");

/** Keyed by instance home, else harness id. */
let answers: Record<string, Answer>;

function world(instances: { id: string; harness: HarnessId }[] = []) {
	const store: Record<string, { key: string; value: string; type: string }> = {};
	const rows = instances.map((i) => ({ ...i, label: i.id, createdAt: new Date("2026-01-01T00:00:00Z") }));
	const prisma = {
		agentInstance: {
			findMany: vi.fn(async () => rows),
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null),
		},
		setting: {
			findUnique: vi.fn(async ({ where }: { where: { key: string } }) => store[where.key] ?? null),
			upsert: vi.fn(async ({ where, create, update }: { where: { key: string }; create: { value: string; type: string }; update: { value: string; type: string } }) => {
				const prev = store[where.key];
				store[where.key] = prev ? { ...prev, ...update } : { ...create, key: where.key };
			}),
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
	return { svc, store, setting: prisma.setting };
}

function program(dir: string, name: string, body: string) {
	const files = process.platform === "win32" ? [name, `${name}.cmd`] : [name];
	for (const file of files) {
		writeFileSync(join(dir, file), body);
		chmodSync(join(dir, file), 0o755);
	}
}

/** Puts exactly these programs on PATH and returns their folder. */
function onPath(...names: string[]): string {
	const dir = mkdtempSync(join(tmpdir(), "readiness-path-"));
	for (const name of names) program(dir, name, "#!/bin/sh\nexit 0\n");
	process.env.PATH = dir;
	return dir;
}

async function harnessRow(svc: HarnessService, id: HarnessId) {
	return (await svc.getStatus()).harnesses.find((h) => h.id === id);
}

async function instanceRow(svc: HarnessService, id: string) {
	return (await svc.getStatus()).instances.find((i) => i.id === id);
}

describe("HarnessService.getStatus readiness (#1486)", () => {
	beforeEach(() => {
		for (const name of ["PRISMALENS_HARNESS", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CURSOR_API_KEY", "CURSOR_AUTH_TOKEN", "CODEX_API_KEY", "OPENAI_API_KEY"])
			vi.stubEnv(name, undefined);
		vi.stubEnv("PATH", "");
		answers = {};
		probeHarness.mockReset();
		probeHarness.mockImplementation(async (id: HarnessId, opts: { instanceHome?: string }) => {
			const answer = answers[opts.instanceHome ?? id] ?? {};
			return { id, detail: "probe answer", hard: false, ...answer, outcome: answer.outcome ?? "answers-acp" };
		});
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("gives every harness row and isolated instance a boolean ready and shared", async () => {
		const { svc } = world([{ id: A, harness: "claude-code" }]);
		const status = await svc.getStatus();
		const shape = { ready: expect.any(Boolean), shared: expect.any(Boolean) };
		expect(status.harnesses.map((h) => ({ id: h.id, readiness: h.readiness }))).toEqual(
			HARNESS_IDS.map((id) => ({ id, readiness: expect.objectContaining(shape) })),
		);
		expect(status.instances[0]?.readiness).toEqual(expect.objectContaining(shape));
	});

	it("shares the default Claude login and not an isolated Claude instance's", async () => {
		onPath("claude-agent-acp", "claude");
		const { svc } = world([{ id: A, harness: "claude-code" }]);
		await svc.check("claude-code");
		await svc.check("claude-code", { instance: A });
		expect((await harnessRow(svc, "claude-code"))?.readiness).toMatchObject({ ready: true, shared: true });
		expect((await instanceRow(svc, A))?.readiness).toMatchObject({ ready: true, shared: false });
	});

	it("does not share a Claude key route from the host environment", async () => {
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-not-a-key");
		onPath("claude-agent-acp", "claude");
		const { svc } = world();
		await svc.check("claude-code");
		expect((await harnessRow(svc, "claude-code"))?.readiness).toMatchObject({ ready: true, shared: false });
	});

	it("does not share a Claude key route saved in Settings", async () => {
		onPath("claude-agent-acp", "claude");
		const { svc } = world();
		await svc.updateSettings({ env: { "claude-code": { ANTHROPIC_API_KEY: "sk-test-not-a-key" } } });
		await svc.check("claude-code");
		expect((await harnessRow(svc, "claude-code"))?.readiness).toMatchObject({ ready: true, shared: false });
	});

	it("shares Cursor's external login", async () => {
		onPath("cursor-agent");
		const { svc } = world();
		await svc.check("cursor");
		expect((await harnessRow(svc, "cursor"))?.readiness).toMatchObject({ ready: true, shared: true });
	});

	it("is ready only once an installed, enabled agent's check answered ACP", async () => {
		onPath("opencode");
		answers.opencode = { providers: ["google"], servedModel: "google/gemini-4-neon" };
		const { svc } = world();
		expect((await harnessRow(svc, "opencode"))?.readiness).toMatchObject({ ready: false });
		await svc.check("opencode");
		expect((await harnessRow(svc, "opencode"))?.readiness).toMatchObject({ ready: true });
		await svc.updateSettings({ off: { opencode: true } });
		await svc.check("opencode");
		expect((await harnessRow(svc, "opencode"))?.readiness).toMatchObject({ ready: false });
	});

	it("is not ready when OpenCode answered but named no model", async () => {
		onPath("opencode");
		const { svc } = world();
		await svc.check("opencode");
		const row = await harnessRow(svc, "opencode");
		expect(row?.checked?.outcome).toBe("answers-acp");
		expect(row?.readiness).toMatchObject({ state: "login-unread", ready: false });
	});

	it("drops a Claude Code pass once an ambient ANTHROPIC_API_KEY appears", async () => {
		onPath("claude-agent-acp", "claude");
		const { svc } = world();
		await svc.check("claude-code");
		expect((await harnessRow(svc, "claude-code"))?.readiness).toMatchObject({ state: "ready", ready: true, shared: true });

		vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-not-a-key");

		expect((await harnessRow(svc, "claude-code"))?.readiness).toMatchObject({ state: "unchecked", ready: false, shared: false });
	});

	it("is not ready when not installed, though the check answered", async () => {
		onPath();
		const { svc } = world();
		await svc.check("opencode");
		const row = await harnessRow(svc, "opencode");
		expect(row?.installed).toBe(false);
		expect(row?.readiness).toMatchObject({ ready: false });
	});

	it.each(["sign-in-needed", "failed-to-start"] as const)("is not ready after a check answering %s", async (outcome) => {
		onPath("opencode");
		answers.opencode = { outcome };
		const { svc } = world();
		await svc.check("opencode");
		expect((await harnessRow(svc, "opencode"))?.readiness).toMatchObject({ ready: false });
	});

	it("is not ready when the model's provider is signed out", async () => {
		onPath("opencode");
		answers.opencode = { providers: [], servedModel: "google/gemini-4-neon" };
		const { svc } = world();
		await svc.check("opencode");
		const row = await harnessRow(svc, "opencode");
		expect(row?.providerSignIn).toBe("signed-out");
		expect(row?.readiness).toMatchObject({ ready: false });
	});

	it("a check waiting on the old environment cannot discard a newer login's check", async () => {
		const dir = onPath("claude-agent-acp", "claude");
		const { svc, setting, store } = world();
		let signal!: () => void;
		let release!: () => void;
		const started = new Promise<void>((resolve) => { signal = resolve; });
		const held = new Promise<void>((resolve) => { release = resolve; });
		let reads = 0;
		setting.findUnique.mockImplementation(async ({ where }) => {
			const row = store[where.key] ?? null;
			if (where.key === "HARNESS_ENV" && ++reads === 2) {
				signal();
				await held;
			}
			return row;
		});
		const older = svc.check("claude-code");
		await started;
		await svc.updateSettings({ configDirs: { "claude-code": dir } });
		answers["claude-code"] = { version: "2.0.1" };
		await svc.check("claude-code");
		expect((await harnessRow(svc, "claude-code"))?.checked?.version).toBe("2.0.1");
		answers["claude-code"] = { version: "1.0.0" };
		release();
		await older;
		expect((await harnessRow(svc, "claude-code"))?.checked?.version).toBe("2.0.1");
	});

	it("is not ready for an instance on a refused version", async () => {
		onPath("opencode");
		answers[homeFor(A)] = { version: "0.0.1", providers: ["google"], servedModel: "google/gemini-4-neon" };
		const { svc } = world([{ id: A, harness: "opencode" }]);
		await svc.check("opencode", { instance: A });
		const row = await instanceRow(svc, A);
		expect(row?.versionRefusal).toEqual(expect.stringContaining("0.0.1"));
		expect(row?.readiness).toMatchObject({ state: "incompatible", ready: false });
	});

	it("judges a signed-in instance and a signed-out one independently", async () => {
		onPath("codex-acp", "codex");
		answers[homeFor(B)] = { outcome: "sign-in-needed" };
		const { svc } = world([{ id: A, harness: "codex" }, { id: B, harness: "codex" }]);
		await svc.check("codex", { instance: A });
		await svc.check("codex", { instance: B });
		expect((await instanceRow(svc, A))?.readiness).toMatchObject({ ready: true });
		expect((await instanceRow(svc, B))?.readiness).toMatchObject({ ready: false });
	});

	it.each(["codex-acp", "codex"])("drops the pass and readiness once %s is replaced at the same path", async (replaced) => {
		const dir = onPath("codex-acp", "codex");
		const { svc } = world();
		await svc.updateSettings({ ownAdapter: { codex: true } });
		await svc.check("codex");
		const before = await harnessRow(svc, "codex");
		expect(before?.checked?.outcome).toBe("answers-acp");
		expect(before?.readiness).toMatchObject({ ready: true });

		program(dir, replaced, "#!/bin/sh\n# a different, longer program\nexit 1\n");

		const after = await harnessRow(svc, "codex");
		expect(after?.readiness).toMatchObject({ ready: false });
		expect(after?.checked).toBeNull();
	});

	it("is not ready when the companion is missing, though the adapter is on PATH and answered", async () => {
		onPath("codex-acp");
		const { svc } = world();
		await svc.check("codex");
		expect((await harnessRow(svc, "codex"))?.readiness).toMatchObject({ ready: false });
	});
});

describe("agentReadiness for a version no override can start", () => {
	it.each([
		{ outcome: "answers-acp" as const, detail: "answers ACP" },
		{ outcome: "failed-to-start" as const, detail: "Unrecognized flag: --hostname" },
		{ outcome: "sign-in-needed" as const, detail: "sign in" },
	])("is incompatible and not ready for OpenCode 2.6.6 when the last check was $outcome", ({ outcome, detail }) => {
		const readiness = agentReadiness({
			id: "opencode",
			launch: {
				command: join(tmpdir(), "opencode"),
				env: {},
				args: [],
				shipped: false,
				source: "managed",
				version: "2.6.6",
				adapter: null,
			},
			compat: { schema: 1, components: {} },
			isolated: false,
			env: {},
			missing: null,
			off: false,
			checked: {
				at: "2026-01-01T00:00:00.000Z",
				outcome,
				detail,
				version: "2.6.6",
			} as Parameters<typeof agentReadiness>[0]["checked"],
			model: null,
		});
		const rating = {
			rating: "broken",
			fixed: true,
			note: "it can't hold your permission level yet. Update it to 2.6.7 or newer with `opencode upgrade`, or use PrismaLens's copy in Settings → Agents → OpenCode",
			component: "opencode",
			version: "2.6.6",
		};
		expect({ state: readiness.state, ready: readiness.ready, rating: readiness.rating }).toStrictEqual({
			state: "incompatible",
			ready: false,
			rating,
		});
		expect(HarnessStatusSchema.shape.readiness.parse(readiness)?.rating).toStrictEqual(rating);
	});
});
