// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Project import against a real database and real folders (#1239 (c), (d) 2-4): dedupe against
 * saved projects, commit, host-only routes and logs. History readers are fakes naming those folders.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 5_000 }); // slowest test 279 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pl-import-int-")));
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "pl-import-home-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	process.env.HOME = home;
	process.env.GIT_CONFIG_NOSYSTEM = "1";
	return { root, home };
});

const kids = vi.hoisted(() => ({ calls: [] as { fn: string; file: unknown; args: unknown }[] }));
vi.mock("node:child_process", async (orig) => {
	const actual = (await orig()) as Record<string, unknown>;
	const out: Record<string, unknown> = { ...actual };
	for (const fn of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
		const real = actual[fn] as (...a: unknown[]) => unknown;
		out[fn] = (...a: unknown[]) => {
			kids.calls.push({ fn, file: a[0], args: a[1] });
			return real(...a);
		};
	}
	return { ...out, default: out };
});

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Logger, type LoggerService } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ACCESS_SCOPE, OPERATOR_SCOPES, OPERATE_SCOPE, READ_SCOPE } from "../../../host/auth/index.js";
import { telemetryStub } from "../../../../test/factories/index.js";

const { PrismaService } = await import("../../../store/prisma/prisma.service.js");
const { CredentialsService } = await import("../../../integrations/api/crypto/credentials.service.js");
const { IntegrationsService } = await import("../../../integrations/api/integrations.service.js");
const { GitCredentialService } = await import("../../../integrations/api/git-credential.service.js");
const { RepositoriesService } = await import("../repositories.service.js");
const { RepoSourceService } = await import("../../../agents/harness/repo-source.service.js");
const { HOST_ONLY } = await import("../../../host/access/host.js");
const { ProjectImportService } = await import("./project-import.service.js");
const { ProjectImportController } = await import("./project-import.controller.js");
const { nodeProbeIo } = await import("./probe.js");
const F = await import("./__fixtures__/fake-disk.js");

type HistoryResult = import("@prismalens/agent-host/registry").HistoryResult;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
function gitRepo(dir: string, origin?: string) {
	mkdirSync(dir, { recursive: true });
	git(dir, "init", "-q", "-b", "main");
	git(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
	if (origin) git(dir, "remote", "add", "origin", origin);
	return dir;
}

const W = (name: string) => join(env.root, "w", name);
const APP = W("App");
const ORIGIN_GH = W("FromGithub");
const PLAIN = W("Plain");
const OTHER_HOST = W("OtherHost");
const SECRETIVE = W("SecretClientProject");
const GONE = W("DeletedFolder");

let prisma: InstanceType<typeof PrismaService>;
let repos: InstanceType<typeof RepositoriesService>;
let svc: InstanceType<typeof ProjectImportService>;
let readers: Record<string, HistoryResult | (() => never)>;
const ioCalls: string[] = [];

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import("../../../store/migrator/index.js");
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
	const creds = new CredentialsService(new ConfigService({ PRISMALENS_ENCRYPTION_KEY: "0123456789abcdef".repeat(4) }));
	const telemetry = telemetryStub();
	const integrations = new IntegrationsService(prisma, creds, telemetry);
	integrations.onModuleInit();
	const gitCreds = new GitCredentialService(prisma, creds, integrations);
	repos = new RepositoriesService(prisma, new RepoSourceService(), gitCreds, telemetry);

	gitRepo(APP);
	gitRepo(ORIGIN_GH, "git@github.com:O/r.git");
	mkdirSync(PLAIN, { recursive: true });
	gitRepo(OTHER_HOST, "https://git.example/Team/app");
	gitRepo(SECRETIVE, "https://github.com/secret-owner/secret-repo.git");
}, 60_000);

afterAll(async () => {
	await prisma?.$disconnect();
	rmSync(env.root, { recursive: true, force: true });
	rmSync(env.home, { recursive: true, force: true });
});

beforeEach(async () => {
	await prisma.repository.deleteMany({});
	await prisma.setting.deleteMany({ where: { key: "projects.import.dismissed" } });
	kids.calls.length = 0;
	ioCalls.length = 0;
	readers = {
		"claude-code": F.found(F.row(APP, F.NOW), F.row(ORIGIN_GH, F.NOW - 1), F.row(PLAIN, F.NOW - 2), F.row(OTHER_HOST, F.NOW - 3)),
	};
	svc = new ProjectImportService(prisma, repos);
	Object.assign(svc.deps, {
		home: env.home,
		tmpdir: join(env.root, "no-temp-here"),
		dataDir: join(env.root, "data"),
		agents: F.scanAgents(["claude-code", "codex", "opencode"]),
		now: () => F.NOW,
		listVolumes: async () => F.volumesFixedFor(env.root),
		readMountinfo: async () => "22 1 8:1 / / rw - ext4 /dev/sda1 rw",
		io: {
			lstat: (p: string) => (ioCalls.push(p), nodeProbeIo.lstat(p)),
			readlink: (p: string) => (ioCalls.push(p), nodeProbeIo.readlink(p)),
			readFile: (p: string) => (ioCalls.push(p), nodeProbeIo.readFile(p)),
			realpath: (p: string) => (ioCalls.push(p), nodeProbeIo.realpath(p)),
		},
		runRoots: () => [],
		startReader: (agent: { id: string }) => {
			const r = readers[agent.id];
			if (typeof r === "function")
				return { result: Promise.resolve().then(() => r()), stop: () => {}, exited: Promise.resolve() };
			return F.answered(r ?? { status: { state: "not-installed" }, rows: [] });
		},
	});
});

const addUrl = (url: string, fullName: string) =>
	prisma.repository.create({ data: { sourceKind: "url", url, fullName } });
const flags = (cs: { path: string; alreadyAdded: boolean; checked: boolean }[], path: string) => {
	const c = cs.find((x) => x.path === path);
	return c ? [c.alreadyAdded, c.checked] : "missing";
};

describe("Already added (#1239 (c) 1, 4)", () => {
	it("shows the saved folder and a folder whose origin is git@github.com:O/r.git under Already added, never checked", async () => {
		await repos.addSource({ source: APP });
		await addUrl("https://github.com/o/r", "o/r");
		const out = await svc.scan();
		expect(flags(out.candidates, APP)).toEqual([true, false]);
		expect(flags(out.candidates, ORIGIN_GH)).toEqual([true, false]);
		expect(flags(out.candidates, PLAIN)).toEqual([false, true]);
	}, 30_000);

	it("does not mark https://git.example/Team/app as Already added for a saved https://git.example/Team/App", async () => {
		await addUrl("https://git.example/Team/App", "Team/App");
		const out = await svc.scan();
		expect(flags(out.candidates, OTHER_HOST)).toEqual([false, true]);
	}, 30_000);
});

describe("commit (#1239 (c) 2, 3)", () => {
	it("answers already-added for a stale selection whose origin was added by hand since the scan, writing nothing", async () => {
		const out = await svc.scan();
		expect(flags(out.candidates, ORIGIN_GH)).toEqual([false, true]);
		const byHand = await addUrl("https://github.com/o/r", "o/r");
		const res = await svc.commit([ORIGIN_GH]);
		expect(res.results.map((r) => [r.path, r.outcome, r.repositoryId])).toEqual([[ORIGIN_GH, "already-added", byHand.id]]);
		expect(await prisma.repository.count()).toBe(1);
	}, 30_000);

	it("adds a chosen folder exactly once, as a folder project at its own path", async () => {
		const res = await svc.commit([PLAIN]);
		const rows = await prisma.repository.findMany({ select: { id: true, url: true, sourceKind: true, subPath: true, plain: true } });
		expect(rows).toEqual([{ id: res.results[0]?.repositoryId, url: PLAIN, sourceKind: "folder", subPath: null, plain: true }]);
		expect(res.results.map((r) => [r.path, r.outcome])).toEqual([[PLAIN, "added"]]);
		const again = await svc.commit([PLAIN]);
		expect(again.results.map((r) => [r.outcome, r.repositoryId])).toEqual([["already-added", rows[0]?.id]]);
	}, 30_000);

	it("answers already-added, writing nothing, for a git folder already added by hand", async () => {
		const byHand = await repos.addSource({ source: APP });
		const res = await svc.commit([APP]);
		expect(await prisma.repository.count()).toBe(1);
		expect(res.results.map((r) => [r.outcome, r.repositoryId])).toEqual([["already-added", byHand.id]]);
	}, 30_000);

	it("leaves one Repository row after two concurrent commits of the same candidate", async () => {
		const [a, b] = await Promise.all([svc.commit([APP]), svc.commit([APP])]);
		expect(await prisma.repository.count()).toBe(1);
		expect(a.results[0]?.repositoryId).toBe(b.results[0]?.repositoryId);
	}, 30_000);
});

describe("commit stays local (#1239 (d) 2)", () => {
	it("spawns only addSource's git rev-parse and symbolic-ref", async () => {
		const res = await svc.commit([APP]);
		expect(res.results.map((r) => r.outcome)).toEqual(["added"]);
		const verbs = kids.calls.map((c) => {
			const args = (c.args as string[]) ?? [];
			return [basename(String(c.file)).replace(/\.exe$/i, ""), args.find((a) => a === "rev-parse" || a === "symbolic-ref") ?? args.join(" ")];
		});
		expect(verbs.filter(([file, verb]) => file !== "git" || (verb !== "rev-parse" && verb !== "symbolic-ref"))).toEqual([]);
		expect(new Set(verbs.map(([, v]) => v))).toEqual(new Set(["rev-parse", "symbolic-ref"]));
	}, 30_000);

	it("refuses a posted UNC path and a Z:\\ path not listed Fixed for that row, without opening either", async () => {
		const res = await svc.commit(["\\\\host\\share\\x", "Z:\\x", PLAIN]);
		const outcomes = res.results.map((r) => [r.path, r.outcome, typeof r.reason === "string" && r.reason.length > 0]);
		expect(outcomes).toEqual([
			["\\\\host\\share\\x", "failed", true],
			["Z:\\x", "failed", true],
			[PLAIN, "added", false],
		]);
		expect(ioCalls.filter((p) => /host|^z:/i.test(p))).toEqual([]);
		expect(kids.calls.filter((c) => JSON.stringify(c.args ?? "").match(/host|Z:/))).toEqual([]);
		expect(await prisma.repository.count()).toBe(1);
	}, 30_000);
});

describe("host only (#1239 (d) 3)", () => {
	const PORT = 6473;
	const who = (scopes: readonly string[], peer: string, host: string) => ({
		operator: { device: { id: "d1", scopes: [...scopes] } },
		socket: { remoteAddress: peer, localPort: PORT },
		headers: { host: `${host}:${PORT}`, origin: `http://${host}:${PORT}` },
	});
	const HOST_OWNER = who([ACCESS_SCOPE], "127.0.0.1", "127.0.0.1");
	const VIEW_AND_START = who([READ_SCOPE, OPERATE_SCOPE], "192.168.1.20", "192.168.1.5");
	const OPERATOR = who(OPERATOR_SCOPES, "192.168.1.21", "192.168.1.5");
	type Callable = { "~orpc": { handler: (o: { input: unknown; context: unknown }) => unknown } };
	const call = (route: unknown, request: unknown, input: unknown = {}) =>
		(route as Callable)["~orpc"].handler({ input, context: { request } });

	it.each([
		["a device paired with view and start-run scopes", VIEW_AND_START],
		["a device paired with --operator", OPERATOR],
	])("refuses %s with FORBIDDEN HOST_ONLY on scan, commit and dismiss, changes no row, and reads available: false", async (_n, device) => {
		const started = vi.fn();
		const before = svc.deps.startReader;
		svc.deps.startReader = (a, g, budget) => (started(), before(a, g, budget));
		const routes = new ProjectImportController(svc).projectImportRoutes();
		const outcomes: unknown[] = [];
		for (const [route, input] of [
			[routes.scanImport, {}],
			[routes.commitImport, { paths: [PLAIN] }],
			[routes.dismissImport, { dismissed: true }],
		] as const) {
			outcomes.push(await Promise.resolve(call(route, device, input)).then(() => "resolved", (e: unknown) => e));
		}
		const refused = { code: "FORBIDDEN", message: HOST_ONLY };
		expect(outcomes).toMatchObject([refused, refused, refused]);
		expect(await call(routes.importAvailable, device)).toMatchObject({ available: false });
		expect(started).not.toHaveBeenCalled();
		expect(await prisma.repository.count()).toBe(0);
		expect(await svc.dismissed()).toBe(false);
	}, 30_000);

	it("serves scan, commit and dismiss to the host's own session", async () => {
		const routes = new ProjectImportController(svc).projectImportRoutes();
		expect(await call(routes.importAvailable, HOST_OWNER)).toMatchObject({ available: true, dismissed: false });
		const scan = (await call(routes.scanImport, HOST_OWNER)) as { candidates: { path: string }[] };
		expect(scan.candidates.map((c) => c.path)).toContain(PLAIN);
		const commit = (await call(routes.commitImport, HOST_OWNER, { paths: [PLAIN] })) as { results: { outcome: string }[] };
		expect(commit.results.map((r) => r.outcome)).toEqual(["added"]);
		await call(routes.dismissImport, HOST_OWNER, { dismissed: true });
		expect(await call(routes.importAvailable, HOST_OWNER)).toMatchObject({ available: true, dismissed: true });
		await call(routes.dismissImport, HOST_OWNER, { dismissed: false });
	}, 30_000);
});

describe("first run is done (#1239 (e))", () => {
	const storeDismissed = (value: "true" | "false") =>
		prisma.setting.create({ data: { key: "projects.import.dismissed", value, type: "boolean" } });

	it("is not done with no stored answer and no project", async () => {
		expect(await svc.dismissed()).toBe(false);
	});

	it("is done with no stored answer once one project exists", async () => {
		await addUrl("https://github.com/o/one", "o/one");
		expect(await svc.dismissed()).toBe(true);
	});

	it("is not done when the stored answer is false, even with projects", async () => {
		await addUrl("https://github.com/o/one", "o/one");
		await storeDismissed("false");
		expect(await svc.dismissed()).toBe(false);
	});
});

describe("logs (#1239 (d) 4)", () => {
	it("logs no fixture path or remote during a scan with one failing reader", async () => {
		const lines: string[] = [];
		const capture: LoggerService = {
			log: (...a) => void lines.push(a.map(String).join(" ")),
			error: (...a) => void lines.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join(" ")),
			warn: (...a) => void lines.push(a.map(String).join(" ")),
			debug: (...a) => void lines.push(a.map(String).join(" ")),
			verbose: (...a) => void lines.push(a.map(String).join(" ")),
		};
		const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
			vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" "))));
		Logger.overrideLogger(capture);
		try {
			readers = {
				"claude-code": F.found(F.row(SECRETIVE, F.NOW), F.row(GONE, F.NOW - 1), F.row(PLAIN, F.NOW - 2)),
				codex: () => {
					throw Object.assign(new Error(`ENOENT: no such file or directory, open '${join(SECRETIVE, "rollout.jsonl")}'`), { code: "ENOENT" });
				},
			};
			const out = await svc.scan();
			expect(out.agents.find((a) => a.agent === "codex")?.state).toBe("unreadable");
			expect(out.candidates.map((c) => c.path).sort()).toEqual([PLAIN, SECRETIVE].sort());
		} finally {
			Logger.overrideLogger(new Logger());
			for (const s of consoleSpies) s.mockRestore();
		}
		const text = lines.join("\n");
		const needles = [SECRETIVE, GONE, PLAIN, "SecretClientProject", "DeletedFolder", "secret-owner", "secret-repo", env.root];
		expect(needles.flatMap((n) => [n, n.replace(/\\/g, "/")]).filter((n) => text.includes(n))).toEqual([]);
	}, 30_000);
});
