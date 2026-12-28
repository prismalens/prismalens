// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DATABASE_FILE, homePaths, openHome } from "../host/config/index.js";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/wire/config/harness";
import { harnessLaunch } from "../host/config/harness-selection.js";
import { TokenVault } from "../integrations/index.js";
import { HarnessModelsService } from "../agents/harness/harness-models.service.js";
import { HarnessProbeService } from "../agents/harness/harness-probe.service.js";
import { HarnessService } from "../agents/harness/harness.service.js";
import type { PrismaService } from "../store/prisma/prisma.service.js";

vi.setConfig({ testTimeout: 5_000 }); // 3x the slowest, at least 5 s (#1154)

// Only the ACP handshake and the database are faked; no agent is ever launched.
const probeHarness = vi.hoisted(() => vi.fn());
vi.mock("../agents/engine/index.js", async (original) => ({
	...(await original<typeof import("../agents/engine/index.js")>()),
	probeHarness,
}));
const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("../store/readonly.js", () => ({
	openReadOnlyDatabase: () => database.current,
}));

vi.mock("../agents/harness/agent-install.service.js", async (original) => {
	const actual = await original<typeof import("../agents/harness/agent-install.service.js")>();
	return { ...actual, readLaunchCopies: vi.fn(actual.readLaunchCopies) };
});

// The adapter PrismaLens ships: Claude Code's line names it beside any CLI version.
const BUNDLED = harnessLaunch(HARNESS_REGISTRY["claude-code"], { binaryPath: process.execPath })?.adapter?.version;
const CLAUDE = `Claude Code · adapter ${BUNDLED} (PrismaLens copy)`;
const CLAUDE_WORK = `Claude Code · Work · adapter ${BUNDLED} (PrismaLens copy)`;

const WORK = "caaaaaaaaaaaaaaaaaaaaaaaa";

const credentials = {
	encryptToBase64: (v: unknown) => `enc:${Buffer.from(JSON.stringify(v)).toString("base64")}`,
	decryptFromBase64: (c: string) => JSON.parse(Buffer.from(c.slice(4), "base64").toString()),
};

function world(instances: { id: string; harness: HarnessId; label: string }[] = []) {
	const store: Record<string, { key: string; value: string; type: string }> = {};
	const rows = instances.map((i) => ({ ...i, createdAt: new Date("2026-01-01T00:00:00Z") }));
	const upsert = vi.fn(async ({ where, create, update }: { where: { key: string }; create: { value: string; type: string }; update: { value: string; type: string } }) => {
		const prev = store[where.key];
		store[where.key] = prev ? { ...prev, ...update } : { ...create, key: where.key };
	});
	const prisma = {
		agentInstance: {
			findMany: vi.fn(async () => rows),
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null),
		},
		setting: {
			findUnique: vi.fn(async ({ where }: { where: { key: string } }) => store[where.key] ?? null),
			upsert,
		},
		$transaction: (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(prisma),
		$disconnect: vi.fn(async () => {}),
	};
	database.current = prisma;
	const models = new HarnessModelsService();
	const svc = new HarnessService(
		prisma as unknown as PrismaService,
		models,
		new HarnessProbeService(models),
		credentials as never,
	);
	return { svc, store, upsert };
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
	const dir = mkdtempSync(join(tmpdir(), "doctor-path-"));
	for (const name of names) program(dir, name, "#!/bin/sh\nexit 0\n");
	process.env.PATH = dir;
	return dir;
}

async function doctor(): Promise<string[]> {
	const { agentDoctor } = await import("./agent-doctor.js");
	return agentDoctor();
}

/** A Claude default login and one isolated instance, both added. */
async function claudeWorld() {
	const w = world([{ id: WORK, harness: "claude-code", label: "Work" }]);
	await w.svc.updateSettings({ added: { "claude-code": true } });
	return w;
}

/** The same, with both checks already stored by the real service. */
async function checkedClaudeWorld() {
	const w = await claudeWorld();
	await w.svc.check("claude-code");
	await w.svc.check("claude-code", { instance: WORK });
	await vi.waitFor(() =>
		expect(Object.keys(JSON.parse(w.store.HARNESS_CHECKS?.value ?? '{"agents":{}}').agents).sort()).toEqual([WORK, "claude-code"]),
	);
	probeHarness.mockClear();
	w.upsert.mockClear();
	return w;
}

/** The `nonInteractive` each handshake was asked with. */
function nonInteractive(): unknown[] {
	return probeHarness.mock.calls.map(([, opts]) => (opts as { nonInteractive?: boolean }).nonInteractive);
}

/** Which logins were handshaken: the instance's home, else the harness's own. */
function probed(): string[] {
	return probeHarness.mock.calls
		.map(([id, opts]) => (opts as { instanceHome?: string }).instanceHome ?? (id as string))
		.sort();
}

const BOTH = () => [join(homePaths().agentInstance(WORK), "home"), "claude-code"].sort();

describe("agentDoctor (#1486)", () => {
	beforeEach(() => {
		for (const name of ["PRISMALENS_HARNESS", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CURSOR_API_KEY", "CURSOR_AUTH_TOKEN", "CODEX_API_KEY", "OPENAI_API_KEY"])
			vi.stubEnv(name, undefined);
		const home = mkdtempSync(join(tmpdir(), "doctor-home-"));
		vi.stubEnv("PRISMALENS_HOME", home);
		openHome(home);
		mkdirSync(dirname(join(home, DATABASE_FILE)), { recursive: true });
		writeFileSync(join(home, DATABASE_FILE), "");
		vi.stubEnv("PATH", "");
		vi.resetModules();
		probeHarness.mockReset();
		probeHarness.mockImplementation(async (id: HarnessId) => ({ id, outcome: "answers-acp", detail: "probe answer", hard: false }));
		world();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("names a missing agent with its install address and handshakes nothing", async () => {
		expect(await doctor()).toContain("Codex: codex missing. Install: https://www.npmjs.com/package/@openai/codex");
		expect(probed()).toEqual([]);
	});

	it("sends a missing managed copy to repair in Settings, not to an install address, and handshakes nothing", async () => {
		const w = world();
		await w.svc.updateSettings({ added: { codex: true }, agentSource: { codex: "managed" } });
		const lines = (await doctor()).filter((line) => line.startsWith("Codex"));
		expect(lines).toEqual(["Codex: codex missing. Repair in Settings → Agents → Codex"]);
		expect(probed()).toEqual([]);
	});

	it("handshakes each unchecked configured agent once, reports readiness and stores nothing", async () => {
		onPath("claude-agent-acp", "claude");
		const { upsert } = await claudeWorld();
		upsert.mockClear();
		const lines = await doctor();
		expect(lines).toContain(`${CLAUDE}: Ready (shared sign-in)`);
		expect(lines).toContain(`${CLAUDE_WORK}: Ready`);
		expect(probed()).toEqual(BOTH());
		expect(nonInteractive()).toEqual([true, true]);
		expect(upsert).not.toHaveBeenCalled();
	});

	it("checks the replacement binary for the next login when it changes during a probe", async () => {
		const dir = onPath("claude-agent-acp", "claude");
		const { svc, store } = await claudeWorld();
		await svc.check("claude-code", { instance: WORK });
		await vi.waitFor(() => expect(Object.keys(JSON.parse(store.HARNESS_CHECKS?.value ?? '{"agents":{}}').agents)).toEqual([WORK]));
		probeHarness.mockClear();
		probeHarness.mockImplementationOnce(async () => {
			program(dir, "claude", "#!/bin/sh\nexit 123\n");
			return { id: "claude-code", outcome: "answers-acp", detail: "old binary", hard: false };
		}).mockResolvedValueOnce({ id: "claude-code", outcome: "sign-in-needed", detail: "replacement", hard: false });
		const lines = await doctor();
		expect(probed()).toEqual(BOTH());
		expect(lines).toContain(`${CLAUDE_WORK}: Sign-in needed`);
	});

	it("does not reuse a stored login from another ambient Claude directory", async () => {
		onPath("claude-agent-acp", "claude");
		vi.stubEnv("CLAUDE_CONFIG_DIR", mkdtempSync(join(tmpdir(), "login-a-")));
		await checkedClaudeWorld();
		vi.stubEnv("CLAUDE_CONFIG_DIR", mkdtempSync(join(tmpdir(), "login-b-")));
		probeHarness.mockResolvedValueOnce({ id: "claude-code", outcome: "sign-in-needed", detail: "new login", hard: false });
		const lines = await doctor();
		expect(probed()).toEqual(["claude-code"]);
		expect(lines).toContain(`${CLAUDE}: Sign-in needed (shared sign-in)`);
		expect(lines).toContain(`${CLAUDE_WORK}: Ready`);
	});

	it("reuses valid stored checks without a handshake or a write", async () => {
		onPath("claude-agent-acp", "claude");
		const { upsert, store } = await checkedClaudeWorld();
		const stored = store.HARNESS_CHECKS?.value;
		const lines = await doctor();
		expect(lines).toContain(`${CLAUDE}: Ready (shared sign-in)`);
		expect(lines).toContain(`${CLAUDE_WORK}: Ready`);
		expect(probed()).toEqual([]);
		expect(upsert).not.toHaveBeenCalled();
		expect(store.HARNESS_CHECKS?.value).toBe(stored);
	});

	it("names the provider account's stop on the login it stopped, and not on the other", async () => {
		onPath("claude-agent-acp", "claude");
		const { svc } = await checkedClaudeWorld();
		await svc.noteAccount({ harness: "claude-code", model: null }, "out_of_credit");
		const lines = await doctor();
		expect(lines).toContain(`${CLAUDE}: Provider account stopped it (shared sign-in)`);
		expect(lines).toContain(`${CLAUDE_WORK}: Ready`);
	});

	it("handshakes again, once per login, after the agent's program is replaced", async () => {
		const dir = onPath("claude-agent-acp", "claude");
		const { upsert } = await checkedClaudeWorld();
		program(dir, "claude", "#!/bin/sh\n# a different, longer program\nexit 1\n");
		const lines = await doctor();
		expect(lines).toContain(`${CLAUDE}: Ready (shared sign-in)`);
		expect(probed()).toEqual(BOTH());
		expect(nonInteractive()).toEqual([true, true]);
		expect(upsert).not.toHaveBeenCalled();
	});

	it("sends an installed agent with no safe check to Settings without handshaking it", async () => {
		onPath("cursor-agent");
		expect(await doctor()).toContain("Cursor (legacy): Check in Settings → Agents.");
		expect(probeHarness).not.toHaveBeenCalled();
	});

	it.each([
		["a saved model alone", { models: { cursor: "cursor/some-model" } }],
		["saved credentials alone", { env: { cursor: { CURSOR_API_KEY: "key-1" } } }],
	])("on auto, tells a legacy Cursor user with %s that the unified alias runs Grok Build", async (_case, patch) => {
		const dir = onPath();
		writeFileSync(join(dir, "cursor-agent"), "#!/bin/sh\necho grok 1.0.0\n", { mode: 0o755 });
		writeFileSync(join(dir, "cursor-agent.cmd"), "@echo grok 1.0.0\r\n");
		const w = world();
		await w.svc.updateSettings(patch);

		const lines = await doctor();

		expect(lines.filter((line) => line.startsWith("Cursor"))).toEqual([
			"Cursor (legacy): cursor-agent now runs Grok Build. Choose Grok Build and sign in there to use it.",
		]);
		expect(probeHarness).not.toHaveBeenCalled();
	});

	it("reports an installed agent on a fresh home as not checked, writing and launching nothing", async () => {
		const home = mkdtempSync(join(tmpdir(), "doctor-fresh-"));
		vi.stubEnv("PRISMALENS_HOME", home);
		onPath("claude-agent-acp", "claude");
		expect(await doctor()).toContain(`${CLAUDE}: Not checked yet (shared sign-in)`);
		expect(readdirSync(home, { recursive: true })).toEqual([]);
		expect(probeHarness).not.toHaveBeenCalled();
	});

	it("reports a stored ACP version refusal as incompatible without handshaking again", async () => {
		onPath("claude-agent-acp", "claude");
		const w = world();
		await w.svc.updateSettings({ added: { "claude-code": true } });
		probeHarness.mockImplementationOnce(async (id: HarnessId) => ({
			id,
			outcome: "failed-to-start",
			detail: "failed to start: Unsupported ACP protocol version 2; expected 1",
			hard: true,
		}));
		await w.svc.check("claude-code");
		await vi.waitFor(() => expect(w.store.HARNESS_CHECKS?.value).toContain("Unsupported ACP protocol version 2; expected 1"));
		probeHarness.mockClear();
		expect(await doctor()).toContain(`${CLAUDE}: Incompatible (shared sign-in)`);
		expect(probeHarness).not.toHaveBeenCalled();
	});

	const UNREADABLE = "PrismaLens set: can't be read by this version; nothing is sent until it is.";
	const DELIVERY = "This affects shared servers only. Saved instructions still go to their recipients.";
	const sharedServer = {
		name: "docs",
		def: { type: "http", url: "https://mcp.example/v1", query: [], headers: [] },
		files: [],
		values: {},
		hash: "h1",
		valuesFor: "h1",
		recipients: ["claude-code"],
		from: null,
	};
	const { hash: _, ...hashless } = sharedServer;

	it.each([
		["one element lacks `hash`", [sharedServer, { ...hashless, name: "web" }], [UNREADABLE, DELIVERY]],
		["every element is whole", [sharedServer], []],
		["no set is stored", null, []],
	])("says the stored PrismaLens set can't be read only when it can't: %s", async (_case, servers, expected) => {
		const key = "ab".repeat(32);
		vi.stubEnv("PRISMALENS_ENCRYPTION_KEY", key);
		const { store } = world();
		if (servers) {
			const value = TokenVault.fromHex(key).encryptJSON(servers).toString("base64");
			store.AGENT_SHARED_SERVERS = { key: "AGENT_SHARED_SERVERS", value, type: "encrypted" };
		}
		const before = structuredClone(store);
		const lines = await doctor();
		expect([lines.filter((l) => l.includes("PrismaLens set") || l.includes("Saved instructions")), store]).toEqual([expected, before]);
	});

	it("does not promise instruction delivery when the stored servers cannot be decrypted", async () => {
		vi.stubEnv("PRISMALENS_ENCRYPTION_KEY", "ab".repeat(32));
		const { store } = world();
		const value = TokenVault.fromHex("cd".repeat(32)).encryptJSON([sharedServer]).toString("base64");
		store.AGENT_SHARED_SERVERS = { key: "AGENT_SHARED_SERVERS", value, type: "encrypted" };
		const lines = await doctor();
		expect(lines.filter((l) => l.includes("PrismaLens set") || l.includes("Saved instructions"))).toEqual([UNREADABLE]);
	});

	it.each([
		{ rating: "broken", suffix: ": broken: cancel never returns" },
		{ rating: "graceful", suffix: ": limited support: cancel never returns" },
		{ rating: "supported", suffix: "" },
	])("names the user's own version and path for a $rating rating from the cached manifest, then its readiness", async ({ rating, suffix }) => {
		const dir = onPath("opencode");
		const own = join(dir, process.platform === "win32" ? "opencode.cmd" : "opencode");
		const cache = join(homePaths().home, "cache", "agents");
		mkdirSync(cache, { recursive: true });
		writeFileSync(
			join(cache, "compat.json"),
			JSON.stringify({
				schema: 1,
				components: {
					opencode: { ranges: [{ range: ">=1.20.0 <1.21.0", rating, note: "cancel never returns", by: "nightly" }], withdrawn: [] },
				},
			}),
		);
		const w = world();
		await w.svc.updateSettings({ added: { opencode: true }, agentSource: { opencode: "own" }, binaryPaths: { opencode: own } });
		probeHarness.mockImplementation(async (id: HarnessId) => ({ id, outcome: "answers-acp", detail: "probe answer", version: "1.20.1", hard: false }));
		await w.svc.check("opencode");
		await vi.waitFor(() => expect(w.store.HARNESS_CHECKS?.value).toContain('"1.20.1"'));
		probeHarness.mockClear();
		const prefix = `OpenCode 1.20.1 (your install, ${own})${suffix}`;

		const lines = (await doctor()).filter((line) => line.startsWith("OpenCode"));

		expect(lines.map((line) => line.slice(0, prefix.length))).toEqual([prefix]);
		const status = lines.join("").slice(prefix.length);
		expect(status).toMatch(/Sign-in not checked \(shared sign-in\)$/);
		expect(status).not.toMatch(/broken|limited support/);
	});

	it("names a broken PrismaLens adapter copy beside the user's own unchecked Codex CLI", async () => {
		const dir = onPath("codex");
		const entry = join(dir, "codex-acp.mjs");
		writeFileSync(entry, "");
		const { readLaunchCopies } = await import("../agents/harness/agent-install.service.js");
		vi.mocked(readLaunchCopies).mockResolvedValueOnce({ "codex-acp": { version: "1.0.0", entry, pathDirs: [], args: [] } });
		const cache = join(homePaths().home, "cache", "agents");
		mkdirSync(cache, { recursive: true });
		writeFileSync(
			join(cache, "compat.json"),
			JSON.stringify({
				schema: 1,
				components: {
					"codex-acp": { ranges: [{ range: ">=1.0.0 <1.1.0", rating: "broken", note: "cancel never returns", by: "nightly" }], withdrawn: [] },
				},
			}),
		);
		const w = world();
		await w.svc.updateSettings({ added: { codex: true }, agentSource: { codex: "own" } });
		const prefix = "Codex · adapter 1.0.0 (PrismaLens copy): broken: cancel never returns";

		const lines = (await doctor()).filter((line) => line.startsWith("Codex"));

		expect(lines.map((line) => line.slice(0, prefix.length))).toEqual([prefix]);
	});

	it("reads a stored setting that still has the retired alert use, before any save (#1566)", async () => {
		onPath("claude-agent-acp", "claude");
		const { store, upsert } = world();
		const value = JSON.stringify({
			harness: "auto",
			added: ["claude-code"],
			useDefaults: { alert: { harness: "codex" }, delegate: { harness: "claude-code" } },
		});
		store.HARNESS = { key: "HARNESS", value, type: "json" };

		const lines = (await doctor()).filter((line) => line.startsWith("Claude Code"));

		expect(lines).toEqual([`${CLAUDE}: Ready (shared sign-in)`]);
		expect(upsert).not.toHaveBeenCalled();
		expect(store.HARNESS.value).toBe(value);
	});

	it("counts repeated failures to record what a run left running", async () => {
		const { recordRunWarning } = await import("./run-warning.js");
		recordRunWarning();
		recordRunWarning();
		// `pl doctor` is another process: nothing held in the server's memory reaches it.
		vi.resetModules();
		expect((await doctor()).filter((l) => l.includes("left running"))).toEqual([
			"Could not record what the run left running (2 occurrences).",
		]);
	});
});
