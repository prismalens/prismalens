// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// What the vendor channels and the compatibility manifest offer, against a loopback server (#1398).
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledAgentCompat } from "@prismalens/wire/config/agent-compat";
import { create } from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentChannels } from "./agent-channels.js";
import { npmOptions } from "./agent-artifact.js";
import {
	AgentInstallError,
	AgentInstallService,
} from "./agent-install.service.js";

const libcHost = vi.hoisted(() => ({ family: null as string | null }));
/** With a family set, the host reads as Linux x64 with that libc; unset, the real host. */
vi.mock("npm-install-checks", async (importOriginal) => {
	const actual = await importOriginal<typeof import("npm-install-checks")>();
	return {
		...actual,
		checkPlatform: (...[manifest, force, env]: Parameters<typeof actual.checkPlatform>) =>
			libcHost.family
				? actual.checkPlatform(manifest, force, {
						...env,
						os: env?.os ?? "linux",
						cpu: env?.cpu ?? "x64",
						libc: env?.libc ?? libcHost.family,
					})
				: actual.checkPlatform(manifest, force, env),
	};
});

vi.setConfig({ testTimeout: 15_000 });
const OS = process.platform === "win32" ? "windows" : process.platform;
const HOST = `${OS}-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
const here = { os: [process.platform], cpu: [process.arch] };
const elsewhere = { ...here, os: [`!${process.platform}`] };
let [home, origin, checks]: [string, string, boolean] = ["", "", true];
let server: Server;
/** The stubbed user's home, outside `home` so the install folder never overlaps it. */
let user = "";
/** Path to body; a number answers with that status. */
const routes = new Map<string, unknown>();
const requests: string[] = [];
/** Each request's path and Authorization header, over every loopback server. */
const auths: [string, string | undefined][] = [];
/** Drops `libc` from answers to an abbreviated-metadata request, as npm's registry does. */
let abbreviate = false;
const handle: RequestListener = (req, res) => {
	const path = decodeURIComponent((req.url ?? "").split("?")[0] ?? "");
	requests.push(path);
	auths.push([path, req.headers.authorization]);
	let body = routes.get(path) ?? 404;
	if (abbreviate && typeof body === "object" && !Buffer.isBuffer(body) && String(req.headers.accept).includes("install-v1")) {
		body = JSON.parse(JSON.stringify(body, (key, value) => (key === "libc" ? undefined : value)));
	}
	res.statusCode = typeof body === "number" ? body : 200;
	const raw = typeof body === "string" || Buffer.isBuffer(body);
	res.end(raw ? body : JSON.stringify(body));
};
const listen = async (target: Server) => {
	await new Promise<void>((done) => target.listen(0, "127.0.0.1", done));
	return `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
};
beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "agent-channels-"));
	checks = true;
	routes.clear();
	requests.length = 0;
	auths.length = 0;
	server = createServer(handle);
	origin = await listen(server);
});

afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	libcHost.family = null;
	abbreviate = false;
	if (user) await rm(user, { recursive: true, force: true });
	user = "";
	server.closeAllConnections();
	await new Promise((done) => server.close(done));
	await rm(home, { recursive: true, force: true });
});

const channels = (registry = `${origin}/`, documents = origin) =>
	new AgentChannels({
		home,
		registry,
		acpUrl: `${documents}/acp.json`,
		compatUrl: `${documents}/compat.json`,
		checksOn: () => checks,
	});

/** Makes `lines` the only npm user config, with fake tokens to expand. */
async function userConfig(lines: string[]) {
	user = await mkdtemp(join(tmpdir(), "agent-channels-user-"));
	const file = join(user, ".npmrc");
	await writeFile(file, `${lines.join("\n")}\n`);
	vi.stubEnv("HOME", user);
	vi.stubEnv("USERPROFILE", user);
	vi.stubEnv("npm_config_userconfig", file);
	vi.stubEnv("npm_config_globalconfig", join(user, "globalrc"));
	vi.stubEnv("PL_FAKE_TOKEN", "fake-token");
	vi.stubEnv("PL_FAKE_OTHER", "fake-other");
}

describe("npm user config", () => {
	it("returns noProxy beside https-proxy and noproxy", async () => {
		for (const key of ["NO_PROXY", "no_proxy", "npm_config_noproxy", "NPM_CONFIG_NOPROXY"]) vi.stubEnv(key, undefined);
		await userConfig([
			"https-proxy=http://127.0.0.1:9/",
			"noproxy=registry.invalid,127.0.0.1",
		]);
		expect(await npmOptions()).toMatchObject({
			noProxy: "registry.invalid,127.0.0.1",
		});
	});
});

const sri = (label: string) =>
	`sha512-${Buffer.from(label.padEnd(64, ".").slice(0, 64)).toString("base64")}`;

const dist = (label: string) => ({ tarball: `${origin}/t`, integrity: sri(label) });
const npmOffer = (name: string, version: string) =>
	({ kind: "npm", spec: `${name}@${version}`, integrity: sri(`${name}@${version}`) });

/** A packument; each version's integrity names its package and version. */
function publish(name: string, latest: string, versions: Record<string, object>) {
	const entries = Object.entries(versions).map(([version, extra]) => {
		const body = { name, version, dist: dist(`${name}@${version}`), ...extra };
		return [version, body];
	});
	const body = { name, "dist-tags": { latest } };
	routes.set(`/${name}`, { ...body, versions: Object.fromEntries(entries) });
}

/** A wrapper whose latest tag trails its highest version. */
function copilot() {
	const names = ["cp-host-baseline", "cp-other", "cp-host", "cp-host-2"];
	for (const name of names) {
		const platform = name === "cp-other" ? elsewhere : here;
		publish(name, "2.0.0", { "1.0.0": platform, "2.0.0": platform });
	}
	const wrapper = (v: string) => ({
		optionalDependencies: Object.fromEntries(names.map((name) => [name, v])),
	});
	publish("@github/copilot", "2.0.0", {
		"1.0.0": wrapper("1.0.0"),
		"2.0.0": wrapper("2.0.0"),
		"3.0.0": wrapper("2.0.0"),
	});
}

describe("npm channel", () => {
	it("offers latest's first declared host package, skipping -baseline", async () => {
		copilot();
		expect(await channels().newest("copilot")).toMatchObject({
			version: "2.0.0",
			artifact: npmOffer("cp-host", "2.0.0"),
		});
	});

	it("resolves an npm alias to the aliased package and version", async () => {
		const alias = { "@openai/codex-host": "npm:@openai/codex@1.0.0-host" };
		const versions = { "1.0.0": { optionalDependencies: alias }, "1.0.0-host": here };
		publish("@openai/codex", "1.0.0", versions);
		const artifact = npmOffer("@openai/codex", "1.0.0-host");
		expect(await channels().newest("codex")).toMatchObject({ version: "1.0.0", artifact });
	});

	it("resolves a pinned version behind latest and refuses a missing one", async () => {
		copilot();
		expect(await channels().resolve("copilot", "1.0.0")).toMatchObject(
			npmOffer("cp-host", "1.0.0"),
		);
		await expect(
			channels().resolve("copilot", "9.9.9"),
		).rejects.toMatchObject({ code: "unavailable" });
	});
});

describe("an optional dependency of another platform", () => {
	const wrapperOf = (names: string[]) =>
		publish("@github/copilot", "2.0.0", {
			"2.0.0": {
				optionalDependencies: Object.fromEntries(names.map((n) => [n, "2.0.0"])),
			},
		});

	it("is skipped when its package is not published, and the host's package is offered", async () => {
		publish("cp-host", "2.0.0", { "2.0.0": here });
		wrapperOf(["cp-missing", "cp-host"]);

		expect(await channels().newest("copilot")).toMatchObject({
			version: "2.0.0",
			artifact: npmOffer("cp-host", "2.0.0"),
		});
		expect(requests).toContain("/cp-missing");
		expect(await channels().resolve("copilot", "2.0.0")).toMatchObject(
			npmOffer("cp-host", "2.0.0"),
		);
	});

	it("still fails on a registry fault other than not found, before trying the host's package", async () => {
		publish("cp-host", "2.0.0", { "2.0.0": here });
		wrapperOf(["cp-faulty", "cp-host"]);
		routes.set("/cp-faulty", 403);

		await expect(channels().newest("copilot")).rejects.toMatchObject({
			code: "E403",
		});
		expect(requests).toContain("/cp-faulty");
		expect(requests).not.toContain("/cp-host");
	});
});

describe("adapters channel", () => {
	const vendor = "@agentclientprotocol/claude-agent-acp";
	const ours = "@prismalens/agent-adapters";
	const carries = (v: string) => ({ prismalens: { adapters: { [vendor]: v } } });

	it("offers a newer vendor version and resolves a pinned one, by our package", async () => {
		publish(ours, "0.0.3", {
			"0.0.2": carries("0.110.0"),
			"0.0.3": carries("0.117.1"),
		});
		const subject = channels();
		expect(
			await subject.newest("claude-agent-acp", "0.110.0"),
		).toMatchObject({ version: "0.117.1", artifact: npmOffer(ours, "0.0.3") });
		expect(await subject.newest("claude-agent-acp", "0.117.1")).toBeNull();
		expect(
			await subject.resolve("claude-agent-acp", "0.110.0"),
		).toMatchObject(npmOffer(ours, "0.0.2"));
	});

	it("reads the package once for two adapters asked for at the same time", async () => {
		const adapters = { [vendor]: "9.9.9", "@agentclientprotocol/codex-acp": "8.8.8" };
		publish(ours, "0.0.1", { "0.0.1": { prismalens: { adapters } } });
		const channel = channels();

		const found = await Promise.all([channel.newest("claude-agent-acp"), channel.newest("codex-acp")]);

		expect(found.map((offer) => offer?.version)).toEqual(["9.9.9", "8.8.8"]);
		expect(requests.filter((path) => path === `/${ours}`)).toEqual([`/${ours}`]);
	});
});
const binary = (version: string, key: string) => ({
	archive: `${origin}/${key}-${version}.zip`,
	cmd: `./agent-${key}`,
	args: ["acp", key],
	sha256: "a".repeat(64),
});
function acp(version: string, keys = ["windows", "darwin", "linux"]) {
	const hosts = keys.flatMap((os) => [`${os}-aarch64`, `${os}-x86_64`]);
	routes.set("/acp.json", {
		version: "1.0.0",
		agents: ["other", "cursor"].map((id) => ({
			id,
			version: id === "cursor" ? version : "0.0.1",
			distribution: {
				binary: Object.fromEntries(
					hosts.map((key) => [key, binary(version, key)]),
				),
			},
		})),
	});
}
const acpOffer = (version: string) => {
	const { archive, ...rest } = binary(version, HOST);
	return { version, artifact: { kind: "archive", url: archive, ...rest } };
};
const acpReads = () => requests.filter((path) => path === "/acp.json").length;

describe("ACP registry channel", () => {
	it("resolves a pinned version for repair after the registry advances", async () => {
		const original = { ...acpOffer("1.2.0").artifact, format: "zip" };
		acp("1.2.0");
		expect(await channels().resolve("cursor", "1.2.0")).toEqual(original);
		acp("1.3.0");
		expect(await channels().resolve("cursor", "1.2.0")).toEqual(original);
	});

	it("offers the entry's binary for this host, and nothing without one", async () => {
		acp("1.2.0");
		expect(await channels().newest("cursor")).toMatchObject(acpOffer("1.2.0"));
		acp("1.2.0", ["plan9"]);
		expect(await channels().newest("cursor")).toBeNull();
	});

	it("reads the registry once an hour and keeps it when a read fails", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = Date.now();
		const subject = channels();
		acp("1.2.0");
		await subject.newest("cursor");
		acp("1.3.0");
		vi.setSystemTime(start + 59 * 60_000);
		expect(await subject.newest("cursor")).toMatchObject(acpOffer("1.2.0"));
		expect(acpReads()).toBe(1);
		vi.setSystemTime(start + 61 * 60_000);
		expect(await subject.newest("cursor")).toMatchObject(acpOffer("1.3.0"));
		expect(acpReads()).toBe(2);
		routes.set("/acp.json", 500);
		vi.setSystemTime(start + 122 * 60_000);
		expect(await subject.newest("cursor")).toMatchObject(acpOffer("1.3.0"));
		expect(acpReads()).toBe(3);
	});
});

const manifest = (note: string) => ({
	schema: 1,
	components: {
		codex: {
			ranges: [{ range: ">=1.0.0", rating: "broken", note, by: "nightly" }],
			withdrawn: [],
		},
	},
});

describe("compatibility manifest", () => {
	it("makes no request with update checks off and reads the bundled copy", async () => {
		checks = false;
		routes.set("/compat.json", manifest("remote"));
		const subject = channels();
		await subject.refresh();
		expect(await subject.compatibility()).toEqual(bundledAgentCompat);
		expect(requests).toEqual([]);
	});

	it("keeps the fetched copy through failed, invalid and disabled refreshes and a restart", async () => {
		const subject = channels();
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = Date.now();
		routes.set("/compat.json", manifest("first"));
		await subject.refresh();
		expect(await subject.compatibility()).toEqual(manifest("first"));
		const failed: unknown[] = [];
		const bads = [500, "{not json", { schema: 2, components: {} }];
		for (const [index, bad] of bads.entries()) {
			vi.setSystemTime(start + (index + 1) * 61 * 60_000);
			routes.set("/compat.json", bad);
			requests.length = 0;
			await subject.refresh();
			const reads = requests.filter((path) => path === "/compat.json");
			failed.push([reads, await subject.compatibility()]);
		}
		const kept = [["/compat.json"], manifest("first")];
		expect(failed).toEqual([kept, kept, kept]);
		vi.setSystemTime(start + 4 * 61 * 60_000);
		checks = false;
		routes.set("/compat.json", manifest("second"));
		requests.length = 0;
		await subject.refresh();
		expect(await subject.compatibility()).toEqual(manifest("first"));
		expect(await channels().compatibility()).toEqual(manifest("first"));
		expect(requests).toEqual([]);
	});
});

describe("install from the npm channel", () => {
	const exe = process.platform === "win32" ? "opencode.exe" : "opencode";
	const primary = `opencode-${OS}-${process.arch}`;

	/** An npm tarball, as `npm pack` lays it out. */
	async function packed(name: string, body: string, at = origin) {
		const json = JSON.stringify({ name, version: "1.0.0", ...here });
		const cwd = join(home, "packs", name);
		await mkdir(join(cwd, "package", "bin"), { recursive: true });
		await writeFile(join(cwd, "package", "package.json"), json);
		await writeFile(join(cwd, "package", "bin", exe), body, { mode: 0o755 });
		const file = join(cwd, "package.tgz");
		await create({ cwd, file, gzip: true }, ["package"]);
		const bytes = await readFile(file);
		const digest = createHash("sha512").update(bytes).digest("base64");
		const dist = {
			tarball: `${at}/-/${name}.tgz`,
			integrity: `sha512-${digest}`,
		};
		routes.set(`${new URL(at).pathname.replace(/\/$/, "")}/-/${name}.tgz`, bytes);
		publish(name, "1.0.0", { "1.0.0": { ...here, dist } });
	}

	it.each([
		["inside the registry path", true],
		["on another host", false],
	])("authenticates registry reads with a tarball %s", async (_, inside) => {
		const other = createServer(handle);
		const foreign = await listen(other);
		try {
			const registry = `${origin}/mirror/npm/`;
			const at = inside ? `${origin}/mirror/npm` : foreign;
			await userConfig([
				`//${new URL(origin).host}/mirror/npm/:_authToken=\${PL_FAKE_TOKEN}`,
				`//${new URL(origin).host}/other/:_authToken=\${PL_FAKE_OTHER}`,
				"//unrelated.invalid/:_authToken=${PL_FAKE_OTHER}",
			]);
			await packed(primary, "build", at);
			const optionalDependencies = { [primary]: "1.0.0" };
			publish("opencode-ai", "1.0.0", { "1.0.0": { optionalDependencies } });
			for (const name of ["opencode-ai", primary]) {
				routes.set(`/mirror/npm/${name}`, routes.get(`/${name}`));
				routes.delete(`/${name}`);
			}
			const subject = channels(registry, foreign);
			const service = new AgentInstallService({
				home,
				channels: subject,
				qualify: async () => {},
			});
			await subject.refresh();
			await subject.newest("cursor");
			await service.refresh();
			await service.install("opencode", "1.0.0");

			const sent = (path: string) => [
				...new Set(auths.filter(([p]) => p === path).map(([, a]) => a)),
			];
			const tarball = `${inside ? "/mirror/npm" : ""}/-/${primary}.tgz`;
			const bearer = "Bearer fake-token";
			expect({
				wrapper: sent("/mirror/npm/opencode-ai"),
				platform: sent(`/mirror/npm/${primary}`),
				tarball: sent(tarball),
				acp: sent("/acp.json"),
				compat: sent("/compat.json"),
				unrelated: auths.filter(([, a]) => a && a !== bearer),
			}).toEqual({
				wrapper: [bearer],
				platform: [bearer],
				tarball: [inside ? bearer : undefined],
				acp: [undefined],
				compat: [undefined],
				unrelated: [],
			});
		} finally {
			other.closeAllConnections();
			await new Promise((done) => other.close(done));
		}
	});

	it("activates the -baseline package when the primary fails qualification", async () => {
		const baseline = `${primary}-baseline`;
		await packed(primary, "primary build");
		await packed(baseline, "baseline build");
		const optionalDependencies = { [primary]: "1.0.0", [baseline]: "1.0.0" };
		publish("opencode-ai", "1.0.0", { "1.0.0": { optionalDependencies } });
		const tried: string[] = [];
		const service = new AgentInstallService({
			home,
			channels: channels(),
			qualify: async ({ entry }: { entry: string }) => {
				const body = await readFile(entry, "utf8");
				tried.push(body);
				if (body === "primary build") {
					throw new AgentInstallError("qualification");
				}
			},
		});
		await service.refresh();
		expect((await service.status()).opencode.newest).toBe("1.0.0");

		await service.install("opencode", "1.0.0");

		expect(tried).toEqual(["primary build", "baseline build"]);
		const installed = join(home, "agents", "bin", "opencode", "1.0.0");
		expect(await readFile(join(installed, "bin", exe), "utf8")).toBe(
			"baseline build",
		);
		expect((await service.status()).opencode).toMatchObject({
			active: "1.0.0",
			previous: null,
			phase: "idle",
		});
	});
});

describe("musl hosts", () => {
	const linux = { os: ["linux"], cpu: ["x64"] };
	/** A wrapper whose optional dependencies are `entries`, in declared order. */
	function wrapped(name: string, entries: [string, object][]) {
		for (const [dependency, extra] of entries)
			publish(dependency, "1.0.0", { "1.0.0": { ...linux, ...extra } });
		const optionalDependencies = Object.fromEntries(entries.map(([key]) => [key, "1.0.0"]));
		publish(name, "1.0.0", { "1.0.0": { optionalDependencies } });
	}
	const declared = (...libc: string[]) => ({ libc });

	it("offers the package that declares musl although abbreviated metadata omits libc", async () => {
		abbreviate = true;
		libcHost.family = "musl";
		wrapped("@github/copilot", [
			["cp-gnu", declared("glibc")],
			["cp-alpine", declared("musl")],
		]);
		expect(await channels().newest("copilot")).toMatchObject({
			version: "1.0.0",
			artifact: npmOffer("cp-alpine", "1.0.0"),
		});
	});

	it("offers nothing on a musl host when only a glibc package is declared", async () => {
		abbreviate = true;
		libcHost.family = "musl";
		wrapped("@github/copilot", [["cp-gnu", declared("glibc")]]);
		expect(await channels().newest("copilot")).toBeNull();
	});

	it("offers the glibc package on a glibc host from the same metadata", async () => {
		abbreviate = true;
		libcHost.family = "glibc";
		wrapped("@github/copilot", [
			["cp-gnu", declared("glibc")],
			["cp-alpine", declared("musl")],
		]);
		expect(await channels().newest("copilot")).toMatchObject({
			artifact: npmOffer("cp-gnu", "1.0.0"),
		});
	});

	const unmarked: [string, object][] = [
		["oc-linux-x64", {}],
		["oc-linux-x64-musl", {}],
		["oc-linux-x64-baseline", {}],
		["oc-linux-x64-baseline-musl", {}],
	];

	it("prefers the -musl package, primary and baseline, when none declares libc", async () => {
		libcHost.family = "musl";
		wrapped("opencode-ai", unmarked);
		const subject = channels();
		expect(await subject.newest("opencode")).toMatchObject({
			artifact: npmOffer("oc-linux-x64-musl", "1.0.0"),
		});
		expect(await subject.resolve("opencode", "1.0.0", true)).toMatchObject(
			npmOffer("oc-linux-x64-baseline-musl", "1.0.0"),
		);
	});

	it("keeps the unmarked glibc packages on a glibc host", async () => {
		libcHost.family = "glibc";
		wrapped("opencode-ai", unmarked);
		const subject = channels();
		expect(await subject.newest("opencode")).toMatchObject({
			artifact: npmOffer("oc-linux-x64", "1.0.0"),
		});
		expect(await subject.resolve("opencode", "1.0.0", true)).toMatchObject(
			npmOffer("oc-linux-x64-baseline", "1.0.0"),
		);
	});
});

describe("through the npm proxy", () => {
	let proxy: Server;
	const proxied: [string, string | undefined][] = [];
	beforeEach(async () => {
		proxied.length = 0;
		proxy = createServer((req, res) => {
			proxied.push([req.url ?? "", req.headers.authorization]);
			req.url = new URL(req.url ?? "", origin).pathname;
			handle(req, res);
		});
		const at = await listen(proxy);
		for (const key of ["NO_PROXY", "no_proxy", "npm_config_noproxy", "NPM_CONFIG_NOPROXY"])
			vi.stubEnv(key, undefined);
		await userConfig([
			`proxy=${at}/`,
			`https-proxy=${at}/`,
			`//${new URL(origin).host}/:_authToken=\${PL_FAKE_TOKEN}`,
		]);
	});
	afterEach(async () => {
		proxy.closeAllConnections();
		await new Promise((done) => proxy.close(done));
	});

	it("reads the compatibility manifest through it, without registry credentials", async () => {
		routes.set("/compat.json", manifest("remote"));
		const subject = channels();
		await subject.refresh();
		expect(proxied).toEqual([[`${origin}/compat.json`, undefined]]);
		expect(await subject.compatibility()).toEqual(manifest("remote"));
	});

	it("reads the ACP registry through it, without registry credentials", async () => {
		acp("1.2.0");
		expect(await channels().newest("cursor")).toMatchObject(acpOffer("1.2.0"));
		expect(proxied).toEqual([[`${origin}/acp.json`, undefined]]);
	});

	it("downloads an archive through it, without registry credentials", async () => {
		const entry = `agent-cursor${process.platform === "win32" ? ".exe" : ""}`;
		const cwd = join(home, "packs", "cursor");
		await mkdir(cwd, { recursive: true });
		await writeFile(join(cwd, entry), "cursor build", { mode: 0o755 });
		// Windows launches Cursor as node.exe plus index.js beside the entry.
		await writeFile(join(cwd, "node.exe"), "node", { mode: 0o755 });
		await writeFile(join(cwd, "index.js"), "main");
		await create({ cwd, file: join(cwd, "a.tgz"), gzip: true }, [entry, "node.exe", "index.js"]);
		const bytes = await readFile(join(cwd, "a.tgz"));
		routes.set("/cursor.tgz", bytes);
		routes.set("/acp.json", {
			version: "1.0.0",
			agents: [
				{
					id: "cursor",
					version: "1.2.0",
					distribution: {
						binary: {
							[HOST]: {
								archive: `${origin}/cursor.tgz`,
								cmd: `./${entry}`,
								args: ["acp"],
								sha256: createHash("sha256").update(bytes).digest("hex"),
							},
						},
					},
				},
			],
		});
		const service = new AgentInstallService({
			home,
			channels: channels(),
			qualify: async () => {},
		});
		await service.refresh();
		await service.install("cursor", "1.2.0");

		expect((await service.status()).cursor).toMatchObject({ active: "1.2.0" });
		const plain = [`${origin}/acp.json`, `${origin}/cursor.tgz`];
		expect(proxied.filter(([url]) => plain.includes(url))).toEqual([
			[plain[0], undefined],
			[plain[1], undefined],
		]);
	});
});

describe("a manifest from a newer app", () => {
	const rule = { range: ">=1.0.0", rating: "broken", note: "kept", by: "nightly" };
	const kept = { schema: 1, components: { codex: { ranges: [rule], withdrawn: [] } } };
	const fetched = async (body: unknown) => {
		routes.set("/compat.json", body);
		const subject = channels();
		await subject.refresh();
		return subject.compatibility();
	};

	it("keeps a known component's rule when the manifest names an unknown component", async () => {
		const body = {
			...kept,
			components: { ...kept.components, "from-the-future": { ranges: [rule], withdrawn: [] } },
		};
		expect(await fetched(body)).toEqual(kept);
	});

	it("keeps a rule that carries an unknown field, at every level", async () => {
		const body = {
			schema: 1,
			generated: "tomorrow",
			components: { codex: { ranges: [{ ...rule, confidence: 0.9 }], withdrawn: [], owner: "x" } },
		};
		expect(await fetched(body)).toEqual(kept);
	});

	it("drops a malformed sibling rule and keeps the valid ones", async () => {
		const body = {
			schema: 1,
			components: {
				codex: {
					ranges: [
						{ ...rule, range: "not a range" },
						rule,
						{ ...rule, rating: "worse" },
						{ range: ">=1.0.0" },
					],
					withdrawn: [],
				},
			},
		};
		expect(await fetched(body)).toEqual(kept);
	});

	it("replaces an earlier cached manifest with the tolerant reading", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = Date.now();
		const subject = channels();
		routes.set("/compat.json", manifest("first"));
		await subject.refresh();
		expect(await subject.compatibility()).toEqual(manifest("first"));
		vi.setSystemTime(start + 61 * 60_000);
		routes.set("/compat.json", {
			...manifest("second"),
			components: { ...manifest("second").components, "from-the-future": { ranges: [], withdrawn: [] } },
		});
		await subject.refresh();
		expect(await subject.compatibility()).toEqual(manifest("second"));
	});
});
