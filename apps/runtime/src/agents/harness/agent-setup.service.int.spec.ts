// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What loads and the PrismaLens set (#1180 §3.1, §3.3) over a temp SQLite database and scratch agent homes. */
import { runFileAgent } from "../../../../../packages/agent-host/src/__fixtures__/run-file-agent.js";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { GATEWAY_RUN_FILE } from "@prismalens/agent-host";
import { Logger } from "../../host/logger/index.js";
import { mcpSourceHash, prepareRunEnv, readMcpSource } from "../engine/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-agent-setup-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME", "XDG_CONFIG_HOME"])
		delete process.env[k];
	return { root };
});

// What Codex's own CLI says it loads; no CLI runs in this suite, so each test sets it.
const codexSaid = vi.hoisted(() => ({ items: null as unknown[] | null }));
vi.mock("../engine/index.js", async (load) => ({
	...(await load<typeof import("../engine/index.js")>()),
	readAgentLoadout: async (id: string) => (id === "codex" ? codexSaid.items : null),
}));

vi.mock("@prismalens/wire/config/harness", async (load) => {
	const actual = await load<typeof import("@prismalens/wire/config/harness")>();
	const { runFileAgent } = await import("../../../../../packages/agent-host/src/__fixtures__/run-file-agent.js");
	return {
		...actual,
		HARNESS_REGISTRY: { ...actual.HARNESS_REGISTRY, [runFileAgent.id]: runFileAgent },
	};
});

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { CredentialsService } = await import(
	"../../integrations/api/crypto/credentials.service.js"
);
const { AgentSetupService, AgentSetupError, SHARED_SERVERS_KEY, SHARED_SET_KEY } = await import(
	"./agent-setup.service.js"
);
import type { HarnessModelsService } from "./harness-models.service.js";
import type { HarnessService } from "./harness.service.js";

vi.setConfig({ testTimeout: 15_000 });

const SECRET = "S3NTINEL-value";
const ARG = "arg-sentinel-path";

let prisma: InstanceType<typeof PrismaService>;
let service: InstanceType<typeof AgentSetupService>;
let credentials: InstanceType<typeof CredentialsService>;
let deps: ConstructorParameters<typeof AgentSetupService>;
let installed = ["claude-code", "codex"];
/** What each agent's last check said of `mcpCapabilities.http`; absent: never checked. */
const httpById: Record<string, boolean> = {};
const home = join(env.root, "home");
const bin = join(env.root, "bin");
const command = join(bin, "docs-mcp");
const claudeJson = join(home, ".claude.json");

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import(
		"../../store/migrator/index.js"
	);
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
	credentials = new CredentialsService("ab".repeat(32));
	const harness = {
		configurationFor: async () => ({ env: { HOME: home, USERPROFILE: home } }),
		installedIds: async () => installed,
	} as unknown as HarnessService;
	const models = {
		checked: (id: string) => (id in httpById ? { mcpHttp: httpById[id] } : undefined),
	} as unknown as HarnessModelsService;
	deps = [prisma, harness, credentials, models];
	service = new AgentSetupService(...deps);
	mkdirSync(bin, { recursive: true });
	writeFileSync(command, "marker-A");
	mkdirSync(home, { recursive: true });
	writeFileSync(
		claudeJson,
		JSON.stringify({
			mcpServers: {
				docs: { command, args: ["--root", ARG], env: { TOKEN: SECRET } },
				web: { type: "http", url: `https://u:p@mcp.example/v1/${ARG}?key=${SECRET}#f` },
			},
		}),
	);
});

afterAll(async () => {
	await prisma.$disconnect();
	rmSync(env.root, { recursive: true, force: true });
});

/** Each case starts from no set and no recorded sessions. */
beforeEach(async () => {
	installed = ["claude-code", "codex"];
	await prisma.setting.deleteMany({ where: { key: { in: [SHARED_SERVERS_KEY, SHARED_SET_KEY] } } });
	await prisma.threadEvent.deleteMany({});
});

const docsDef = {
	type: "stdio" as const,
	command,
	args: ["--root", ARG, { value: "DB" }],
	env: ["TOKEN"],
};
const approveDocs = (recipients = ["claude-code", "codex"]) =>
	service.approveSharedServer({ name: "docs", def: docsDef, values: { TOKEN: SECRET, DB: SECRET }, recipients, from: null });
const approveWeb = (path: string, values: Record<string, string>, recipients = ["claude-code"], query = ["key"]) =>
	service.approveSharedServer({
		name: "web",
		def: { type: "http", url: `https://mcp.example${path}`, query, headers: [] },
		values,
		recipients,
		from: null,
	});
const names = async () => (await service.sharedSet()).servers.map((s) => s.name);
const refused = (message: string) => new AgentSetupError("BAD_REQUEST", message);

describe("the PrismaLens set (#1180 §3.3)", () => {
	it("stores the server only encrypted, and no view returns an argument, a URL path or a value", async () => {
		await approveDocs();
		await approveWeb(`/v1/${ARG}`, { key: SECRET });
		const row = await prisma.setting.findUnique({ where: { key: SHARED_SERVERS_KEY } });
		expect([row?.type, row?.value.includes(SECRET), row?.value.includes(ARG)]).toEqual(["encrypted", false, false]);
		const set = await service.sharedSet();
		const shown = JSON.stringify(set);
		expect([shown.includes(SECRET), shown.includes(ARG), shown.includes("/v1")]).toEqual([false, false, false]);
		expect(set.servers.map((s) => [s.name, s.transport, s.command, s.argCount, s.host, s.missingValues])).toEqual([
			["docs", "stdio", "docs-mcp", 3, null, []],
			["web", "http", null, 0, "mcp.example", []],
		]);
	});

	it("reads a server stored with an empty copied-from key as copied from no entry, so the set still loads", async () => {
		const path = join(env.root, "no-such-config.json");
		await service.approveSharedServer({
			name: "docs",
			def: docsDef,
			values: { TOKEN: SECRET, DB: SECRET },
			recipients: ["codex"],
			from: { agent: "claude-code", path, key: "", revision: mcpSourceHash(readMcpSource("claude-code", {}, path, "")) },
		});
		expect((await service.sharedSet()).servers.map((s) => [s.name, s.fromAgent, s.fromSource])).toEqual([["docs", "claude-code", null]]);
	});

	it("approving a changed URL without values leaves it Needs values and undelivered", async () => {
		await approveDocs();
		await approveWeb("/v1", { key: SECRET });
		const first = await service.loadout({ id: "claude-code" });
		expect(first.items.find((i) => i.name === "pl-web")).toMatchObject({ state: "unknown", scope: "prismalens" });
		await approveWeb("/v2", {});
		const web = (await service.sharedSet()).servers.find((s) => s.name === "web");
		expect(web?.missingValues).toEqual(["key"]);
		const loadout = await service.loadout({ id: "claude-code" });
		expect(loadout.items.find((i) => i.name === "pl-web")).toMatchObject({ state: "not-sent", note: "Not sent: needs values" });
		expect(loadout.items.find((i) => i.name === "pl-docs")).toMatchObject({ state: "loads", scope: "prismalens" });
	});

	it("an HTTP server shows Not sent: no HTTP, and is not delivered, to an agent whose check said it takes none", async () => {
		await approveDocs();
		await service.approveSharedServer({
			name: "web",
			def: { type: "http", url: "https://mcp.example/v3", query: [], headers: [] },
			values: {},
			recipients: ["claude-code", "codex"],
			from: null,
		});
		httpById.codex = false;
		httpById["claude-code"] = true;
		try {
			const items = async (id: string) => (await service.loadout({ id })).items.find((i) => i.name === "pl-web");
			expect([await items("codex"), await items("claude-code")]).toMatchObject([
				{ state: "not-sent", note: "Not sent: no HTTP" },
				{ state: "loads" },
			]);
			const run = async (id: "codex" | "claude-code") => (await service.forRun(id, env.root))?.servers.map((s) => s.name);
			expect([await run("codex"), await run("claude-code")]).toEqual([["pl-docs"], ["pl-docs", "pl-web"]]);
		} finally {
			delete httpById.codex;
			delete httpById["claude-code"];
		}
	});

	it("an agent installed after approval is not a recipient until the person adds it", async () => {
		await approveDocs();
		installed = ["claude-code", "codex", "copilot"];
		const before = await service.loadout({ id: "copilot" });
		expect(before.items.find((i) => i.name === "pl-docs")?.note).toBe("Not a recipient");
		await service.setMembership("copilot", true);
		const docs = (await service.sharedSet()).servers.find((s) => s.name === "docs");
		expect(docs?.recipients).toEqual(["claude-code", "codex", "copilot"]);
	});

	it("refuses a secret in argument 3 that looks like a path (relative, absolute or a base64 token with a slash), and stores nothing", async () => {
		const outcomes = await Promise.all(
			["scripts/server.js", command, "ab+c/de=="].map((DB) =>
				service
					.approveSharedServer({ name: "docs", def: docsDef, values: { TOKEN: SECRET, DB }, recipients: [], from: null })
					.then(() => "approved", (e: unknown) => e),
			),
		);
		const no = refused("Argument 3 holds a secret that looks like a path; move it to an environment variable");
		expect([outcomes, await names()]).toEqual([[no, no, no], []]);
	});

	it("does not send a node server whose script is relative to the run's folder, and What loads says it needs an absolute script path", async () => {
		const ws = join(env.root, "node-ws");
		mkdirSync(join(ws, "server"), { recursive: true });
		writeFileSync(join(ws, "server", "index.js"), "x");
		const node = join(bin, "node");
		writeFileSync(node, "x");
		const def = { type: "stdio" as const, command: node, args: ["server"], env: [] };
		await service.approveSharedServer({ name: "nodes", def, values: {}, recipients: ["claude-code"], from: null });
		const repositoryId = (await prisma.repository.create({ data: { fullName: "local/node-ws", url: ws } })).id;
		const run = await service.forRun("claude-code", ws);
		const view = await service.loadout({ id: "claude-code", repositoryId });
		expect([run.servers, view.items.find((i) => i.name === "pl-nodes")?.note]).toEqual([
			[],
			"Needs an absolute script path",
		]);
	});

	it("holds back a node server whose secret argument names a script in the run's folder, and the secret is in neither the run's share nor What loads", async () => {
		const secret = "srv-7f3a9c";
		const ws = join(env.root, "node-secret-ws");
		mkdirSync(ws, { recursive: true });
		writeFileSync(join(ws, `${secret}.js`), "x");
		const node = join(bin, "node");
		writeFileSync(node, "x");
		const def = { type: "stdio" as const, command: node, args: [{ value: "SCRIPT" }], env: [] };
		await service.approveSharedServer({ name: "nodes", def, values: { SCRIPT: secret }, recipients: ["claude-code"], from: null });
		const repositoryId = (await prisma.repository.create({ data: { fullName: "local/node-secret-ws", url: ws } })).id;
		const run = await service.forRun("claude-code", ws);
		const view = await service.loadout({ id: "claude-code", repositoryId });
		expect([
			run.servers,
			run.hidden,
			view.items.find((i) => i.name === "pl-nodes")?.note,
			JSON.stringify([run, view]).includes(secret),
		]).toEqual([[], [], "Needs an absolute script path", false]);
	});

	it("offers an approved HTTP server to the run, and What loads shows it as sent only if the agent takes HTTP", async () => {
		const cwd = join(env.root, "http-ws");
		mkdirSync(cwd, { recursive: true });
		await approveDocs(["claude-code"]);
		await approveWeb("/v1", { key: SECRET });
		const run = await service.forRun("claude-code", cwd);
		const items = (await service.loadout({ id: "claude-code" })).items.filter((i) => i.scope === "prismalens");
		expect([run.servers.map((m) => m.name).sort(), items.map((i) => [i.name, i.state, i.note ?? null])]).toEqual([
			["pl-docs", "pl-web"],
			[
				["pl-docs", "loads", null],
				["pl-web", "unknown", "Sent if the agent takes HTTP"],
			],
		]);
	});

	it("refuses an approved URL that carries sign-in, a query or a fragment", async () => {
		const urls = ["https://u:p@mcp.example/v1", "https://mcp.example/v1?key=x", "https://mcp.example/v1#f"];
		const outcomes = await Promise.all(
			urls.map((url) =>
				service
					.approveSharedServer({ name: "web", def: { type: "http", url, query: [], headers: [] }, values: {}, recipients: [], from: null })
					.then(() => "approved", (e: unknown) => e),
			),
		);
		const no = refused("The URL holds only its origin and path; a query part is a value");
		expect([outcomes, await names()]).toEqual([[no, no, no], []]);
	});

	it("an approval running beside a removal does not bring the removed server back", async () => {
		await approveDocs();
		await Promise.all([approveWeb("/v1", { key: SECRET }), service.removeSharedServer("docs")]);
		expect(await names()).toEqual(["web"]);
	});

	describe("Undo of a removal", () => {
		const ENDED = { code: "UNDO_ENDED", status: 409, message: "It was removed too long ago to undo. Add it again." };

		it("puts the server back with its values, agents and place, and no answer holds a value", async () => {
			await approveDocs(["claude-code"]);
			await approveWeb("/v1", { key: SECRET });
			const stored = await service.storedServers();
			const shown = await service.sharedSet();
			const sent = (await service.forRun("claude-code", home)).servers;

			const removed = await service.removeSharedServer("docs");

			expect(removed.servers.map((s) => s.name)).toEqual(["web"]);
			expect((await service.forRun("claude-code", home)).servers.map((s) => s.name)).toEqual(["pl-web"]);

			const restored = await service.restoreSharedServer(removed.undo as string);

			expect(await service.storedServers()).toEqual(stored);
			expect(restored).toEqual(shown);
			expect((await service.forRun("claude-code", home)).servers).toEqual(sent);
			expect(JSON.stringify([removed, restored])).not.toContain(SECRET);
			expect(JSON.stringify([removed, restored])).not.toContain(ARG);
		});

		it("refuses a second restore and changes nothing", async () => {
			await approveDocs();
			const { undo } = await service.removeSharedServer("docs");
			await service.restoreSharedServer(undo as string);
			const stored = await service.storedServers();

			await expect(service.restoreSharedServer(undo as string)).rejects.toMatchObject(ENDED);
			expect(await service.storedServers()).toEqual(stored);
		});

		it("refuses a restore once the time has ended", async () => {
			await approveDocs();
			const { undo } = await service.removeSharedServer("docs");
			const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000 + 1);
			try {
				await expect(service.restoreSharedServer(undo as string)).rejects.toMatchObject(ENDED);
			} finally {
				later.mockRestore();
			}
			expect(await names()).toEqual([]);
		});

		it("refuses while a server of the same name stands, and restores once that one is gone", async () => {
			await approveDocs(["codex"]);
			const stored = await service.storedServers();
			const { undo } = await service.removeSharedServer("docs");
			await approveDocs(["claude-code"]);
			const replaced = await service.storedServers();

			await expect(service.restoreSharedServer(undo as string)).rejects.toMatchObject({
				code: "CONFLICT",
				message: 'A server named "docs" was added since. Remove it first.',
			});
			expect(await service.storedServers()).toEqual(replaced);

			await service.removeSharedServer("docs");
			await service.restoreSharedServer(undo as string);
			expect(await service.storedServers()).toEqual(stored);
		});

		it("has nothing to undo for a name that is not there", async () => {
			expect((await service.removeSharedServer("absent")).undo).toBeNull();
		});
	});

	it("two approvals at once keep both servers", async () => {
		await Promise.all([approveDocs(), approveWeb("/v1", { key: SECRET })]);
		expect((await names()).sort()).toEqual(["docs", "web"]);
	});

	it("a membership change whose second write fails leaves servers and instructions as they were", async () => {
		await approveDocs(["claude-code"]);
		type Interactive = (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
		const real = prisma.$transaction.bind(prisma) as Interactive;
		const failing: Interactive = (fn) =>
			real(async (tx) => {
				const t = tx as { setting: { upsert: (a: unknown) => Promise<unknown> } };
				let writes = 0;
				const setting = new Proxy(t.setting, {
					get: (target, k) =>
						k === "upsert"
							? (a: unknown) => (++writes === 2 ? Promise.reject(new Error("disk full")) : target.upsert(a))
							: Reflect.get(target, k),
				});
				return fn({ setting });
			});
		vi.spyOn(prisma, "$transaction").mockImplementationOnce(failing as typeof prisma.$transaction);
		await expect(service.setMembership("codex", true)).rejects.toThrow("disk full");
		const set = await service.sharedSet();
		expect([set.servers[0]?.recipients, set.instructionsFor]).toEqual([["claude-code"], []]);
	});

	it("takes a 33rd server", async () => {
		for (let i = 0; i < 32; i++)
			await service.approveSharedServer({ name: `s${i}`, def: docsDef, values: {}, recipients: [], from: null });
		await service.approveSharedServer({ name: "s32", def: docsDef, values: {}, recipients: [], from: null });
		await service.approveSharedServer({ name: "s0", def: docsDef, values: {}, recipients: ["codex"], from: null });
		const set = await service.sharedSet();
		expect([set.servers.length, set.servers.find((s) => s.name === "s0")?.recipients]).toEqual([33, ["codex"]]);
	});

	it("the preview masks every argument and the URL path, and never returns sign-in, query or fragment", async () => {
		const sources = await service.sharedSources();
		expect(sources.filter((s) => s.agent === "claude-code").map((s) => [s.key, s.transport])).toEqual([
			["docs", "stdio"],
			["web", "http"],
		]);
		const sourceEnv = { ...process.env, HOME: home, USERPROFILE: home } as Record<string, string>;
		const web = await service.preview({ agent: "claude-code", path: claudeJson, key: "web" });
		expect(web).toEqual({
			source: { agent: "claude-code", path: claudeJson, key: "web" },
			transport: "http",
			command: null,
			args: [],
			origin: "https://mcp.example",
			hasPath: true,
			removed: ["sign-in", "query", "fragment"],
			env: [],
			headers: [],
			revision: mcpSourceHash(readMcpSource("claude-code", sourceEnv, claudeJson, "web")),
		});
		const docs = await service.preview({ agent: "claude-code", path: claudeJson, key: "docs" });
		expect([docs.args, docs.env, JSON.stringify(docs).includes(ARG)]).toEqual([[null, null], ["TOKEN"], false]);
		expect(await service.reveal({ source: docs.source, row: 1, revision: docs.revision })).toEqual({ value: ARG });
		expect(await service.reveal({ source: web.source, row: "path", revision: web.revision })).toEqual({ value: `/v1/${ARG}` });
	});

	it("refuses a reveal or an approval of a source that changed since its preview", async () => {
		const docs = await service.preview({ agent: "claude-code", path: claudeJson, key: "docs" });
		await expect(service.reveal({ source: docs.source, row: 1, revision: "older" })).rejects.toEqual(
			refused("The source changed since it was shown; open it again"),
		);
		await expect(
			service.approveSharedServer({
				name: "docs",
				def: docsDef,
				values: {},
				recipients: [],
				from: { ...docs.source, revision: "older" },
			}),
		).rejects.toEqual(refused("The source changed since it was shown; open it again"));
		expect(await names()).toEqual([]);
	});

	it("What loads and the run file agree on both servers, with the literal argument in the file and secret values only in the child env", async () => {
		await approveDocs([runFileAgent.id]);
		await approveWeb("/v1", {}, [runFileAgent.id], []);
		const view = await service.loadout({ id: runFileAgent.id });
		const cwd = join(env.root, "run-file-ws");
		const runDir = join(env.root, "run-file-run");
		mkdirSync(cwd, { recursive: true });
		const shared = await service.forRun(runFileAgent.id, cwd);
		const run = prepareRunEnv({ harness: runFileAgent.id, descriptor: runFileAgent, cwd, runDir, shared, hostEnv: {} });
		const text = readFileSync(join(runDir, "config", GATEWAY_RUN_FILE), "utf8");
		expect([
			view.items.filter((i) => i.scope === "prismalens").map((i) => [i.name, i.state, i.note ?? null]),
			shared?.servers,
			Object.keys((JSON.parse(text) as { mcpServers: object }).mcpServers),
			[text.includes(ARG), text.includes(SECRET)],
			run.args,
		]).toEqual([
			[
				["pl-docs", "loads", null],
				["pl-web", "loads", null],
			],
			[],
			["pl-docs", "pl-web"],
			[true, false],
			["--acp", "--mcp-config", join(runDir, "config", GATEWAY_RUN_FILE)],
		]);
		// Expand each placeholder once with the child environment.
		const resolved = JSON.parse(text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k: string) => run.env[k] ?? "<unset>")) as {
			mcpServers: Record<string, Record<string, unknown>>;
		};
		expect([resolved.mcpServers["pl-docs"], resolved.mcpServers["pl-web"]]).toEqual([
			{ command, args: ["--root", ARG, SECRET], env: { TOKEN: SECRET } },
			{ type: "http", url: "https://mcp.example/v1", headers: {} },
		]);
	});
});

describe("What loads merges only a matching session's report (#1180 §3.1)", () => {
	const project = join(env.root, "project");
	let repositoryId = "";
	let n = 0;
	const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));

	async function reportOn(
		fingerprint: string,
		profile: "own" | "clean",
		createdAt = at(0),
		items: Record<string, unknown>[] = [
			{ kind: "mcp", name: "db", scope: "repo", path: join(project, ".mcp.json"), disk: true, reported: null, state: "failed" },
			{ kind: "plugin", name: "lint@m", scope: "plugin", path: null, disk: true, reported: null, state: "loads" },
			{ kind: "mcp", name: "docs", scope: "global", path: null, disk: true, reported: null, state: "loads" },
		],
	) {
		const inv = await prisma.thread.create({
			data: { harness: "claude-code", repositoryId },
		});
		await prisma.threadEvent.create({
			data: {
				threadId: inv.id,
				seq: n++,
				branchId: "main",
				createdAt,
				event: JSON.stringify({ kind: "agent_loadout", profile, cwd: project, fingerprint, items }),
			},
		});
		return inv.id;
	}
	const ownFingerprint = async () => (await service.forRun("claude-code", project)).fingerprint;

	beforeAll(async () => {
		mkdirSync(project, { recursive: true });
		repositoryId = (await prisma.repository.create({ data: { fullName: "local/project", url: project } })).id;
	});
	beforeEach(() => {
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "db" } } }));
	});

	it("merges the newest own-profile report whose fingerprint matches; a clean-profile view ignores it", async () => {
		expect((await service.loadout({ id: "claude-code", repositoryId })).report).toBeNull();
		const fp = await ownFingerprint();
		await reportOn(fp, "own", at(1));
		const newer = await reportOn(fp, "own", at(2));
		const merged = await service.loadout({ id: "claude-code", repositoryId });
		expect(merged.report?.threadId).toBe(newer);
		expect(merged.items.find((i) => i.name === "db")).toMatchObject({ disk: true, state: "failed", scope: "repo" });
		expect(merged.items.find((i) => i.name === "lint@m")).toMatchObject({ disk: false, state: "loads" });
		// Claude's init gives no path: its row merges into the disk row by kind, name and scope.
		expect(merged.items.filter((i) => i.name === "docs").map((i) => [i.disk, i.state, i.path])).toEqual([
			[true, "loads", claudeJson],
		]);
		const clean = await service.loadout({ id: "claude-code", repositoryId, profile: "clean" });
		expect([clean.report, clean.staleReport, clean.items.some((i) => i.name === "lint@m")]).toEqual([null, null, false]);
	});

	it("merges what Codex says of a file into its disk row when the two name it by different paths to one file", async () => {
		// Codex 0.171.0 names a file by its real path; the disk read keeps the path the env spells.
		const file = join(home, ".codex", "hooks.json");
		const via = join(env.root, "home-via");
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "x" }] }] } }));
		symlinkSync(home, via, "junction");
		codexSaid.items = [
			{ kind: "hook", name: "SessionStart", scope: "global", path: join(via, ".codex", "hooks.json"), disk: true, reported: "2026-11-27T00:00:00.000Z", state: "untrusted" },
		];
		try {
			const view = await service.loadout({ id: "codex", repositoryId });
			expect(view.items.filter((i) => i.kind === "hook").map((i) => [i.name, i.state, i.disk, i.path])).toEqual([
				["SessionStart", "untrusted", true, file],
			]);
		} finally {
			codexSaid.items = null;
			rmSync(via, { recursive: true, force: true });
			rmSync(file, { force: true });
		}
	});

	it("a clean-profile view leaves out what Codex said its own config loads; the own view keeps it", async () => {
		codexSaid.items = [
			{ kind: "hook", name: "SessionStart", scope: "global", path: join(env.root, "home", ".codex", "hooks.json"), disk: true, reported: "2026-11-27T00:00:00.000Z", state: "loads" },
		];
		const said = async (profile: "own" | "clean") =>
			(await service.loadout({ id: "codex", repositoryId, profile })).items.filter((i) => i.kind === "hook").map((i) => [i.name, i.state]);
		try {
			expect([await said("own"), await said("clean")]).toEqual([[["SessionStart", "loads"]], []]);
		} finally {
			codexSaid.items = null;
		}
	});

	it("a config edit after the last run drops the merge and points at that run as a different setup", async () => {
		const thread = await reportOn(await ownFingerprint(), "own");
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "db2" } } }));
		const after = await service.loadout({ id: "claude-code", repositoryId });
		expect([after.report, after.staleReport?.threadId]).toEqual([null, thread]);
		expect(after.items.find((i) => i.name === "db")).toMatchObject({ state: "in-project", reported: null });
	});

	it("removing the agent from a shared server's recipients makes its report a different setup", async () => {
		await approveWeb("/v1", {}, ["claude-code"], []);
		const thread = await reportOn(await ownFingerprint(), "own", at(1), [
			{ kind: "mcp", name: "pl-web", scope: "prismalens", path: null, disk: false, reported: null, state: "loads" },
		]);
		expect((await service.loadout({ id: "claude-code", repositoryId })).report?.threadId).toBe(thread);
		await approveWeb("/v1", {}, [], []);
		const after = await service.loadout({ id: "claude-code", repositoryId });
		expect([after.report, after.staleReport?.threadId, after.items.find((i) => i.name === "pl-web")?.state]).toEqual([
			null,
			thread,
			"not-sent",
		]);
	});

	it("finds a matching report behind 20 newer reports of other setups", async () => {
		const match = await reportOn(await ownFingerprint(), "own", at(1));
		for (let i = 0; i < 20; i++) await reportOn(`other-${i}`, "own", at(2 + i));
		expect((await service.loadout({ id: "claude-code", repositoryId })).report?.threadId).toBe(match);
	});

	it("a pathless project-scope report marks the project row, not a global row of the same name", async () => {
		writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command: "d" } } }));
		await reportOn(await ownFingerprint(), "own", at(1), [
			{ kind: "mcp", name: "docs", scope: "repo", path: null, disk: true, reported: null, state: "loads" },
		]);
		const view = await service.loadout({ id: "claude-code", repositoryId });
		expect(view.items.filter((i) => i.name === "docs").map((i) => [i.scope, i.state])).toEqual([
			["global", "found"],
			["repo", "loads"],
		]);
	});
});

describe("a stored set this version can't read", () => {
	const MESSAGE = "The saved PrismaLens set can't be read by this version; nothing was changed";
	const unreadableRow = { kind: "mcp", name: "PrismaLens set", scope: "prismalens", state: "failed", note: "Can't be read by this version" };
	const webDef = { type: "http" as const, url: "https://mcp.example/v1", query: ["key"], headers: [] };
	const rows = () =>
		prisma.setting.findMany({ where: { key: { in: [SHARED_SERVERS_KEY, SHARED_SET_KEY] } }, orderBy: { key: "asc" } });
	const storedRow = () => prisma.setting.findUniqueOrThrow({ where: { key: SHARED_SERVERS_KEY } });
	const outcome = (p: Promise<unknown>) =>
		p.then(
			() => "resolved",
			(e: { name: string; code?: string; message: string }) => ({ name: e.name, code: e.code, message: e.message }),
		);

	// The corrupt fixture's one warning stays out of the test output; any other reaches the warnings gate.
	const EXPECTED_WARNING = 'Unreadable PrismaLens set: [{"code":"invalid_type","path":[0,"hash"]}]';
	let filtered: { mockRestore(): void };
	beforeEach(() => {
		const warn = Logger.prototype.warn;
		filtered = vi.spyOn(Logger.prototype, "warn").mockImplementation(function (this: Logger, ...args: Parameters<Logger["warn"]>) {
			if (args.length !== 1 || args[0] !== EXPECTED_WARNING) warn.apply(this, args);
		});
	});
	afterEach(() => {
		filtered.mockRestore();
	});

	/** Two servers approved, then `docs` loses `hash`; `web` stays valid, so a partial read would show it. */
	async function breakStoredSet(recipients = ["claude-code", "codex"]) {
		await approveDocs(recipients);
		await approveWeb("/v1", { key: SECRET }, recipients);
		await service.updateSharedSet({ instructionsFor: ["claude-code"] });
		const stored = credentials.decryptFromBase64<Record<string, unknown>[]>((await storedRow()).value);
		delete stored.find((s) => s.name === "docs")?.hash;
		await prisma.setting.update({
			where: { key: SHARED_SERVERS_KEY },
			data: { value: credentials.encryptToBase64(stored) },
		});
	}

	it("reads as unreadable with no servers", async () => {
		await breakStoredSet();
		const set = await service.sharedSet();
		expect([set.unreadable, set.servers]).toEqual([true, []]);
	});

	it.each([
		["approving a new server", () => service.approveSharedServer({ name: "extra", def: docsDef, values: {}, recipients: ["codex"], from: null })],
		["a value update", () => service.approveSharedServer({ name: "web", def: webDef, values: { key: "new-value" }, recipients: ["claude-code", "codex"], from: null })],
		["a recipients change", () => service.approveSharedServer({ name: "web", def: webDef, values: {}, recipients: [], from: null })],
		["removing a server", () => service.removeSharedServer("docs")],
		["removing a name that is not there", () => service.removeSharedServer("absent")],
		["adding an agent's membership", () => service.setMembership("copilot", true)],
		["dropping an agent's membership", () => service.setMembership("claude-code", false)],
	])("refuses %s with the exact error and leaves both rows as they were", async (_path, write) => {
		await breakStoredSet();
		const before = await rows();
		const got = await outcome(write());
		expect([got, await rows()]).toEqual([{ name: "AgentSetupError", code: "BAD_REQUEST", message: MESSAGE }, before]);
	});

	it("What loads shows one failed row for the set and no server of it", async () => {
		await breakStoredSet();
		const items = (await service.loadout({ id: "codex" })).items.filter((i) => i.scope === "prismalens" && i.kind === "mcp");
		expect(items).toMatchObject([unreadableRow]);
	});

	it("What loads keeps the failed set row among its 500 rows when 500 skills are on disk", async () => {
		await breakStoredSet();
		const skills = join(home, ".claude", "skills");
		try {
			for (let i = 0; i < 500; i++) {
				mkdirSync(join(skills, `s${i}`), { recursive: true });
				writeFileSync(join(skills, `s${i}`, "SKILL.md"), "x");
			}
			const { items } = await service.loadout({ id: "claude-code" });
			expect([items.length, items.filter((i) => i.name === "PrismaLens set")]).toEqual([
				500,
				[{ ...unreadableRow, path: null, disk: false, reported: null }],
			]);
		} finally {
			rmSync(skills, { recursive: true, force: true });
		}
	});

	it("delivers no shared server and no stored value to a run, over ACP or through a run file", async () => {
		await breakStoredSet(["claude-code", runFileAgent.id]);
		const cwd = join(env.root, "unreadable-ws");
		const runDir = join(env.root, "unreadable-run");
		mkdirSync(cwd, { recursive: true });
		const acp = await service.forRun("claude-code", cwd);
		const shared = await service.forRun(runFileAgent.id, cwd);
		const run = prepareRunEnv({ harness: runFileAgent.id, descriptor: runFileAgent, cwd, runDir, shared, hostEnv: {} });
		const sent = JSON.stringify([acp, shared, run.args, run.env]);
		expect([acp.servers, acp.hidden, shared.servers, shared.hidden, sent.includes("pl-"), sent.includes(SECRET)]).toEqual([
			[],
			[],
			[],
			[],
			false,
			false,
		]);
	});

	it("logs the schema issue once however often the row is read, without a value, argument or URL", async () => {
		await breakStoredSet();
		vi.resetModules();
		const fresh = await import("./agent-setup.service.js");
		// The service loaded above logs through the logger loaded with it.
		const { Logger: FreshLogger } = await import("../../host/logger/index.js");
		const spies = (["debug", "info", "warn", "error"] as const).map((level) =>
			vi.spyOn(FreshLogger.prototype, level).mockImplementation(() => {}),
		);
		try {
			const first = new fresh.AgentSetupService(...deps);
			await first.sharedSet();
			await first.sharedSet();
			await first.loadout({ id: "codex" });
			await first.forRun("codex", env.root);
			await first.removeSharedServer("docs").catch(() => undefined);
			await new fresh.AgentSetupService(...deps).sharedSet();
			const calls = spies.flatMap((s) => s.mock.calls).map((args) => JSON.stringify(args));
			const text = calls.join("\n");
			expect([
				calls.filter((c) => c.includes("hash")).length,
				[SECRET, ARG, command.replaceAll("\\", "\\\\"), "mcp.example"].filter((v) => text.includes(v)),
			]).toEqual([1, []]);
		} finally {
			for (const s of spies) s.mockRestore();
		}
	});

	it("a row that does not decrypt still throws the cipher's error, and is left as it was", async () => {
		await approveDocs();
		await prisma.setting.update({ where: { key: SHARED_SERVERS_KEY }, data: { value: "bm90LWEtY2lwaGVydGV4dA==" } });
		const before = await rows();
		let cipher = "";
		try {
			credentials.decryptFromBase64(before[0]?.value ?? "");
		} catch (e) {
			cipher = (e as Error).message;
		}
		const thrown = async (p: Promise<unknown>) => p.then(() => "resolved", (e: Error) => e.message);
		expect([
			cipher.length > 0,
			await thrown(service.sharedSet()),
			await thrown(approveWeb("/v1", { key: SECRET })),
			await rows(),
		]).toEqual([true, cipher, cipher, before]);
	});

	it("a readable set, or none, is not marked unreadable through approve, value update, recipients and remove", async () => {
		const state = async () => {
			const set = await service.sharedSet();
			return [set.unreadable, set.servers.map((s) => [s.name, s.recipients, s.missingValues])];
		};
		const none = await state();
		await approveDocs(["codex"]);
		await approveWeb("/v1", { key: SECRET });
		await approveWeb("/v1", { key: "new-value" });
		const updated = (await service.storedServers()).find((s) => s.name === "web")?.values;
		await approveWeb("/v1", {}, ["codex"]);
		await service.setMembership("claude-code", true);
		const both = await state();
		await service.removeSharedServer("docs");
		expect([none, updated, both, await state()]).toEqual([
			[false, []],
			{ key: "new-value" },
			[false, [["docs", ["codex", "claude-code"], []], ["web", ["codex", "claude-code"], []]]],
			[false, [["web", ["codex", "claude-code"], []]]],
		]);
	});
});