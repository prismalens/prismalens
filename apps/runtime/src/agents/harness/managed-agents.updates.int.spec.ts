// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Updating and rolling back installed copies, against a loopback registry and real folders.
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homePaths, openHome } from "../../host/config/index.js";
import { HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { shippedVersion } from "../../host/config/harness-selection.js";
import { firstValueFrom, take, toArray } from "rxjs";
import { create } from "tar";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { AgentChannels } from "./agent-channels.js";
import {
	AgentInstallError,
	AgentInstallService,
	qualifyAgent,
	type StagedAgent,
} from "./agent-install.service.js";
import { useAgentProgram } from "./agent-use.js";
import type { HarnessService } from "./harness.service.js";
import { ManagedAgentsService } from "./managed-agents.service.js";

/** The database client binds its file at import, so the scratch home it uses is fixed before the import. */
const scratch = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-managed-agents-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});
const { PrismaService } = await import("../../store/prisma/prisma.service.js");

vi.setConfig({ testTimeout: 20_000 });

const EXE = process.platform === "win32" ? ".exe" : "";
const PROTOCOL = "Unsupported ACP protocol version 2; expected 1";
const VENDOR = "@agentclientprotocol/codex-acp";
const CLIS = {
	opencode: { wrapper: "opencode-ai", files: [`bin/opencode${EXE}`] },
	copilot: { wrapper: "@github/copilot", files: [`copilot${EXE}`] },
	codex: {
		wrapper: "@openai/codex",
		files: [`vendor/x/bin/codex${EXE}`, `vendor/x/codex-path/rg${EXE}`],
	},
};

let home: string;
let origin: string;
let server: Server;
let checks: boolean;
const routes = new Map<string, unknown>();
const requests: string[] = [];
const releases: (() => void)[] = [];

beforeEach(async () => {
	home = mkdtempSync(join(tmpdir(), "updates-"));
	vi.stubEnv("PRISMALENS_HOME", home);
	openHome(home);
	checks = true;
	routes.clear();
	requests.length = 0;
	manifest({});
	server = createServer((req, res) => {
		const path = decodeURIComponent((req.url ?? "").split("?")[0] ?? "");
		requests.push(path);
		const body = routes.get(path) ?? 404;
		res.statusCode = typeof body === "number" ? body : 200;
		res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
	for (const release of releases.splice(0)) release();
	vi.unstubAllEnvs();
	server.closeAllConnections();
	await new Promise((done) => server.close(done));
	rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const write = (path: string, body: string) => {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, body);
};

function manifest(components: Record<string, object>) {
	routes.set("/compat.json", { schema: 1, components });
}
const broken = (range: string, note = "bad build") => ({
	range,
	rating: "broken",
	note,
	by: "nightly",
});
const rules = (ranges: object[], withdrawn: string[] = []) => ({
	ranges,
	withdrawn: withdrawn.map((version) => ({ version, reason: "x", by: "y" })),
});

/** An npm tarball at its own path, and the `dist` a packument names it by. */
async function packed(name: string, files: Record<string, string>) {
	const cwd = mkdtempSync(join(home, "pack-"));
	for (const [file, body] of Object.entries(files)) {
		write(join(cwd, "package", file), body);
		chmodSync(join(cwd, "package", file), 0o755);
	}
	const file = join(cwd, "package.tgz");
	await create({ cwd, file, gzip: true }, ["package"]);
	const bytes = readFileSync(file);
	const path = `/-/${name.replaceAll("/", "-")}.tgz`;
	routes.set(path, bytes);
	const sha = createHash("sha512").update(bytes).digest("base64");
	return { tarball: `${origin}${path}`, integrity: `sha512-${sha}` };
}

function packument(name: string, latest: string, versions: object) {
	routes.set(`/${name}`, { name, "dist-tags": { latest }, versions });
}

/** A CLI's wrapper and host package, one release per entry of `versions`. */
async function publishCli(
	agent: keyof typeof CLIS,
	latest: string,
	versions: Record<string, object>,
	body = (version: string) => `${agent} ${version}`,
) {
	const { wrapper, files } = CLIS[agent];
	const host = `${agent}-host`;
	const here = { os: [process.platform], cpu: [process.arch] };
	const wrappers: Record<string, object> = {};
	const hosts: Record<string, object> = {};
	for (const [version, extra] of Object.entries(versions)) {
		const dist = await packed(
			`${host}-${version}`,
			Object.fromEntries(files.map((file) => [file, body(version)])),
		);
		hosts[version] = { name: host, version, dist, ...here };
		wrappers[version] = {
			name: wrapper,
			version,
			dist,
			optionalDependencies: { [host]: version },
			...extra,
		};
	}
	packument(host, latest, hosts);
	packument(wrapper, latest, wrappers);
}

/** Our adapters package, one release per codex-acp version; the last is latest. */
async function publishAdapters(versions: string[], script = "", bundled?: string) {
	const name = "@prismalens/agent-adapters";
	const all: Record<string, object> = {};
	for (const [index, vendor] of versions.entries()) {
		const version = `0.0.${index + 1}`;
		const dist = await packed(`adapters-${version}`, {
			"dist/adapters/codex-acp.mjs": script,
			"dist/adapters/bundled.json": JSON.stringify({
				[VENDOR]: { script: "codex-acp.mjs", version: bundled ?? vendor },
			}),
		});
		const prismalens = { adapters: { [VENDOR]: vendor } };
		all[version] = { name, version, dist, prismalens };
	}
	packument(name, `0.0.${versions.length}`, all);
}

/** A copy as the installer leaves it, made the active version. */
function installed(component: string, version: string, previous?: string) {
	const dir = homePaths().agentBin(component as never);
	const entry = `agent${EXE}`;
	const body = `${component} ${version}`;
	write(join(dir, version, entry), body);
	chmodSync(join(dir, version, entry), 0o755);
	const entrySha256 = createHash("sha256").update(body).digest("hex");
	write(
		join(dir, version, ".complete"),
		JSON.stringify({ entry, entrySha256, pathDirs: [] }),
	);
	write(
		join(dir, "state.json"),
		JSON.stringify({ active: version, previous: previous ?? null }),
	);
}

const dirOf = (component: string) =>
	homePaths().agentBin(component as never);
const state = (component: string) =>
	JSON.parse(readFileSync(join(dirOf(component), "state.json"), "utf8"));
const versionsOnDisk = (component: string) =>
	readdirSync(dirOf(component))
		.filter((name) => name !== "state.json")
		.sort();

/** state.json and one version folder, byte for byte. */
function bytes(component: string, version: string) {
	const root = join(dirOf(component), version);
	const files = readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((item) => item.isFile())
		.map((item) => join(item.parentPath, item.name));
	return Object.fromEntries(
		[join(dirOf(component), "state.json"), ...files].map((file) => [
			relative(dirOf(component), file),
			readFileSync(file, "base64"),
		]),
	);
}

function setup(
	qualify: (staged: StagedAgent) => Promise<void> = async () => {},
	ownVersions?: () => Promise<{ cli?: string }>,
	prisma = {} as Pick<InstanceType<typeof PrismaService>, "setting">,
) {
	const channels = new AgentChannels({
		home,
		registry: `${origin}/`,
		acpUrl: `${origin}/acp.json`,
		compatUrl: `${origin}/compat.json`,
		checksOn: () => checks,
	});
	const installs = new AgentInstallService({
		home,
		channels,
		qualify,
		ownVersions,
	});
	const harness = { prepareManagedSelection: vi.fn() };
	const service = new ManagedAgentsService(
		channels,
		installs,
		harness as unknown as HarnessService,
		prisma,
		{ resetGeneration: () => 0, resetSince: () => false },
	);
	return { service, harness };
}

type Input = Parameters<ManagedAgentsService["update"]>[0];

/** Starts an update and returns its operation with the outcome still to come. */
async function start(service: ManagedAgentsService, input: Input) {
	const outcome = firstValueFrom(service.outcomes);
	const operation = await service.update(input);
	return { operation, outcome };
}
const apply = async (service: ManagedAgentsService, input: Input) =>
	(await start(service, input)).outcome;

/** The offers read from the test's registry; none at all means it didn't answer in time. */
async function offers(service: ManagedAgentsService) {
	const { rows } = await service.updates();
	if (!rows.length) throw new Error("The local registry didn't answer: no offer was read.");
	return rows;
}

const reaches = (service: ManagedAgentsService, jobs: object[]) =>
	vi.waitFor(() => expect(service.status()).toEqual(jobs), { timeout: 10_000 });

function hold(agent: Parameters<typeof useAgentProgram>[0]) {
	const release = useAgentProgram(agent);
	let held = true;
	const once = () => {
		if (held) release();
		held = false;
	};
	releases.push(once);
	return once;
}

const row = (agent: string, active: string, extra: object = {}) => ({
	agent,
	target: "cli",
	active,
	update: null,
	needsApp: null,
	rollback: null,
	...extra,
});
const to = (version: string) => ({ update: { version } });
const back = (active: string, previous: string) => ({
	rollback: { active, previous },
});
const REFUSED = {
	code: "BAD_REQUEST",
	message: "Check the available version and try again.",
};

async function opencode(...versions: string[]) {
	installed("opencode", "1.0.0");
	await publishCli(
		"opencode",
		versions.at(-1) as string,
		Object.fromEntries(versions.map((version) => [version, {}])),
	);
}

describe("updating and rolling back a copy", () => {
	it("installs the newer release, rolls back, then offers it again without touching the agent's source", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service, harness } = setup();
		const offered = [row("opencode", "1.0.0", to("1.2.0"))];
		expect((await service.updates()).rows).toEqual(offered);

		const { operation, outcome } = await start(service, {
			agent: "opencode",
			version: "1.2.0",
		});

		expect(await outcome).toEqual({
			...operation,
			kind: "agent-install",
			destination: "agent-settings",
			occurredAt: expect.any(String),
			result: "installed",
		});
		expect(state("opencode")).toEqual({ active: "1.2.0", previous: "1.0.0" });
		expect(versionsOnDisk("opencode")).toEqual(["1.0.0", "1.2.0"]);
		const updated = (await service.updates()).rows;
		expect(updated).toEqual([
			row("opencode", "1.2.0", back("1.2.0", "1.0.0")),
		]);

		await service.maintain(
			"opencode",
			"rollback",
			"cli",
			updated[0]?.rollback ?? undefined,
		);

		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
		expect((await service.updates()).rows).toEqual(offered);
		expect(harness.prepareManagedSelection.mock.calls).toEqual([]);
	});

	it("offers the update again after a rollback in a PrismaLens restarted since the update", async () => {
		await opencode("1.0.0", "1.2.0");
		const before = setup().service;
		await before.updates();
		await apply(before, { agent: "opencode", version: "1.2.0" });
		const { service } = setup();
		await service.updates();

		await service.maintain("opencode", "rollback");

		expect((await service.updates()).rows).toEqual([
			row("opencode", "1.0.0", to("1.2.0")),
		]);
	});
});

describe("which release is offered", () => {
	const all = ["1.0.0", "1.1.0", "1.2.0", "1.3.0"];

	it.each([
		["the newest is rated broken", rules([broken("1.3.0")]), "1.2.0"],
		["the newest two are withdrawn", rules([], ["1.3.0", "1.2.0"]), "1.1.0"],
		["every newer release is broken", rules([broken(">1.0.0")]), null],
	])("when %s", async (_, opencodeRules, expected) => {
		await opencode(...all);
		manifest({ opencode: opencodeRules });

		expect((await setup().service.updates()).rows).toEqual(
			expected ? [row("opencode", "1.0.0", to(expected))] : [],
		);
	});

	it("never one that is deprecated, a prerelease or above latest", async () => {
		installed("opencode", "1.0.0");
		await publishCli("opencode", "1.3.0", {
			"1.0.0": {},
			"1.1.0": {},
			"1.2.0": { deprecated: "do not use" },
			"1.2.1-beta.1": {},
			"1.3.0": {},
			"1.4.0": {},
		});
		manifest({ opencode: rules([broken("1.3.0")]) });

		expect((await setup().service.updates()).rows).toEqual([
			row("opencode", "1.0.0", to("1.1.0")),
		]);
	});
});

describe("with update checks off", () => {
	it("makes no request, offers only the rollback and refuses an update", async () => {
		await publishCli("opencode", "1.3.0", { "1.3.0": {} });
		installed("opencode", "1.0.0");
		installed("opencode", "1.2.0", "1.0.0");
		checks = false;
		const { service } = setup();

		expect((await service.updates()).rows).toEqual([
			row("opencode", "1.2.0", back("1.2.0", "1.0.0")),
		]);
		await expect(
			service.update({ agent: "opencode", version: "1.3.0" }),
		).rejects.toMatchObject(REFUSED);
		expect(requests).toEqual([]);
	});
});

describe("while a run is live", () => {
	it("waits with the copy unchanged and applies after the run ends", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = setup();
		const before = bytes("opencode", "1.0.0");
		const release = hold("opencode");

		const { operation, outcome } = await start(service, {
			agent: "opencode",
			version: "1.2.0",
		});
		await reaches(service, [{ ...operation, phase: "waiting" }]);

		expect(bytes("opencode", "1.0.0")).toEqual(before);
		release();
		expect(await outcome).toMatchObject({ result: "installed" });
		expect(state("opencode")).toEqual({ active: "1.2.0", previous: "1.0.0" });
	});

	it("changes nothing when cancelled while waiting", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = setup();
		const before = bytes("opencode", "1.0.0");
		hold("opencode");
		const { operation, outcome } = await start(service, {
			agent: "opencode",
			version: "1.2.0",
		});
		await reaches(service, [{ ...operation, phase: "waiting" }]);

		service.cancel("opencode", operation.id);

		expect(await outcome).toMatchObject({ result: "cancelled" });
		expect(bytes("opencode", "1.0.0")).toEqual(before);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
		expect(versionsOnDisk("opencode")).toEqual(["1.0.0"]);
	});

	it("keeps the held version through two updates in a row", async () => {
		await opencode("1.0.0", "1.1.0");
		const first = setup().service;
		await apply(first, { agent: "opencode", version: "1.1.0" });
		await publishCli("opencode", "1.2.0", { "1.1.0": {}, "1.2.0": {} });
		const { service } = setup();
		const before = bytes("opencode", "1.1.0");
		const release = hold("opencode");

		const { operation, outcome } = await start(service, {
			agent: "opencode",
			version: "1.2.0",
		});
		await reaches(service, [{ ...operation, phase: "waiting" }]);

		expect(bytes("opencode", "1.1.0")).toEqual(before);
		release();
		await outcome;
		expect(versionsOnDisk("opencode")).toEqual(["1.1.0", "1.2.0"]);
	});
});

describe("an agent and its adapter", () => {
	async function codex() {
		installed("codex", "1.0.0");
		installed("codex-acp", "2.0.0");
		await publishCli("codex", "1.2.0", { "1.0.0": {}, "1.2.0": {} });
		await publishAdapters(["2.0.0", "2.1.0"]);
		const needs = (range: string, adapter: string) => ({
			range,
			rating: "supported",
			note: "",
			by: "nightly",
			requires: { "codex-acp": adapter },
		});
		manifest({
			codex: rules([needs("<1.2.0", "<2.1.0"), needs(">=1.2.0", ">=2.1.0")]),
		});
	}
	const offer = { update: { version: "1.2.0", pair: "2.1.0" } };
	const input = { agent: "codex" as const, version: "1.2.0", pair: "2.1.0" };

	it("updates both in one step and rolls both back", async () => {
		await codex();
		const { service } = setup();
		expect(await offers(service)).toEqual([
			row("codex", "1.0.0", offer),
		]);

		expect(await apply(service, input)).toMatchObject({ result: "installed" });

		expect([state("codex"), state("codex-acp")]).toEqual([
			{ active: "1.2.0", previous: "1.0.0" },
			{ active: "2.1.0", previous: "2.0.0" },
		]);
		const cli = { active: "1.2.0", previous: "1.0.0" };
		const adapter = { active: "2.1.0", previous: "2.0.0" };
		const { rows } = await service.updates();
		expect(rows).toEqual([
			row("codex", "1.2.0", { rollback: { ...cli, pair: adapter } }),
			row("codex", "2.1.0", {
				target: "adapter",
				rollback: { ...adapter, pair: cli },
			}),
		]);

		await service.maintain(
			"codex",
			"rollback",
			"cli",
			rows[0]?.rollback ?? undefined,
		);

		expect([state("codex"), state("codex-acp")]).toEqual([
			{ active: "1.0.0", previous: "1.2.0" },
			{ active: "2.0.0", previous: "2.1.0" },
		]);
	});

	it("changes neither half when the second fails its check", async () => {
		await codex();
		const { service } = setup(async ({ component }) => {
			if (component === "codex-acp")
				throw new AgentInstallError("qualification", "no answer");
		});

		expect(await apply(service, input)).toMatchObject({
			result: "failed",
			reason: "This copy didn't pass verification.",
		});

		expect([state("codex"), state("codex-acp")]).toEqual([
			{ active: "1.0.0", previous: null },
			{ active: "2.0.0", previous: null },
		]);
		expect([versionsOnDisk("codex"), versionsOnDisk("codex-acp")]).toEqual([
			["1.0.0"],
			["2.0.0"],
		]);
	});

	// The adapter runs under Node on every platform, so the real check can start it.
	it("updates an adapter that the real check starts and asks to initialize", async () => {
		installed("codex", "1.0.0");
		installed("codex-acp", "2.0.0");
		const fake = fileURLToPath(
			new URL(
				"../../../../../scripts/fakes/fake-acp-agent.mjs",
				import.meta.url,
			),
		);
		const url = JSON.stringify(pathToFileURL(fake).href);
		await publishAdapters(
			["2.0.0", "2.1.0"],
			`process.argv[1] = ${JSON.stringify(fake)};\nawait import(${url});\n`,
		);
		const { service } = setup(qualifyAgent);
		expect((await service.updates()).rows).toEqual([
			row("codex", "2.0.0", { target: "adapter", ...to("2.1.0") }),
		]);

		expect(
			await apply(service, {
				agent: "codex",
				target: "adapter",
				version: "2.1.0",
			}),
		).toMatchObject({ result: "installed" });

		expect(state("codex-acp")).toEqual({ active: "2.1.0", previous: "2.0.0" });
	});
});

describe("a release that speaks a newer protocol", () => {
	const needsApp = [row("opencode", "1.0.0", { needsApp: "1.2.0" })];

	it.each([
		["a newer protocol", PROTOCOL, needsApp],
		["version 0", "Unsupported ACP protocol version 0; expected 1", []],
	])("is read from a manifest note naming %s", async (_, note, rows) => {
		await opencode("1.0.0", "1.2.0");
		manifest({ opencode: rules([broken("1.2.0", note)]) });

		expect((await setup().service.updates()).rows).toEqual(rows);
	});

	it("is remembered from a failed check", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = setup(async () => {
			throw new AgentInstallError("qualification", PROTOCOL);
		});

		expect(
			await apply(service, { agent: "opencode", version: "1.2.0" }),
		).toMatchObject({
			result: "failed",
			reason: "It needs a newer PrismaLens. Update PrismaLens first.",
		});

		expect((await service.updates()).rows).toEqual(needsApp);
		expect(existsSync(join(dirOf("opencode"), "1.2.0"))).toBe(false);
	});
});

describe("two agents", () => {
	it("updating one leaves the other's copy and row as they were", async () => {
		await opencode("1.0.0", "1.2.0");
		installed("copilot", "3.0.0");
		await publishCli("copilot", "3.1.0", { "3.0.0": {}, "3.1.0": {} });
		const { service } = setup();
		const other = row("copilot", "3.0.0", to("3.1.0"));
		const mine = async () =>
			(await service.updates()).rows.filter((item) => item.agent === "copilot");
		expect(await mine()).toEqual([other]);
		const before = bytes("copilot", "3.0.0");

		await apply(service, { agent: "opencode", version: "1.2.0" });

		expect(await mine()).toEqual([other]);
		expect(bytes("copilot", "3.0.0")).toEqual(before);
		expect(versionsOnDisk("copilot")).toEqual(["3.0.0"]);
	});
});

describe("what the agent will run is checked before its copies change", () => {
	const needs = (range: string, adapter: string) => ({
		range,
		rating: "supported",
		note: "",
		by: "nightly",
		requires: { "codex-acp": adapter },
	});
	/** CLI 1.2.0 needs the adapter from `next` on; older CLIs can't use it. */
	const split = (next: string) =>
		manifest({
			codex: rules([
				needs("<1.2.0", `<${next}`),
				needs(">=1.2.0", `>=${next}`),
			]),
		});
	async function published(adapters = ["2.0.0", "2.1.0"]) {
		await publishCli("codex", "1.2.0", { "1.0.0": {}, "1.2.0": {} });
		await publishAdapters(adapters);
	}
	async function paired(adapters?: string[]) {
		installed("codex", "1.0.0");
		installed("codex-acp", "2.0.0");
		await published(adapters);
		split("2.1.0");
	}
	const input = { agent: "codex" as const, version: "1.2.0", pair: "2.1.0" };
	const states = () => [state("codex"), state("codex-acp")];
	const conflict = (version: string) => ({
		code: "CONFLICT",
		message: `${version} doesn't work with this agent's other installed version.`,
	});

	it("offers no pair that the person's own CLI can't use", async () => {
		installed("codex", "1.1.0");
		installed("codex-acp", "2.0.0");
		await published();
		split("2.1.0");
		const { service } = setup(undefined, async () => ({ cli: "1.0.0" }));

		expect((await service.updates()).rows).toEqual([]);
	});

	it("fails a waiting update when the person switched to an own CLI it can't use", async () => {
		await paired();
		let own: { cli?: string } = {};
		const { service } = setup(undefined, async () => own);
		const release = hold("codex");
		const before = [bytes("codex", "1.0.0"), bytes("codex-acp", "2.0.0")];
		const { operation, outcome } = await start(service, input);
		await reaches(service, [{ ...operation, phase: "waiting" }]);

		own = { cli: "1.0.0" };
		release();

		expect(await outcome).toMatchObject({
			result: "failed",
			reason: "It doesn't work with the version this agent runs now.",
		});
		expect([bytes("codex", "1.0.0"), bytes("codex-acp", "2.0.0")]).toEqual(
			before,
		);
	});

	it("rolls a first paired update back to the built-in adapter", async () => {
		const shipped = shippedVersion(HARNESS_REGISTRY.codex.adapterPackage ?? "");
		if (!shipped) throw new Error("no built-in codex adapter");
		const next = `${Number(shipped.split(".")[0]) + 1}.0.0`;
		installed("codex", "1.0.0");
		await published([shipped, next]);
		split(next);
		const { service } = setup();
		const selection = join(dirOf("codex-acp"), "state.json");
		expect(existsSync(selection)).toBe(false);
		await apply(service, { ...input, pair: next });

		const { rows } = await service.updates();

		const rollback = {
			active: "1.2.0",
			previous: "1.0.0",
			pair: { active: next, previous: null },
		};
		expect(rows).toEqual([row("codex", "1.2.0", { rollback })]);
		await service.maintain(
			"codex",
			"rollback",
			"cli",
			rows[0]?.rollback ?? undefined,
		);
		expect(state("codex")).toEqual({ active: "1.0.0", previous: "1.2.0" });
		expect(existsSync(selection)).toBe(false);
	});

	it("refuses a single rollback once the adapter has moved past the old CLI", async () => {
		installed("codex", "1.0.0");
		installed("codex", "1.2.0", "1.0.0");
		installed("codex-acp", "2.0.0");
		await published();
		manifest({ codex: rules([needs("<1.2.0", "<2.1.0")]) });
		const { service } = setup();
		const listed = (await service.updates()).rows.find(
			(item) => item.target === "cli",
		)?.rollback;
		expect(listed).toEqual({ active: "1.2.0", previous: "1.0.0" });
		await apply(service, {
			agent: "codex",
			target: "adapter",
			version: "2.1.0",
		});
		const before = states();

		await expect(
			service.maintain("codex", "rollback", "cli", listed ?? undefined),
		).rejects.toMatchObject(conflict("1.0.0"));

		expect(states()).toEqual(before);
	});

	it("offers to switch both halves back with checks off, and does", async () => {
		await paired();
		const first = setup().service;
		await apply(first, input);
		const listed = (await first.updates()).rows[0]?.rollback;
		await first.maintain("codex", "rollback", "cli", listed ?? undefined);
		checks = false;
		const { service } = setup();
		const cli = { active: "1.0.0", previous: "1.2.0" };
		const adapter = { active: "2.0.0", previous: "2.1.0" };

		const { rows } = await service.updates();

		expect(rows).toEqual([
			row("codex", "1.0.0", { switchTo: { ...cli, pair: adapter } }),
			row("codex", "2.0.0", {
				target: "adapter",
				switchTo: { ...adapter, pair: cli },
			}),
		]);
		await service.maintain("codex", "rollback", "cli", rows[0]?.switchTo);
		expect(states()).toEqual([
			{ active: "1.2.0", previous: "1.0.0" },
			{ active: "2.1.0", previous: "2.0.0" },
		]);
	});

	it("offers the older adapter after the newest needs a newer PrismaLens", async () => {
		await paired(["2.0.0", "2.1.0", "2.2.0"]);
		const { service } = setup(async ({ component, version }) => {
			if (component === "codex-acp" && version === "2.2.0")
				throw new AgentInstallError("qualification", PROTOCOL);
		});

		expect(await apply(service, { ...input, pair: "2.2.0" })).toMatchObject({
			result: "failed",
			reason: "It needs a newer PrismaLens. Update PrismaLens first.",
		});

		expect((await service.updates()).rows).toEqual([
			row("codex", "1.0.0", { update: { version: "1.2.0", pair: "2.1.0" } }),
		]);
	});

	const one = { active: "1.0.0", previous: null };
	it.each([
		[
			"the program",
			{ active: "2.0.0", previous: null },
			{ active: "1.2.0", previous: "1.0.0" },
			{ active: "2.0.0", previous: null },
		],
		[
			"an adapter that had no selection",
			null,
			one,
			{ active: "2.1.0", previous: null },
		],
	])(
		"restores both selections at the next start after an exit that switched %s",
		async (_, adapterBefore, cliNow, adapterNow) => {
			installed("codex", "1.0.0");
			installed("codex", "1.2.0", "1.0.0");
			installed("codex-acp", "2.0.0");
			installed("codex-acp", "2.1.0");
			const select = (component: string, value: object) =>
				write(
					join(dirOf(component), "state.json"),
					JSON.stringify(value),
				);
			select("codex", cliNow);
			select("codex-acp", adapterNow);
			const journal = join(home, "tmp", "agent-pair.json");
			write(
				journal,
				JSON.stringify([
					{ component: "codex", state: one },
					{ component: "codex-acp", state: adapterBefore },
				]),
			);

			await new AgentInstallService({
				home,
				qualify: async () => {},
			}).onModuleInit();

			expect(state("codex")).toEqual(one);
			const selection = join(dirOf("codex-acp"), "state.json");
			expect(
				existsSync(selection) ? state("codex-acp") : null,
			).toEqual(adapterBefore);
			expect(existsSync(journal)).toBe(false);
		},
	);
});

describe("applyWhenIdle (Install when idle)", () => {
	const KEY = "opencode:cli@1.2.0";
	const TRIED = "agents.autoApplied";
	const RETRY = "agents.autoRetryAt";
	const COPILOT = "copilot:cli@3.1.0";
	async function copilot() {
		installed("copilot", "3.0.0");
		await publishCli("copilot", "3.1.0", { "3.0.0": {}, "3.1.0": {} });
	}
	/** Collects the next `count` outcomes, in the order they settle. */
	const settled = (service: ManagedAgentsService, count: number) =>
		firstValueFrom(service.outcomes.pipe(take(count), toArray()));
	let db: InstanceType<typeof PrismaService>;
	const withDb = () => setup(undefined, undefined, db);

	beforeAll(async () => {
		const { resolveMigrationsDir, runMigrations } = await import(
			"../../store/migrator/index.js"
		);
		await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
		db = new PrismaService();
		await db.$connect();
	});
	afterAll(async () => {
		await db.$disconnect();
		rmSync(scratch.root, { recursive: true, force: true, maxRetries: 5 });
	});
	beforeEach(async () => {
		await db.setting.deleteMany({ where: { key: { in: [TRIED, RETRY] } } });
	});

	it("starts each offered update once and installs it with no run using the agent", async () => {
		await opencode("1.0.0", "1.2.0");
		await copilot();
		const { service } = withDb();
		const outcomes = settled(service, 2);

		expect((await service.applyWhenIdle()).sort()).toEqual([COPILOT, KEY]);

		expect(
			(await outcomes).map(({ agent, target, version, result }) => ({ agent, target, version, result })).sort((a, b) => a.agent.localeCompare(b.agent)),
		).toEqual([
			{ agent: "copilot", target: "cli", version: "3.1.0", result: "installed" },
			{ agent: "opencode", target: "cli", version: "1.2.0", result: "installed" },
		]);
		expect([state("opencode"), state("copilot")]).toEqual([
			{ active: "1.2.0", previous: "1.0.0" },
			{ active: "3.1.0", previous: "3.0.0" },
		]);
		expect(await service.applyWhenIdle()).toEqual([]);
		expect(versionsOnDisk("opencode")).toEqual(["1.0.0", "1.2.0"]);
	});

	it("starts a version only once: after a rollback offers it again, a second call starts nothing", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		const outcome = firstValueFrom(service.outcomes);
		expect(await service.applyWhenIdle()).toEqual([KEY]);
		await outcome;
		await service.maintain("opencode", "rollback");
		expect((await service.updates()).rows).toEqual([
			row("opencode", "1.0.0", to("1.2.0")),
		]);

		expect(await service.applyWhenIdle()).toEqual([]);

		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
	});

	it("keeps a rolled-back version skipped after a restart: a new service over the same database starts nothing", async () => {
		await opencode("1.0.0", "1.2.0");
		const first = withDb().service;
		const outcome = firstValueFrom(first.outcomes);
		expect(await first.applyWhenIdle()).toEqual([KEY]);
		await outcome;
		await first.maintain("opencode", "rollback");
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
		expect(JSON.parse((await db.setting.findUnique({ where: { key: TRIED } }))?.value ?? "null")).toEqual([KEY]);

		const restarted = withDb().service;

		expect((await restarted.updates()).rows).toEqual([
			row("opencode", "1.0.0", to("1.2.0")),
		]);
		expect(await restarted.applyWhenIdle()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
	});

	it("records a version only after its update starts: a refused start leaves nothing stored", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		const release = hold("opencode");
		const { operation, outcome } = await start(service, {
			agent: "opencode",
			version: "1.2.0",
		});
		await reaches(service, [{ ...operation, phase: "waiting" }]);

		expect(await service.applyWhenIdle()).toEqual([]);

		expect(await db.setting.findUnique({ where: { key: TRIED } })).toBeNull();
		service.cancel("opencode", operation.id);
		await outcome;
		release();
	});

	it.each([
		["not JSON", "{oops"],
		["not an array", '{"a":1}'],
	])("treats a stored value that is %s as empty and rewrites it", async (_, value) => {
		await opencode("1.0.0", "1.2.0");
		await db.setting.create({
			data: { key: TRIED, value, type: "json", category: "general" },
		});
		const { service } = withDb();
		const outcome = firstValueFrom(service.outcomes);

		expect(await service.applyWhenIdle()).toEqual([KEY]);

		await outcome;
		await service.maintain("opencode", "rollback");
		expect(
			JSON.parse((await db.setting.findUnique({ where: { key: TRIED } }))?.value ?? "null"),
		).toEqual([KEY]);
	});

	it("returns nothing and starts nothing when no update is offered", async () => {
		await opencode("1.0.0");
		const { service } = withDb();

		expect(await service.applyWhenIdle()).toEqual([]);

		expect(service.status()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("skips a version for good once the person cancels an update they started themselves, also after a restart", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		const release = hold("opencode");
		const { operation, outcome } = await start(service, {
			agent: "opencode",
			version: "1.2.0",
		});
		await reaches(service, [{ ...operation, phase: "waiting" }]);

		service.cancel("opencode", operation.id);
		expect(await outcome).toMatchObject({ result: "cancelled" });
		release();

		expect(await stored()).toEqual([KEY]);
		expect(await service.applyWhenIdle()).toEqual([]);
		expect(await withDb().service.applyWhenIdle()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("skips a version for good once a copy the person updated to themselves is refused, also after a restart", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = setup(async () => {
			throw new AgentInstallError("integrity", "bad bytes");
		}, undefined, db);

		expect(await apply(service, { agent: "opencode", version: "1.2.0" })).toMatchObject({
			result: "failed",
			reason: "This copy didn't pass verification.",
		});

		expect(await stored()).toEqual([KEY]);
		expect(await withDb().service.applyWhenIdle()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("starts nothing when the person no longer wants agent updates installed", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		const asked = vi.fn(async () => false);

		expect(await service.applyWhenIdle(asked)).toEqual([]);

		expect(asked.mock.calls).toEqual([[]]);
		expect(service.status()).toEqual([]);
		expect(await stored()).toEqual([]);
	});

	/** The test database with some of its `setting` calls replaced. */
	type SettingCalls = InstanceType<typeof PrismaService>["setting"];
	const dbWith = (calls: (real: SettingCalls) => Partial<Record<keyof SettingCalls, unknown>>) =>
		new Proxy(db, {
			get: (target, prop) => {
				if (prop !== "setting") return Reflect.get(target, prop);
				const swapped = calls(target.setting);
				return new Proxy(target.setting, {
					get: (setting, name) =>
						name in swapped ? swapped[name as keyof SettingCalls] : Reflect.get(setting, name),
				});
			},
		});
	/** A promise the test resolves itself. */
	const gate = () => {
		let open = () => {};
		const opened = new Promise<void>((resolve) => {
			open = resolve;
		});
		return { opened, open };
	};
	/** Holds the read of offers inside update(), after applyWhenIdle's own read. */
	function holdSecondOffersRead(service: ManagedAgentsService) {
		const read = gate();
		const reached = gate();
		const real = service.updates.bind(service);
		let calls = 0;
		vi.spyOn(service, "updates").mockImplementation(async () => {
			calls += 1;
			if (calls === 2) {
				reached.open();
				await read.opened;
			}
			return real();
		});
		return { reached: reached.opened, release: read.open };
	}

	it("keeps both records when two agents' outcomes are saved at the same time", async () => {
		await opencode("1.0.0", "1.2.0");
		await copilot();
		// After the first refusal, its read of the records waits until the second one reads too.
		let armed = false;
		let first: ReturnType<typeof gate> | null = null;
		const racing = dbWith((real) => ({
			findUnique: async (args: { where: { key: string } }) => {
				if (armed && args.where.key === TRIED) {
					if (!first) {
						first = gate();
						await Promise.race([first.opened, new Promise((r) => setTimeout(r, 1_000))]);
					} else first.open();
				}
				return real.findUnique(args);
			},
		}));
		const { service } = setup(async () => {
			armed = true;
			throw new AgentInstallError("qualification", "no answer");
		}, undefined, racing);
		const outcomes = settled(service, 2);

		expect((await service.applyWhenIdle()).sort()).toEqual([COPILOT, KEY]);

		expect((await outcomes).map((o) => o.result)).toEqual(["failed", "failed"]);
		expect((await stored()).sort()).toEqual([COPILOT, KEY]);
	});

	it("does not start a version again when the person cancels it while the offers are read", async () => {
		await opencode("1.0.0", "1.2.0");
		const write = gate();
		const writing = gate();
		const slow = dbWith((real) => ({
			upsert: async (args: Parameters<SettingCalls["upsert"]>[0]) => {
				if (args.where.key === TRIED) {
					writing.open();
					await write.opened;
				}
				return real.upsert(args);
			},
		}));
		const { service } = setup(undefined, undefined, slow);
		const release = hold("opencode");
		expect(await service.applyWhenIdle()).toEqual([KEY]);
		await vi.waitFor(() => expect(service.status().map((job) => job.phase)).toEqual(["waiting"]), { timeout: 10_000 });
		const [job] = service.status();
		const offers = holdSecondOffersRead(service);
		const second = service.applyWhenIdle();
		await offers.reached;

		service.cancel("opencode", job?.id ?? "");
		await writing.opened;
		offers.release();
		write.open();

		expect(await second).toEqual([]);
		release();
		expect(await stored()).toEqual([KEY]);
		expect(service.status().map((item) => [item.id, item.phase])).toEqual([[job?.id, "finished"]]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("starts nothing when the person turns Install when idle off while the records are read before the start", async () => {
		await opencode("1.0.0", "1.2.0");
		const read = gate();
		const reached = gate();
		let reads = 0;
		const slow = dbWith((real) => ({
			findUnique: async (args: { where: { key: string } }) => {
				// The first read of the retry times is the early filter; the second is the final check.
				if (args.where.key === RETRY && ++reads === 2) {
					reached.open();
					await read.opened;
				}
				return real.findUnique(args);
			},
		}));
		const { service } = setup(undefined, undefined, slow);
		let wanted = true;
		const run = service.applyWhenIdle(async () => wanted);
		await reached.opened;

		wanted = false;
		read.open();

		expect(await run).toEqual([]);
		expect(service.status()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("starts nothing when the person turns Install when idle off while the offers are read", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		let wanted = true;
		const offers = holdSecondOffersRead(service);
		const run = service.applyWhenIdle(async () => wanted);
		await offers.reached;

		wanted = false;
		offers.release();

		expect(await run).toEqual([]);
		expect(service.status()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("keeps a rollback's record when saving it fails, and saves it with the next write", async () => {
		await opencode("1.0.0", "1.2.0");
		let failing = true;
		const flaky = new Proxy(db, {
			get: (target, prop) =>
				prop === "setting"
					? new Proxy(target.setting, {
							get: (setting, name) =>
								name === "upsert" && failing
									? async () => {
											throw new Error("database is locked");
										}
									: Reflect.get(setting, name),
						})
					: Reflect.get(target, prop),
		});
		const { service } = setup(undefined, undefined, flaky);
		expect(await apply(service, { agent: "opencode", version: "1.2.0" })).toMatchObject({ result: "installed" });

		await service.maintain("opencode", "rollback");

		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
		expect(await stored()).toEqual([]);
		expect(await service.applyWhenIdle()).toEqual([]);
		failing = false;
		expect(await service.applyWhenIdle()).toEqual([]);
		expect(await stored()).toEqual([KEY]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
	});

	const HOUR = 3_600_000;
	const stored = async () =>
		JSON.parse((await db.setting.findUnique({ where: { key: TRIED } }))?.value ?? "[]");

	it("tries a failed download again after an hour and not before, and stores nothing for it", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00:00Z") });
		try {
			await opencode("1.0.0", "1.2.0");
			const tarball = "/-/opencode-host-1.2.0.tgz";
			const bytes = routes.get(tarball);
			routes.delete(tarball);
			const { service } = withDb();
			const failed = firstValueFrom(service.outcomes);
			expect(await service.applyWhenIdle()).toEqual([KEY]);
			expect(await failed).toMatchObject({ result: "failed", reason: "Couldn't download this copy." });
			expect(await stored()).toEqual([]);

			vi.setSystemTime(new Date("2026-12-01T10:59:00Z"));
			expect(await service.applyWhenIdle()).toEqual([]);

			routes.set(tarball, bytes as Buffer);
			vi.setSystemTime(new Date(Date.parse("2026-12-01T10:00:00Z") + HOUR));
			const next = firstValueFrom(service.outcomes);
			expect(await service.applyWhenIdle()).toEqual([KEY]);
			expect(await next).toMatchObject({ version: "1.2.0", result: "installed" });
			expect(state("opencode")).toEqual({ active: "1.2.0", previous: "1.0.0" });
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps a failed download's hour after a restart: a new service at 10:05 starts nothing, at 11:00 it tries", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00:00Z") });
		try {
			await opencode("1.0.0", "1.2.0");
			const tarball = "/-/opencode-host-1.2.0.tgz";
			const bytes = routes.get(tarball);
			routes.delete(tarball);
			const first = withDb().service;
			const failed = firstValueFrom(first.outcomes);
			expect(await first.applyWhenIdle()).toEqual([KEY]);
			expect(await failed).toMatchObject({ result: "failed", reason: "Couldn't download this copy." });
			routes.set(tarball, bytes as Buffer);

			vi.setSystemTime(new Date("2026-12-01T10:05:00Z"));
			expect(await withDb().service.applyWhenIdle()).toEqual([]);

			vi.setSystemTime(new Date("2026-12-01T11:00:00Z"));
			const restarted = withDb().service;
			const next = firstValueFrom(restarted.outcomes);
			expect(await restarted.applyWhenIdle()).toEqual([KEY]);
			expect(await next).toMatchObject({ version: "1.2.0", result: "installed" });
			expect(state("opencode")).toEqual({ active: "1.2.0", previous: "1.0.0" });
		} finally {
			vi.useRealTimers();
		}
	});

	it("tries again after a restart in the middle of an update", async () => {
		await opencode("1.0.0", "1.2.0");
		const never = new Promise<void>(() => {});
		const first = setup(() => never, undefined, db).service;
		expect(await first.applyWhenIdle()).toEqual([KEY]);
		await vi.waitFor(() => expect(first.status().map((job) => job.phase)).toEqual(["checking"]), { timeout: 10_000 });
		expect(await stored()).toEqual([]);

		const restarted = withDb().service;
		const outcome = firstValueFrom(restarted.outcomes);
		expect(await restarted.applyWhenIdle()).toEqual([KEY]);
		expect(await outcome).toMatchObject({ version: "1.2.0", result: "installed" });
		expect(state("opencode")).toEqual({ active: "1.2.0", previous: "1.0.0" });
	});

	it("skips a refused copy for good, also after a restart", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = setup(async () => {
			throw new AgentInstallError("qualification", "no answer");
		}, undefined, db);
		const refused = firstValueFrom(service.outcomes);
		expect(await service.applyWhenIdle()).toEqual([KEY]);
		expect(await refused).toMatchObject({ result: "failed", reason: "This copy didn't pass verification." });
		expect(await stored()).toEqual([KEY]);
		expect(await service.applyWhenIdle()).toEqual([]);
		expect(await withDb().service.applyWhenIdle()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("skips a version for good once the person cancels the update it started", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		const release = hold("opencode");
		const cancelled = firstValueFrom(service.outcomes);
		expect(await service.applyWhenIdle()).toEqual([KEY]);
		await vi.waitFor(() => expect(service.status().map((job) => job.phase)).toEqual(["waiting"]), { timeout: 10_000 });
		const [job] = service.status();
		service.cancel("opencode", job?.id ?? "");
		expect(await cancelled).toMatchObject({ result: "cancelled" });
		release();
		expect(await stored()).toEqual([KEY]);
		expect(await service.applyWhenIdle()).toEqual([]);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
	});

	it("does not install again a version the person updated to themselves and then rolled back", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		expect(await apply(service, { agent: "opencode", version: "1.2.0" })).toMatchObject({ result: "installed" });
		expect(await stored()).toEqual([]);
		await service.maintain("opencode", "rollback");
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
		expect(await stored()).toEqual([KEY]);

		expect(await service.applyWhenIdle()).toEqual([]);
		expect(await withDb().service.applyWhenIdle()).toEqual([]);

		expect(state("opencode")).toEqual({ active: "1.0.0", previous: "1.2.0" });
	});

	it("leaves the active copy alone while a run uses the agent and activates once it is released", async () => {
		await opencode("1.0.0", "1.2.0");
		const { service } = withDb();
		const before = bytes("opencode", "1.0.0");
		const release = hold("opencode");
		const outcome = firstValueFrom(service.outcomes);

		expect(await service.applyWhenIdle()).toEqual([KEY]);

		await vi.waitFor(
			() => expect(service.status().map((job) => job.phase)).toEqual(["waiting"]),
			{ timeout: 10_000 },
		);
		expect(bytes("opencode", "1.0.0")).toEqual(before);
		expect(state("opencode")).toEqual({ active: "1.0.0", previous: null });
		release();
		expect(await outcome).toMatchObject({ version: "1.2.0", result: "installed" });
		expect(state("opencode")).toEqual({ active: "1.2.0", previous: "1.0.0" });
	});

	describe("an agent and its adapter", () => {
		async function paired(adapters: string[]) {
			installed("codex", "1.0.0");
			installed("codex-acp", "2.0.0");
			await publishCli("codex", "1.2.0", { "1.0.0": {}, "1.2.0": {} });
			await publishAdapters(adapters);
			const needs = (range: string, adapter: string) => ({
				range,
				rating: "supported",
				note: "",
				by: "nightly",
				requires: { "codex-acp": adapter },
			});
			manifest({ codex: rules([needs("<1.2.0", "<2.1.0"), needs(">=1.2.0", ">=2.1.0")]) });
		}

		it("skips a pair whose adapter version is skipped, though its CLI version is not", async () => {
			await paired(["2.0.0", "2.1.0"]);
			await db.setting.create({
				data: { key: TRIED, value: JSON.stringify(["codex:adapter@2.1.0"]), type: "json", category: "general" },
			});
			const { service } = withDb();
			expect((await service.updates()).rows).toEqual([
				row("codex", "1.0.0", { update: { version: "1.2.0", pair: "2.1.0" } }),
			]);

			expect(await service.applyWhenIdle()).toEqual([]);

			expect(service.status()).toEqual([]);
			expect([state("codex"), state("codex-acp")]).toEqual([
				{ active: "1.0.0", previous: null },
				{ active: "2.0.0", previous: null },
			]);
		});

		it("skips the refused adapter and starts the CLI with the older adapter that works", async () => {
			await paired(["2.0.0", "2.1.0", "2.2.0"]);
			const { service } = setup(async ({ component, version }) => {
				if (component === "codex-acp" && version === "2.2.0")
					throw new AgentInstallError("qualification", PROTOCOL);
			}, undefined, db);
			const refused = firstValueFrom(service.outcomes);
			expect(await service.applyWhenIdle()).toEqual(["codex:cli@1.2.0"]);
			expect(await refused).toMatchObject({ pair: "2.2.0", result: "failed" });
			expect(await stored()).toEqual(["codex:adapter@2.2.0"]);

			const next = firstValueFrom(service.outcomes);
			expect(await service.applyWhenIdle()).toEqual(["codex:cli@1.2.0"]);

			expect(await next).toMatchObject({ version: "1.2.0", pair: "2.1.0", result: "installed" });
			expect([state("codex"), state("codex-acp")]).toEqual([
				{ active: "1.2.0", previous: "1.0.0" },
				{ active: "2.1.0", previous: "2.0.0" },
			]);
		});
	});
});
