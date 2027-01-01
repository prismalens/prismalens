// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The installer of managed agent copies, against a loopback artifact server (#1398).
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { brotliCompressSync, crc32, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AgentInstallError,
	AgentInstallService,
} from "./agent-install.service.js";

vi.setConfig({ testTimeout: 5_000 });

const EXE = process.platform === "win32" ? ".exe" : "";

interface Entry {
	name: string;
	body?: string | Buffer;
	/** A symbolic link to this target, or a hard link with `hard`. */
	link?: string;
	hard?: boolean;
	mode?: number;
}

function tarHeader(name: string, type: string, size: number, link = "") {
	const h = Buffer.alloc(512);
	const octal = (n: number, at: number, len: number) =>
		h.write(`${n.toString(8).padStart(len - 1, "0")}\0`, at);
	h.write(name, 0, 100);
	octal(0o644, 100, 8);
	octal(0, 108, 8);
	octal(0, 116, 8);
	octal(size, 124, 12);
	octal(0, 136, 12);
	h.fill(" ", 148, 156);
	h.write(type, 156);
	h.write(link, 157, 100);
	h.write("ustar\x0000", 257);
	octal(
		h.reduce((sum, byte) => sum + byte, 0),
		148,
		7,
	);
	return h;
}

const padded = (body: Buffer) => [
	body,
	Buffer.alloc((512 - (body.length % 512)) % 512),
];

function tarball(entries: Entry[]): Buffer {
	const blocks: Buffer[] = [];
	for (const e of entries) {
		const body = Buffer.from(e.body ?? "");
		// Names past 100 bytes need the GNU long-name records, or they are cut.
		for (const [type, value] of [
			["L", e.name],
			["K", e.link ?? ""],
		] as const) {
			if (Buffer.byteLength(value) <= 100) continue;
			const long = Buffer.from(`${value}\0`);
			blocks.push(
				tarHeader("././@LongLink", type, long.length),
				...padded(long),
			);
		}
		blocks.push(
			tarHeader(
				e.name,
				e.link ? (e.hard ? "1" : "2") : "0",
				body.length,
				e.link,
			),
			...padded(body),
		);
	}
	return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

/** A stored (uncompressed) zip, so hostile names go in exactly as written. */
function zip(entries: Entry[]): Buffer {
	const locals: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const e of entries) {
		const name = Buffer.from(e.name);
		const symlink = e.link !== undefined && !e.hard;
		const body = Buffer.from((symlink ? e.link : e.body) ?? "");
		// A zip hard link is the PKWARE Unix extra field (0x000d) naming its target.
		let extra = Buffer.alloc(0);
		if (e.link && e.hard) {
			const header = Buffer.alloc(16);
			header.writeUInt16LE(0x000d, 0);
			header.writeUInt16LE(12 + Buffer.byteLength(e.link), 2);
			extra = Buffer.concat([header, Buffer.from(e.link)]);
		}
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt32LE(crc32(body), 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(body.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(extra.length, 28);
		const dir = Buffer.alloc(46);
		dir.writeUInt32LE(0x02014b50, 0);
		dir.writeUInt16LE(0x0314, 4);
		dir.writeUInt16LE(20, 6);
		dir.writeUInt32LE(crc32(body), 16);
		dir.writeUInt32LE(body.length, 20);
		dir.writeUInt32LE(body.length, 24);
		dir.writeUInt16LE(name.length, 28);
		dir.writeUInt16LE(extra.length, 30);
		const mode = symlink ? 0o120777 : 0o100000 | (e.mode ?? 0o644);
		dir.writeUInt32LE((mode << 16) >>> 0, 38);
		dir.writeUInt32LE(offset, 42);
		locals.push(local, name, extra, body);
		central.push(dir, name, extra);
		offset += 30 + name.length + extra.length + body.length;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

const PACKERS = { tar: tarball, zip };
const sha256 = (bytes: Buffer | string) =>
	createHash("sha256").update(bytes).digest("hex");
const sri = (bytes: Buffer) =>
	`sha512-${createHash("sha512").update(bytes).digest("base64")}`;

type Artifact =
	| {
			kind: "archive";
			url: string;
			sha256?: string;
			format: "tar" | "zip";
			cmd?: string;
			args?: string[];
	  }
	| { kind: "npm"; spec: string; integrity: string };

interface Staged {
	component: string;
	version: string;
	entry: string;
	companion?: string;
	args?: string[];
	tmp?: string;
	pathDirs: string[];
	env: Record<string, string | undefined>;
	signal?: AbortSignal;
}

let sandbox: string;
let home: string;
let server: Server;
let origin: string;
const files = new Map<string, Buffer>();
/** Paths the server accepts and never finishes answering. */
const stalled = new Map<string, () => void>();
const artifacts = new Map<string, Artifact>();
const resolve = vi.fn(async (component: string, version: string) => {
	const found = artifacts.get(`${component}@${version}`);
	if (!found) throw new Error(`no fixture for ${component}@${version}`);
	return found;
});
const qualify = vi.fn<(staged: Staged) => Promise<void>>();

beforeEach(async () => {
	sandbox = realpathSync(await mkdtemp(join(tmpdir(), "agent-install-")));
	// Deep enough that a `../` escape still lands inside the sandbox, where it is seen.
	home = join(sandbox, "a", "b", "home");
	await mkdir(home, { recursive: true });
	files.clear();
	stalled.clear();
	artifacts.clear();
	resolve.mockClear();
	qualify.mockReset();
	qualify.mockResolvedValue(undefined);
	server = createServer((req, res) => {
		const url = req.url ?? "";
		const stall = stalled.get(url);
		if (stall) {
			res.writeHead(200, { "content-length": "1000000" });
			res.write("partial");
			stall();
			return;
		}
		const body = files.get(url);
		res.writeHead(body ? 200 : 404, { "content-length": body?.length ?? 0 });
		res.end(body);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await releaseHolders();
	server.closeAllConnections();
	await new Promise((done) => server.close(done));
	await rm(sandbox, { recursive: true, force: true });
});

const service = () => new AgentInstallService({ home, resolve, qualify });
const bin = (component: string, ...rest: string[]) =>
	join(home, "agents", "bin", component, ...rest);

function archive(
	component: string,
	version: string,
	format: "tar" | "zip",
	entries: Entry[],
	digest?: string | null,
): void {
	const bytes = PACKERS[format](entries);
	const path = `/${component}-${version}.${format}`;
	files.set(path, bytes);
	artifacts.set(`${component}@${version}`, {
		kind: "archive",
		url: origin + path,
		format,
		...(digest === null ? {} : { sha256: digest ?? sha256(bytes) }),
	});
}

/** An npm tarball; its members sit under `package/` as npm packs them. */
function npm(
	component: string,
	version: string,
	members: Entry[],
	integrity?: string,
): string {
	const bytes = tarball(
		[
			{
				name: "package.json",
				body: JSON.stringify({ name: component, version }),
			},
			...members,
		].map((m) => ({ ...m, name: `package/${m.name}` })),
	);
	const path = `/${component}-${version}.tgz`;
	files.set(path, bytes);
	const used = integrity ?? sri(bytes);
	artifacts.set(`${component}@${version}`, {
		kind: "npm",
		spec: origin + path,
		integrity: used,
	});
	return used;
}

const claude = (version: string) => [
	{ name: `claude${EXE}`, body: `claude ${version}` },
];
const claudeArchive = (version: string) =>
	archive("claude-code", version, "tar", claude(version));

const state = async (component: string) => {
	const raw = JSON.parse(
		await readFile(bin(component, "state.json"), "utf8"),
	) as { active: string; previous?: string | null };
	return { active: raw.active, previous: raw.previous ?? null };
};
const stateBytes = (component: string) =>
	readFile(bin(component, "state.json"), "utf8");
const children = (dir: string) =>
	existsSync(dir) ? readdirSync(dir).sort() : [];
const leftovers = () =>
	children(join(home, "tmp")).filter((n) => n.startsWith("agents-"));

/** Every file under `dir` with its bytes; links are listed, never followed. */
async function snapshot(dir: string): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
		if (!e.isFile()) continue;
		const path = join(e.parentPath, e.name);
		out[relative(dir, path)] = (await readFile(path)).toString("base64");
	}
	return out;
}

const refusal = (run: Promise<unknown>): Promise<unknown> =>
	run.then(
		() => "resolved",
		(error: unknown) => error,
	);
async function refuses(run: Promise<unknown>, code: string) {
	const error = await refusal(run);
	expect(error).toBeInstanceOf(AgentInstallError);
	expect((error as AgentInstallError).code).toBe(code);
}

/** v1 installed, and what a failed v2 must leave exactly as it was. */
async function installedV1(svc: AgentInstallService) {
	claudeArchive("1.0.0");
	await svc.install("claude-code", "1.0.0");
	return snapshot(bin("claude-code"));
}
async function expectOnlyV1(before: Record<string, string>) {
	expect(await snapshot(bin("claude-code"))).toEqual(before);
	expect(children(bin("claude-code"))).toEqual(["1.0.0", "state.json"]);
	expect(leftovers()).toEqual([]);
}

async function installCodex(version: string) {
	npm("codex", version, [
		{ name: `vendor/triple/bin/codex${EXE}`, body: "codex" },
		{ name: "vendor/triple/codex-path/helper", body: "helper" },
	]);
	await service().install("codex", version);
}

describe("install", () => {
	it("closes an unfinished 503 response and removes the download", async () => {
		const closed = vi.fn();
		server.removeAllListeners("request");
		server.on("request", (_request, response) => {
			response.on("close", closed);
			response.writeHead(503);
			response.write("partial");
		});
		claudeArchive("1.0.0");
		await refuses(service().install("claude-code", "1.0.0"), "unavailable");
		await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
		expect(leftovers()).toEqual([]);
	});

	it.each(["tar", "zip"] as const)(
		"puts a %s archive's entry in <version>/, records .complete and makes it active",
		async (format) => {
			archive("claude-code", "1.0.0", format, claude("1.0.0"));
			await service().install("claude-code", "1.0.0");

			expect(resolve.mock.calls).toEqual([["claude-code", "1.0.0"]]);
			expect(
				await readFile(bin("claude-code", "1.0.0", `claude${EXE}`), "utf8"),
			).toBe("claude 1.0.0");
			const complete = JSON.parse(
				await readFile(bin("claude-code", "1.0.0", ".complete"), "utf8"),
			);
			expect(complete.entrySha256).toBe(sha256("claude 1.0.0"));
			expect(complete.integrity ?? complete.sha256).toBe(
				sha256(files.get(`/claude-code-1.0.0.${format}`) as Buffer),
			);
			expect(await state("claude-code")).toEqual({
				active: "1.0.0",
				previous: null,
			});
			expect(children(bin("claude-code"))).toEqual(["1.0.0", "state.json"]);
		},
	);

	it.skipIf(process.platform === "win32")(
		"keeps ZIP helpers executable outside pathDirs without special bits (POSIX modes only)",
		async () => {
			archive("claude-code", "1.0.0", "zip", [
				...claude("1.0.0"),
				{ name: "helper", body: "tool", mode: 0o6755 },
				{ name: "data", body: "text", mode: 0o600 },
			]);
			await service().install("claude-code", "1.0.0");

			const mode = async (name: string) =>
				(await stat(bin("claude-code", "1.0.0", name))).mode & 0o7777;
			expect(await mode("helper")).toBe(0o755);
			expect(await mode("data")).toBe(0o600);
		},
	);

	it("installs an archive whose channel gives no sha256, recording none", async () => {
		archive("claude-code", "1.0.0", "tar", claude("1.0.0"), null);
		await service().install("claude-code", "1.0.0");

		const complete = JSON.parse(
			await readFile(bin("claude-code", "1.0.0", ".complete"), "utf8"),
		);
		expect(complete.integrity ?? complete.sha256 ?? null).toBeNull();
		expect(complete.entrySha256).toBe(sha256("claude 1.0.0"));
	});

	it("extracts an npm tarball without its package/ folder and records its integrity", async () => {
		const integrity = npm("opencode", "1.19.6", [
			{ name: `bin/opencode${EXE}`, body: "opencode" },
		]);
		await service().install("opencode", "1.19.6");

		expect(
			await readFile(
				bin("opencode", "1.19.6", "bin", `opencode${EXE}`),
				"utf8",
			),
		).toBe("opencode");
		const complete = JSON.parse(
			await readFile(bin("opencode", "1.19.6", ".complete"), "utf8"),
		);
		expect(complete.integrity).toBe(integrity);
		expect(await state("opencode")).toEqual({
			active: "1.19.6",
			previous: null,
		});
	});

	it("qualifies the staged copy before activating it, with the registry's entry and env", async () => {
		claudeArchive("1.0.0");
		let seen: Record<string, unknown> = {};
		qualify.mockImplementation(async (s) => {
			seen = {
				component: s.component,
				version: s.version,
				staged: relative(bin("claude-code"), s.entry).startsWith(".staging-"),
				body: await readFile(s.entry, "utf8"),
				selfUpdate: s.env.DISABLE_UPDATES,
				activated: existsSync(bin("claude-code", "state.json")),
			};
		});
		await service().install("claude-code", "1.0.0");

		expect(seen).toEqual({
			component: "claude-code",
			version: "1.0.0",
			staged: true,
			body: "claude 1.0.0",
			selfUpdate: "1",
			activated: false,
		});
	});

	it("resolves codex's globbed entry and hands its codex-path folder to qualification", async () => {
		npm("codex", "0.172.0", [
			{ name: `vendor/triple/bin/codex${EXE}`, body: "codex" },
			{ name: "vendor/triple/codex-path/helper", body: "helper" },
		]);
		let seen: { entry: string; pathDirs: string[] } | undefined;
		qualify.mockImplementation(async (s) => {
			const staging = dirname(dirname(dirname(dirname(s.entry))));
			seen = {
				entry: relative(staging, s.entry),
				pathDirs: s.pathDirs.map((d) => relative(staging, d)),
			};
		});
		await service().install("codex", "0.172.0");

		expect(seen).toEqual({
			entry: join("vendor", "triple", "bin", `codex${EXE}`),
			pathDirs: [join("vendor", "triple", "codex-path")],
		});
	});

	// harnessLaunch's order: the managed copy once chosen, then Binary path, then PATH.
	it.each([
		["the chosen managed codex, ahead of the Binary path and PATH", "managed", true, true, "managed"],
		["the Binary path when nothing was chosen, though a managed codex is active", undefined, true, true, "setting"],
		["the codex on PATH when nothing was chosen, though a managed codex is active", undefined, false, true, "path"],
		["the Binary path when the source is own, though a managed codex is active", "own", true, true, "setting"],
		["the codex on PATH when the source is own, though a managed codex is active", "own", false, true, "path"],
		["the Binary path, ahead of PATH, with no managed codex", "managed", true, false, "setting"],
		["the codex on PATH when nothing else is set", "managed", false, false, "path"],
		["no companion when codex is neither set, managed nor on PATH", "managed", false, false, "none"],
	] as const)("hands the codex-acp adapter %s as its companion", async (_name, source, setting, managed, want) => {
		const pathDir = join(sandbox, "path-bin");
		await mkdir(pathDir, { recursive: true });
		const onPath = join(pathDir, `codex${EXE}`);
		await writeFile(onPath, "codex", { mode: 0o755 });
		vi.stubEnv("PATH", want === "none" ? "" : pathDir);
		const configured = join(sandbox, "configured", `codex${EXE}`);
		if (managed) {
			await installCodex("0.172.0");
			await installCodex("0.173.0");
		}
		npm("codex-acp", "2.16.1", [{ name: "dist/adapters/codex-acp.mjs", body: "adapter" }]);
		let companion: string | undefined = "unset";
		qualify.mockImplementation(async (s) => {
			companion = s.component === "codex-acp" ? s.companion : companion;
		});
		const svc = new AgentInstallService({
			home,
			resolve,
			qualify,
			launchSettings: async (id) =>
				id === "codex" ? { source, ...(setting ? { binaryPath: configured } : {}) } : {},
		});
		await svc.install("codex-acp", "2.16.1");

		// Windows matches the PATHEXT spelling (codex.EXE), and file names there ignore case.
		const spelled = (p?: string) => (process.platform === "win32" ? p?.toLowerCase() : p);
		expect(spelled(companion)).toBe(
			spelled({
				setting: configured,
				managed: bin("codex", "0.173.0", "vendor", "triple", "bin", `codex${EXE}`),
				path: onPath,
				none: undefined,
			}[want]),
		);
	});

	it.skipIf(process.platform === "win32")(
		"marks the entry and every file in pathDirs executable (POSIX modes only)",
		async () => {
			npm("codex", "0.172.0", [
				{ name: "vendor/triple/bin/codex", body: "codex" },
				{ name: "vendor/triple/codex-path/helper", body: "helper" },
			]);
			await service().install("codex", "0.172.0");

			const mode = async (...p: string[]) =>
				(await stat(bin("codex", "0.172.0", "vendor", "triple", ...p))).mode &
				0o777;
			expect(await mode("bin", "codex")).toBe(0o755);
			expect(await mode("codex-path", "helper")).toBe(0o755);
		},
	);

	it("brotli-decompresses grok's .br entry and qualifies the decompressed file", async () => {
		npm("grok", "2.0.0", [
			{ name: `bin/grok${EXE}.br`, body: brotliCompressSync("grok binary") },
		]);
		let qualified: { name: string; body: string } | undefined;
		qualify.mockImplementation(async (s) => {
			qualified = {
				name: relative(dirname(dirname(s.entry)), s.entry),
				body: await readFile(s.entry, "utf8"),
			};
		});
		await service().install("grok", "2.0.0");

		expect(qualified).toEqual({
			name: join("bin", `grok${EXE}`),
			body: "grok binary",
		});
		const entry = bin("grok", "2.0.0", "bin", `grok${EXE}`);
		expect(await readFile(entry, "utf8")).toBe("grok binary");
		const complete = JSON.parse(
			await readFile(bin("grok", "2.0.0", ".complete"), "utf8"),
		);
		expect(complete.entrySha256).toBe(sha256("grok binary"));
	});

	it.skipIf(process.platform === "win32")(
		"leaves grok's decompressed entry executable (POSIX modes only)",
		async () => {
			npm("grok", "2.0.0", [
				{ name: "bin/grok.br", body: brotliCompressSync("grok binary") },
			]);
			await service().install("grok", "2.0.0");

			expect(
				(await stat(bin("grok", "2.0.0", "bin", "grok"))).mode & 0o777,
			).toBe(0o755);
		},
	);
});

describe("a download the network drops is unavailable, not a bad archive", () => {
	const drops: Record<string, (response: ServerResponse) => void> = {
		"before any body": (response) => {
			response.socket?.destroy();
		},
		"in the middle of the body": (response) => {
			response.writeHead(200, { "content-length": "1000000" });
			response.write("partial");
			setTimeout(() => response.socket?.destroy(), 20);
		},
	};
	const fixtures = {
		archive: () => claudeArchive("1.0.0"),
		npm: () => npm("claude-code", "1.0.0", claude("1.0.0")),
	};
	const closedOrigin = async () => {
		const closed = createServer();
		await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
		const port = (closed.address() as AddressInfo).port;
		await new Promise((done) => closed.close(done));
		return `http://127.0.0.1:${port}`;
	};
	const unchanged = () => {
		expect(existsSync(bin("claude-code", "state.json"))).toBe(false);
		expect(leftovers()).toEqual([]);
	};

	describe.each(Object.keys(fixtures) as (keyof typeof fixtures)[])(
		"an %s artifact",
		(kind) => {
			it.each(Object.keys(drops))(
				"reports unavailable when the server drops the connection %s",
				async (when) => {
					fixtures[kind]();
					server.removeAllListeners("request");
					server.on("request", (_request, response) => drops[when]?.(response));

					await refuses(service().install("claude-code", "1.0.0"), "unavailable");
					unchanged();
				},
				60_000,
			);

			it("reports unavailable when the connection is refused", async () => {
				const dead = await closedOrigin();
				artifacts.set(
					"claude-code@1.0.0",
					kind === "archive"
						? {
								kind: "archive",
								url: `${dead}/claude.tar`,
								format: "tar",
								sha256: "a".repeat(64),
							}
						: {
								kind: "npm",
								spec: `${dead}/claude.tgz`,
								integrity: sri(Buffer.from("claude")),
							},
				);

				await refuses(service().install("claude-code", "1.0.0"), "unavailable");
				unchanged();
			}, 60_000);
		},
	);
});

describe("a refused install changes nothing", () => {
	it("refuses an npm tarball that does not match its integrity, before qualifying", async () => {
		const svc = service();
		const before = await installedV1(svc);
		npm("claude-code", "2.0.0", claude("2.0.0"), sri(Buffer.from("other")));
		qualify.mockClear();

		await refuses(svc.install("claude-code", "2.0.0"), "integrity");
		expect(qualify).not.toHaveBeenCalled();
		await expectOnlyV1(before);
	});

	it.each(["tar", "zip"] as const)(
		"refuses a %s archive that does not match its sha256, before qualifying",
		async (format) => {
			const svc = service();
			const before = await installedV1(svc);
			archive("claude-code", "2.0.0", format, claude("2.0.0"), sha256("x"));
			qualify.mockClear();

			await refuses(svc.install("claude-code", "2.0.0"), "integrity");
			expect(qualify).not.toHaveBeenCalled();
			await expectOnlyV1(before);
		},
	);

	it.each(["version", "qualification"] as const)(
		"passes on qualification's '%s' refusal",
		async (code) => {
			const svc = service();
			const before = await installedV1(svc);
			claudeArchive("2.0.0");
			qualify.mockRejectedValue(new AgentInstallError(code));

			await refuses(svc.install("claude-code", "2.0.0"), code);
			await expectOnlyV1(before);
		},
	);

	it.each(["tar", "zip"] as const)(
		"refuses bytes that are not a %s archive",
		async (format) => {
			const svc = service();
			const before = await installedV1(svc);
			const bytes = Buffer.alloc(2048, "not an archive ");
			files.set("/junk", bytes);
			artifacts.set("claude-code@2.0.0", {
				kind: "archive",
				url: `${origin}/junk`,
				sha256: sha256(bytes),
				format,
			});

			await refuses(svc.install("claude-code", "2.0.0"), "archive");
			await expectOnlyV1(before);
		},
	);

	it("refuses an archive without the registry's entry", async () => {
		const svc = service();
		const before = await installedV1(svc);
		archive("claude-code", "2.0.0", "tar", [{ name: "README", body: "no" }]);

		await refuses(svc.install("claude-code", "2.0.0"), "archive");
		await expectOnlyV1(before);
	});

	it("refuses a package where the entry glob matches twice", async () => {
		npm("codex", "0.172.0", [
			{ name: `vendor/one/bin/codex${EXE}`, body: "one" },
			{ name: `vendor/two/bin/codex${EXE}`, body: "two" },
		]);

		await refuses(service().install("codex", "0.172.0"), "archive");
		expect(children(bin("codex"))).toEqual([]);
	});
});

describe("an archive with an unsafe entry is refused before qualification", () => {
	const escapes = () =>
		readdirSync(sandbox, { recursive: true, encoding: "utf8" }).filter((p) =>
			p.includes("escaped"),
		);
	const slashed = (...parts: string[]) =>
		join(sandbox, ...parts).replaceAll("\\", "/");

	/** `root` is the archive's top folder: `package/` for npm, none otherwise. */
	const UNSAFE: Record<string, (root: string) => Entry[]> = {
		"a ../ path": (root) => [{ name: `${root}../escaped-sibling`, body: "bad" }],
		"a deep ../ path": (root) => [
			{ name: `${root}../../../../../escaped-deep`, body: "bad" },
		],
		"an absolute path": () => [
			{ name: slashed("escaped-absolute"), body: "bad" },
		],
		"a symlink pointing outside": (root) => [
			{ name: `${root}out`, link: slashed("outside") },
		],
		"a member written through a symlink": (root) => [
			{ name: `${root}out`, link: slashed("outside") },
			{ name: `${root}out/escaped-link`, body: "bad" },
		],
		"a symlink to the executable": (root) => [
			{ name: `${root}alias`, link: `claude${EXE}` },
		],
		"a hard link to an outside file": (root) => [
			{ name: `${root}out`, link: slashed("outside", "sentinel"), hard: true },
		],
		"a hard link to the executable": (root) => [
			{ name: `${root}alias`, link: `${root}claude${EXE}`, hard: true },
		],
	};

	const cases = (["tar", "npm", "zip"] as const).flatMap((kind) =>
		Object.keys(UNSAFE).map((unsafe) => [kind, unsafe] as const),
	);

	it.each(cases)("%s with %s", async (kind, unsafe) => {
		const svc = service();
		const before = await installedV1(svc);
		await mkdir(join(sandbox, "outside"));
		await writeFile(join(sandbox, "outside", "sentinel"), "untouched");
		const root = kind === "npm" ? "package/" : "";
		const entries = [
			...claude("2.0.0").map((e) => ({ ...e, name: root + e.name })),
			...(UNSAFE[unsafe] as (root: string) => Entry[])(root),
		];
		if (kind === "npm") {
			const bytes = tarball([
				{
					name: "package/package.json",
					body: JSON.stringify({ name: "claude-code", version: "2.0.0" }),
				},
				...entries,
			]);
			files.set("/unsafe.tgz", bytes);
			artifacts.set("claude-code@2.0.0", {
				kind,
				spec: `${origin}/unsafe.tgz`,
				integrity: sri(bytes),
			});
		} else archive("claude-code", "2.0.0", kind, entries);
		qualify.mockClear();

		const outcome = await svc.install("claude-code", "2.0.0").then(
			() => "installed",
			(e: AgentInstallError) => e.code,
		);

		expect({
			outcome,
			qualified: qualify.mock.calls.length,
			escaped: escapes(),
			outside: await snapshot(join(sandbox, "outside")),
		}).toEqual({
			outcome: "archive",
			qualified: 0,
			escaped: [],
			outside: { sentinel: Buffer.from("untouched").toString("base64") },
		});
		await expectOnlyV1(before);
	});
});

describe("cancellation", () => {
	it("does not activate anything when the signal is already aborted", async () => {
		const svc = service();
		const before = await installedV1(svc);
		claudeArchive("2.0.0");

		await refuses(
			svc.install("claude-code", "2.0.0", AbortSignal.abort()),
			"cancelled",
		);
		await expectOnlyV1(before);
	});

	it.each(["archive", "npm"] as const)(
		"stops a stalled %s download and cleans up",
		async (kind) => {
			const svc = service();
			const before = await installedV1(svc);
			const controller = new AbortController();
			stalled.set("/slow.tgz", () => controller.abort());
			artifacts.set(
				"claude-code@2.0.0",
				kind === "npm"
					? {
							kind,
							spec: `${origin}/slow.tgz`,
							integrity: sri(Buffer.from("never")),
						}
					: { kind, url: `${origin}/slow.tgz`, format: "tar" },
			);

			await refuses(
				svc.install("claude-code", "2.0.0", controller.signal),
				"cancelled",
			);
			await expectOnlyV1(before);
		},
	);

	it("aborts qualification's signal and does not activate, even if it then passes", async () => {
		const svc = service();
		const before = await installedV1(svc);
		claudeArchive("2.0.0");
		const controller = new AbortController();
		let aborted: boolean | undefined;
		qualify.mockImplementation(async (s) => {
			controller.abort();
			aborted = s.signal?.aborted;
		});

		await refuses(
			svc.install("claude-code", "2.0.0", controller.signal),
			"cancelled",
		);
		expect(aborted).toBe(true);
		await expectOnlyV1(before);
	});
});

describe("rollback, repair and remove", () => {
	async function three(svc: AgentInstallService) {
		for (const v of ["1.0.0", "2.0.0", "3.0.0"]) {
			claudeArchive(v);
			await svc.install("claude-code", v);
		}
	}

	it("keeps the active and previous versions only, and rollback swaps them", async () => {
		const svc = service();
		await three(svc);
		expect(await state("claude-code")).toEqual({
			active: "3.0.0",
			previous: "2.0.0",
		});
		expect(children(bin("claude-code"))).toEqual([
			"2.0.0",
			"3.0.0",
			"state.json",
		]);

		await svc.rollback("claude-code");
		expect(await state("claude-code")).toEqual({
			active: "2.0.0",
			previous: "3.0.0",
		});
		expect(children(bin("claude-code"))).toEqual([
			"2.0.0",
			"3.0.0",
			"state.json",
		]);
	});

	it("refuses to roll back a component with no previous version", async () => {
		const svc = service();
		await refuses(svc.rollback("claude-code"), "rollback");

		const before = await installedV1(svc);
		await refuses(svc.rollback("claude-code"), "rollback");
		await expectOnlyV1(before);
	});

	it("refuses rollback and repairs a file replacing an entry directory", async () => {
		const svc = service();
		await installCodex("1.0.0");
		await installCodex("2.0.0");
		for (const version of ["1.0.0", "2.0.0"]) {
			const vendor = bin("codex", version, "vendor");
			await rm(vendor, { recursive: true });
			await writeFile(vendor, "damage");
		}
		await refuses(svc.rollback("codex"), "rollback");
		await svc.repair("codex");
		expect(await state("codex")).toEqual({ active: "2.0.0", previous: "1.0.0" });
		const entry = bin("codex", "2.0.0", "vendor", "triple", "bin", `codex${EXE}`);
		expect(await readFile(entry, "utf8")).toBe("codex");
	});

	it.skipIf(process.platform === "win32").each([
		"bin/codex",
		"codex-path/helper",
	])(
		"refuses rollback and repairs lost execute permissions on %s",
		async (file) => {
			const svc = service();
			const path = (version: string) =>
				bin("codex", version, "vendor", "triple", file);
			await installCodex("1.0.0");
			await installCodex("2.0.0");
			await chmod(path("1.0.0"), 0o644);
			await chmod(path("2.0.0"), 0o644);
			await refuses(svc.rollback("codex"), "rollback");
			await svc.repair("codex");
			expect((await stat(path("2.0.0"))).mode & 0o777).toBe(0o755);
			expect(await state("codex")).toEqual({
				active: "2.0.0",
				previous: "1.0.0",
			});
		},
	);

	it("repair reinstalls the active version when its entry changed, keeping previous", async () => {
		const svc = service();
		await three(svc);
		const entry = bin("claude-code", "3.0.0", `claude${EXE}`);
		await writeFile(entry, "tampered");
		resolve.mockClear();

		await svc.repair("claude-code");

		expect(resolve.mock.calls).toEqual([["claude-code", "3.0.0"]]);
		expect(await readFile(entry, "utf8")).toBe("claude 3.0.0");
		expect(await state("claude-code")).toEqual({
			active: "3.0.0",
			previous: "2.0.0",
		});
		expect(children(bin("claude-code"))).toEqual([
			"2.0.0",
			"3.0.0",
			"state.json",
		]);
	});

	it("repair downloads nothing when the entry still matches", async () => {
		const svc = service();
		await installedV1(svc);
		resolve.mockClear();

		await svc.repair("claude-code");

		expect(resolve).not.toHaveBeenCalled();
	});

	it("remove deletes that component's copies and leaves the others", async () => {
		const svc = service();
		await installedV1(svc);
		npm("opencode", "1.19.6", [{ name: `bin/opencode${EXE}`, body: "o" }]);
		await svc.install("opencode", "1.19.6");
		const before = await snapshot(bin("opencode"));

		await svc.remove("claude-code");

		expect(await snapshot(bin("opencode"))).toEqual(before);
		expect(existsSync(bin("claude-code"))).toBe(false);
		expect(await state("opencode")).toEqual({
			active: "1.19.6",
			previous: null,
		});
	});
});

describe("profiles", () => {
	afterEach(() => vi.unstubAllEnvs());

	it("install, update, a failed update, rollback, repair and remove leave instance homes and ~/.claude byte-identical", async () => {
		const user = join(sandbox, "user");
		vi.stubEnv("HOME", user);
		vi.stubEnv("USERPROFILE", user);
		const profiles = [
			join(user, ".claude", ".credentials.json"),
			join(user, ".codex", "auth.json"),
			join(home, "agents", "instances", "one", "home", "auth.json"),
		];
		for (const path of profiles) {
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, `secret at ${path}`);
		}
		const kept = async () => ({
			user: await snapshot(user),
			instances: await snapshot(join(home, "agents", "instances")),
		});
		const before = await kept();
		const svc = service();

		await installedV1(svc);
		claudeArchive("2.0.0");
		await svc.install("claude-code", "2.0.0");
		claudeArchive("3.0.0");
		qualify.mockRejectedValueOnce(new AgentInstallError("version"));
		await refuses(svc.install("claude-code", "3.0.0"), "version");
		await svc.rollback("claude-code");
		await writeFile(bin("claude-code", "1.0.0", `claude${EXE}`), "tampered");
		await svc.repair("claude-code");
		await svc.remove("claude-code");

		expect(await kept()).toEqual(before);
	});
});

/** Logical bytes of every file under a component's folder. */
const logicalBytes = async (component: string) =>
	Object.values(await snapshot(bin(component))).reduce(
		(sum, body) => sum + Buffer.from(body, "base64").length,
		0,
	);

describe("status", () => {
	const absent = {
		active: null,
		previous: null,
		newest: null,
		phase: "idle",
		sizeOnDisk: 0,
	};

	it("reports a component that was never installed as idle and empty", async () => {
		expect((await service().status())["claude-code"]).toEqual(absent);
	});

	it("reports active, previous, a null newest without a channel, and the logical bytes held", async () => {
		const svc = service();
		await installedV1(svc);
		claudeArchive("2.0.0");
		await svc.install("claude-code", "2.0.0");

		const status = await svc.status();

		expect(status["claude-code"]).toEqual({
			active: "2.0.0",
			previous: "1.0.0",
			newest: null,
			phase: "idle",
			sizeOnDisk: await logicalBytes("claude-code"),
		});
		expect(status.opencode).toEqual(absent);
	});

	it("reports downloading while the artifact is still arriving", async () => {
		const svc = service();
		await installedV1(svc);
		const controller = new AbortController();
		const arrived = new Promise<void>((done) => stalled.set("/slow.tar", done));
		artifacts.set("claude-code@2.0.0", {
			kind: "archive",
			url: `${origin}/slow.tar`,
			format: "tar",
		});
		const run = refusal(
			svc.install("claude-code", "2.0.0", controller.signal),
		);
		await arrived;

		const seen = (await svc.status())["claude-code"];
		controller.abort();
		await run;

		expect([seen.phase, seen.active]).toEqual(["downloading", "1.0.0"]);
	});

	it("reports checking while the staged copy is being qualified", async () => {
		const svc = service();
		await installedV1(svc);
		claudeArchive("2.0.0");
		let seen: unknown[] = [];
		qualify.mockImplementation(async () => {
			const now = (await svc.status())["claude-code"];
			seen = [now.phase, now.active];
		});

		await svc.install("claude-code", "2.0.0");

		expect(seen).toEqual(["checking", "1.0.0"]);
		expect((await svc.status())["claude-code"].phase).toBe("idle");
	});

	it("reports a failed install with its code, keeps the active version, and clears it on success", async () => {
		const svc = service();
		await installedV1(svc);
		claudeArchive("2.0.0");
		qualify.mockRejectedValueOnce(new AgentInstallError("version"));
		await refuses(svc.install("claude-code", "2.0.0"), "version");

		expect((await svc.status())["claude-code"]).toEqual({
			active: "1.0.0",
			previous: null,
			newest: null,
			phase: "failed",
			error: "version",
			sizeOnDisk: await logicalBytes("claude-code"),
		});

		await svc.install("claude-code", "2.0.0");
		expect((await svc.status())["claude-code"]).toEqual({
			active: "2.0.0",
			previous: "1.0.0",
			newest: null,
			phase: "idle",
			sizeOnDisk: await logicalBytes("claude-code"),
		});
	});
});

describe("sweep", () => {
	async function folder(path: string, minutesOld: number) {
		await mkdir(path, { recursive: true });
		await writeFile(join(path, "part"), "left over");
		const when = new Date(Date.now() - minutesOld * 60_000);
		await utimes(join(path, "part"), when, when);
		await utimes(path, when, when);
	}

	it("removes only agents-* and .staging-* folders older than an hour", async () => {
		const svc = service();
		await installedV1(svc);
		const tmp = join(home, "tmp");
		await folder(join(tmp, "agents-old"), 120);
		await folder(join(tmp, "agents-young"), 50);
		await folder(join(tmp, "unrelated-old"), 120);
		await folder(bin("claude-code", ".staging-old"), 120);
		await folder(bin("claude-code", ".staging-young"), 50);

		await svc.sweep();

		expect(children(tmp)).toEqual(["agents-young", "unrelated-old"]);
		expect(children(bin("claude-code"))).toEqual([
			".staging-young",
			"1.0.0",
			"state.json",
		]);
	});

	it("retries pruning a version left behind, keeping active and previous however old", async () => {
		const svc = service();
		await installedV1(svc);
		claudeArchive("2.0.0");
		await svc.install("claude-code", "2.0.0");
		await folder(bin("claude-code", "0.9.0"), 120);
		const when = new Date(Date.now() - 120 * 60_000);
		for (const v of ["1.0.0", "2.0.0"])
			await utimes(bin("claude-code", v), when, when);
		const before = await stateBytes("claude-code");

		await svc.sweep();

		expect(children(bin("claude-code"))).toEqual([
			"1.0.0",
			"2.0.0",
			"state.json",
		]);
		expect(await stateBytes("claude-code")).toBe(before);
	});
});

describe("a corrupt .complete", () => {
	const marker = (version: string) => bin("claude-code", version, ".complete");

	/** Points the marker's entry at a copy, with the same bytes, outside the version. */
	async function escape(version: string) {
		const outside = join(sandbox, "external");
		await writeFile(outside, `claude ${version}`);
		const complete = JSON.parse(await readFile(marker(version), "utf8"));
		expect(complete.entry).toBe(`claude${EXE}`);
		complete.entry = relative(bin("claude-code", version), outside).replaceAll(
			"\\",
			"/",
		);
		await writeFile(marker(version), JSON.stringify(complete));
		return outside;
	}

	it("makes repair reinstall when the entry leaves the version, though the outside file's hash matches", async () => {
		const svc = service();
		await installedV1(svc);
		const outside = await escape("1.0.0");
		resolve.mockClear();

		await svc.repair("claude-code");

		expect(resolve.mock.calls).toEqual([["claude-code", "1.0.0"]]);
		expect(JSON.parse(await readFile(marker("1.0.0"), "utf8")).entry).toBe(
			`claude${EXE}`,
		);
		expect(await readFile(outside, "utf8")).toBe("claude 1.0.0");
	});

	it.each(["not JSON", "an entry outside the version"] as const)(
		"refuses to roll back to a previous version whose marker has %s",
		async (fault) => {
			const svc = service();
			await installedV1(svc);
			claudeArchive("2.0.0");
			await svc.install("claude-code", "2.0.0");
			if (fault === "not JSON") await writeFile(marker("1.0.0"), "{not json");
			else await escape("1.0.0");
			const before = await stateBytes("claude-code");

			await refuses(svc.rollback("claude-code"), "rollback");
			expect(await stateBytes("claude-code")).toBe(before);
		},
	);
});

describe("an unreadable state.json", () => {
	const FAULTS = {
		empty: "",
		truncated: '{"active":"1.0.',
		"the wrong shape": '{"active":5}',
	} as const;

	async function twoComponents(svc: AgentInstallService) {
		await installedV1(svc);
		npm("opencode", "1.19.6", [{ name: `bin/opencode${EXE}`, body: "o" }]);
		await svc.install("opencode", "1.19.6");
	}

	it.each(Object.keys(FAULTS) as (keyof typeof FAULTS)[])(
		"is isolated to its component when it is %s: status lists the others and the sweep still reaches them",
		async (fault) => {
			const svc = service();
			await twoComponents(svc);
			await writeFile(bin("claude-code", "state.json"), FAULTS[fault]);
			const stale = bin("opencode", ".staging-old");
			await mkdir(stale, { recursive: true });
			await writeFile(join(stale, "part"), "left over");
			const when = new Date(Date.now() - 120 * 60_000);
			await utimes(join(stale, "part"), when, when);
			await utimes(stale, when, when);

			const status = await svc.status();
			await svc.sweep();

			expect(status["claude-code"]).toMatchObject({
				active: null,
				previous: null,
				phase: "idle",
			});
			expect(status.opencode).toMatchObject({
				active: "1.19.6",
				previous: null,
				phase: "idle",
			});
			expect(children(bin("opencode"))).toEqual(["1.19.6", "state.json"]);
		},
	);

	it.each(Object.keys(FAULTS) as (keyof typeof FAULTS)[])(
		"is healed by installing again when it is %s",
		async (fault) => {
			const svc = service();
			await twoComponents(svc);
			await writeFile(bin("claude-code", "state.json"), FAULTS[fault]);
			claudeArchive("2.0.0");

			await svc.install("claude-code", "2.0.0");

			expect((await state("claude-code")).active).toBe("2.0.0");
			expect((await svc.status())["claude-code"]).toMatchObject({
				active: "2.0.0",
				phase: "idle",
			});
			expect((await svc.status()).opencode.active).toBe("1.19.6");
		},
	);

	it.each(Object.keys(FAULTS) as (keyof typeof FAULTS)[])(
		"does not make repair reject when it is %s",
		async (fault) => {
			const svc = service();
			await twoComponents(svc);
			await writeFile(bin("claude-code", "state.json"), FAULTS[fault]);

			await expect(svc.repair("claude-code")).resolves.toBeUndefined();

			expect((await svc.status()).opencode.active).toBe("1.19.6");
		},
	);

	it("is retired by remove, which then leaves the component empty", async () => {
		const svc = service();
		await twoComponents(svc);
		await writeFile(bin("claude-code", "state.json"), "");

		await svc.remove("claude-code");

		expect(children(bin("claude-code"))).toEqual([]);
		expect((await svc.status()).opencode.active).toBe("1.19.6");
	});
});

describe("launchCopies", () => {
	const claudeCopy = () => ({
		version: "1.0.0",
		entry: bin("claude-code", "1.0.0", `claude${EXE}`),
		pathDirs: [],
		args: [],
	});

	it("is empty when nothing was installed", async () => {
		expect(await service().launchCopies()).toStrictEqual({});
	});

	it("gives an installed copy's version and absolute entry, omitting the others", async () => {
		const svc = service();
		await installedV1(svc);

		expect(await svc.launchCopies()).toStrictEqual({
			"claude-code": claudeCopy(),
		});
	});

	it("gives codex's absolute entry and codex-path folder", async () => {
		npm("codex", "0.172.0", [
			{ name: `vendor/triple/bin/codex${EXE}`, body: "codex" },
			{ name: "vendor/triple/codex-path/helper", body: "helper" },
		]);
		const svc = service();
		await svc.install("codex", "0.172.0");
		const vendor = (...rest: string[]) =>
			bin("codex", "0.172.0", "vendor", "triple", ...rest);

		const copies = await svc.launchCopies();

		expect(Object.keys(copies)).toEqual(["codex"]);
		expect(copies.codex).toMatchObject({
			version: "0.172.0",
			entry: vendor("bin", `codex${EXE}`),
			pathDirs: [vendor("codex-path")],
		});
	});

	it("gives grok's decompressed entry, not the .br file", async () => {
		npm("grok", "2.0.0", [
			{ name: `bin/grok${EXE}.br`, body: brotliCompressSync("grok binary") },
		]);
		const svc = service();
		await svc.install("grok", "2.0.0");

		expect((await svc.launchCopies()).grok).toMatchObject({
			version: "2.0.0",
			entry: bin("grok", "2.0.0", "bin", `grok${EXE}`),
			pathDirs: [],
		});
	});

	it.each([
		"damaged marker",
		"missing entry",
		"digest mismatch",
		"invalid state",
	] as const)(
		"gives null for a copy with a %s and still gives the others",
		async (fault) => {
			const svc = service();
			await installedV1(svc);
			npm("opencode", "1.19.6", [{ name: `bin/opencode${EXE}`, body: "o" }]);
			await svc.install("opencode", "1.19.6");
			const entry = bin("claude-code", "1.0.0", `claude${EXE}`);
			if (fault === "damaged marker")
				await writeFile(
					bin("claude-code", "1.0.0", ".complete"),
					"{not json",
				);
			else if (fault === "missing entry") await rm(entry);
			else if (fault === "digest mismatch") await writeFile(entry, "tampered");
			else await writeFile(bin("claude-code", "state.json"), "{not json");

			const copies = await svc.launchCopies();

			expect(Object.keys(copies).sort()).toEqual(["claude-code", "opencode"]);
			expect(copies["claude-code"]).toBeNull();
			expect(copies.opencode).toMatchObject({
				version: "1.19.6",
				entry: bin("opencode", "1.19.6", "bin", `opencode${EXE}`),
				pathDirs: [],
			});
		},
	);
});

// The Windows registry entry is a .cmd that starts a .ps1, which runs node.exe index.js.
describe.skipIf(process.platform !== "win32")(
	"a Windows Cursor copy from the ACP registry",
	() => {
		const VERSION = "2026.12.04";
		const FILES = {
			"cursor-agent.cmd":
				'@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0cursor-agent.ps1" %*\r\n',
			"cursor-agent.ps1": '& "$PSScriptRoot\\node.exe" "$PSScriptRoot\\index.js" @args\r\n',
			"node.exe": "node runtime",
			"index.js": "import('./123.index.js');",
			"123.index.js": "export const lazy = 'chunk';",
			"cursorsandbox.exe": "helper binary",
		};
		type Name = keyof typeof FILES;
		const names = Object.keys(FILES) as Name[];
		const installed = (name: Name) =>
			bin("cursor", VERSION, "dist-package", name);
		const launch = () => ({
			version: VERSION,
			entry: installed("node.exe"),
			pathDirs: [],
			args: [installed("index.js"), "acp"],
		});
		const onDisk = async () =>
			Object.fromEntries(
				await Promise.all(
					names.map(async (name) => [
						name,
						await readFile(installed(name), "utf8").catch(() => null),
					]),
				),
			);

		async function installCursor(svc: AgentInstallService) {
			const bytes = zip(
				names.map((name) => ({
					name: `dist-package/${name}`,
					body: FILES[name],
				})),
			);
			files.set("/cursor.zip", bytes);
			artifacts.set(`cursor@${VERSION}`, {
				kind: "archive",
				url: `${origin}/cursor.zip`,
				format: "zip",
				sha256: sha256(bytes),
				cmd: "./dist-package/cursor-agent.cmd",
				args: ["acp"],
			});
			await svc.install("cursor", VERSION);
		}

		it("launches node.exe with index.js and acp, not the .cmd wrapper", async () => {
			const svc = service();
			await installCursor(svc);

			expect((await svc.launchCopies()).cursor).toStrictEqual(launch());
		});

		it("qualifies the staged node.exe with the staged index.js and acp", async () => {
			const seen: unknown[] = [];
			qualify.mockImplementation(async (s) => {
				const [script, ...args] = s.args ?? [];
				if (!script) throw new Error("missing Cursor script");
				seen.push({
					entry: relative(bin("cursor"), s.entry).split("\\"),
					script: relative(dirname(s.entry), script),
					node: await readFile(s.entry, "utf8"),
					main: await readFile(script, "utf8"),
					args,
				});
			});
			await installCursor(service());

			expect(seen).toContainEqual({
				entry: [expect.stringMatching(/^\.staging-.+$/), "dist-package", "node.exe"],
				script: "index.js",
				node: FILES["node.exe"],
				main: FILES["index.js"],
				args: ["acp"],
			});
		});

		async function damagedCursor() {
			const svc = service();
			await installCursor(svc);
			const target = join(sandbox, "outside");
			await mkdir(target);
			const sentinel = join(target, "keep.txt");
			await writeFile(sentinel, "untouched");
			await rm(installed("123.index.js"));
			await symlink(target, installed("123.index.js"), "junction");
			return { svc, sentinel };
		}

		it("repairs a Cursor payload containing a junction without changing its target", async () => {
			const { svc, sentinel } = await damagedCursor();
			await svc.repair("cursor");
			expect(await onDisk()).toEqual(FILES);
			expect((await svc.launchCopies()).cursor).toStrictEqual(launch());
			expect(await readFile(sentinel, "utf8")).toBe("untouched");
		});

		it("removes a Cursor copy containing a junction without changing its target", async () => {
			const { svc, sentinel } = await damagedCursor();
			await svc.remove("cursor");
			expect(existsSync(bin("cursor", VERSION))).toBe(false);
			expect(await readFile(sentinel, "utf8")).toBe("untouched");
		});

		it.each(
			names.flatMap((name) =>
				(["changed", "deleted"] as const).map((fault) => [name, fault] as const),
			),
		)(
			"gives null once %s is %s after discovery, and repair restores it",
			async (name, fault) => {
				const svc = service();
				await installCursor(svc);
				expect((await svc.launchCopies()).cursor).toStrictEqual(launch());

				// Same length, so size alone cannot reveal the change.
				if (fault === "changed")
					await writeFile(installed(name), "x".repeat(FILES[name].length));
				else await rm(installed(name));

				expect((await svc.launchCopies()).cursor).toBeNull();

				await svc.repair("cursor");

				expect(await onDisk()).toEqual(FILES);
				expect((await svc.launchCopies()).cursor).toStrictEqual(launch());
			},
		);
	},
);

const holders = new Set<ChildProcess>();

async function release(child: ChildProcess): Promise<void> {
	if (child.exitCode === null && child.signalCode === null) {
		const exited = new Promise((done) => child.once("exit", done));
		child.kill();
		await exited;
	}
	holders.delete(child);
}
async function releaseHolders(): Promise<void> {
	await Promise.all([...holders].map(release));
}

/** A live process whose working directory is `cwd`; it ends itself after `ms`. */
async function hold(
	cwd: string | undefined,
	ms: number,
): Promise<ChildProcess> {
	if (!cwd) throw new Error("no directory to hold");
	const child = spawn(
		process.execPath,
		["-e", `process.stdout.write("ready"); setTimeout(() => {}, ${ms})`],
		{ cwd, stdio: ["ignore", "pipe", "ignore"], timeout: 8_000 },
	);
	holders.add(child);
	await new Promise<void>((ready, failed) => {
		child.stdout?.once("data", () => ready());
		child.once("error", failed);
		child.once("exit", () => failed(new Error("holder exited before ready")));
	});
	return child;
}

// Only Windows refuses to rename or remove a process's working directory.
describe.skipIf(process.platform !== "win32")(
	"a Windows process still holding a directory after qualification",
	() => {
		it("installs, activates the version and keeps its bytes while the temp profile is held", async () => {
			claudeArchive("1.0.0");
			let child: ChildProcess | undefined;
			qualify.mockImplementation(async (s) => {
				child = await hold(s.tmp, 30_000);
			});
			try {
				await service().install("claude-code", "1.0.0");

				expect(child?.exitCode).toBe(null);
				expect(await state("claude-code")).toEqual({
					active: "1.0.0",
					previous: null,
				});
				expect(
					await readFile(bin("claude-code", "1.0.0", `claude${EXE}`), "utf8"),
				).toBe("claude 1.0.0");
			} finally {
				await releaseHolders();
			}
		});

		it("reports the qualification refusal, not the held temp profile's cleanup error", async () => {
			const svc = service();
			const before = await installedV1(svc);
			claudeArchive("2.0.0");
			let child: ChildProcess | undefined;
			qualify.mockImplementation(async (s) => {
				child = await hold(s.tmp, 30_000);
				throw new AgentInstallError("qualification");
			});
			try {
				await refuses(
					svc.install("claude-code", "2.0.0"),
					"qualification",
				);

				expect(child?.exitCode).toBe(null);
				expect(await snapshot(bin("claude-code"))).toEqual(before);
			} finally {
				await releaseHolders();
			}
		});

		it("activates once a 500 ms hold on the staged directory ends", async () => {
			claudeArchive("1.0.0");
			qualify.mockImplementation(async (s) => {
				await hold(dirname(s.entry), 500);
			});
			try {
				await service().install("claude-code", "1.0.0");

				expect(await state("claude-code")).toEqual({
					active: "1.0.0",
					previous: null,
				});
				expect(
					await readFile(bin("claude-code", "1.0.0", `claude${EXE}`), "utf8"),
				).toBe("claude 1.0.0");
			} finally {
				await releaseHolders();
			}
		});

		it("refuses, naming the rename of the staged directory, while the hold persists", async () => {
			const svc = service();
			const before = await installedV1(svc);
			claudeArchive("2.0.0");
			let child: ChildProcess | undefined;
			let staged = "";
			qualify.mockImplementation(async (s) => {
				staged = dirname(s.entry);
				child = await hold(staged, 30_000);
			});
			try {
				const error = await refusal(svc.install("claude-code", "2.0.0"));

				// Still held: the refusal did not wait for the holder to end.
				expect([child?.exitCode, child?.signalCode]).toEqual([null, null]);
				expect(error).toMatchObject({ syscall: "rename", path: staged });
				expect((error as Error).message).toContain(`rename '${staged}'`);
				expect(await state("claude-code")).toEqual({
					active: "1.0.0",
					previous: null,
				});
				expect(existsSync(bin("claude-code", "2.0.0"))).toBe(false);
				expect(await snapshot(bin("claude-code", "1.0.0"))).toEqual(
					Object.fromEntries(
						Object.entries(before)
							.filter(([name]) => name.startsWith("1.0.0"))
							.map(([name, bytes]) => [relative("1.0.0", name), bytes]),
					),
				);
			} finally {
				await releaseHolders();
			}
		}, 7_500);
	},
);

/** A live process that opens `path` without sharing delete, as a running exe is held. */
async function lockFile(path: string): Promise<ChildProcess> {
	const analysisCache = join(sandbox, "powershell-cache");
	await mkdir(analysisCache, { recursive: true });
	const child = spawn(
		"powershell.exe",
		[
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			"$f=[IO.File]::Open($env:LOCK_PATH,'Open','Read','Read');[Console]::Out.Write('ready');Start-Sleep -Seconds 60",
		],
		{
			env: {
				...process.env,
				LOCK_PATH: path,
				PSModuleAnalysisCachePath: join(analysisCache, "ModuleAnalysisCache"),
			},
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 60_000,
			windowsHide: true,
		},
	);
	holders.add(child);
	await new Promise<void>((ready, failed) => {
		child.stdout?.once("data", () => ready());
		child.once("error", failed);
		child.once("exit", () => failed(new Error("lock holder exited early")));
	});
	return child;
}

describe.skipIf(process.platform !== "win32")(
	"a Windows entry still locked by a running agent",
	() => {
		const versionOne = [
			...claude("1.0.0"),
			{ name: "lib/helper", body: "helper 1" },
		];
		const install = async (svc: AgentInstallService, version: string) => {
			archive("claude-code", version, "tar", [
				...claude(version),
				{ name: "lib/helper", body: `helper ${version}` },
			]);
			await svc.install("claude-code", version);
		};

		it("remove retires the state and reports pending cleanup, keeping every file of the held version until the sweep", async () => {
			const svc = service();
			archive("claude-code", "1.0.0", "tar", versionOne);
			await svc.install("claude-code", "1.0.0");
			const held = await snapshot(bin("claude-code", "1.0.0"));
			await lockFile(bin("claude-code", "1.0.0", `claude${EXE}`));

			await expect(svc.remove("claude-code")).rejects.toMatchObject({ code: "cleanup" });

			expect(existsSync(bin("claude-code", "state.json"))).toBe(false);
			expect((await svc.status())["claude-code"]).toMatchObject({
				active: null,
				previous: null,
			});
			expect(await snapshot(bin("claude-code", "1.0.0"))).toEqual(held);

			await releaseHolders();
			await svc.sweep();

			expect(children(bin("claude-code"))).toEqual([]);
		}, 30_000);

		it("a second remove clears what the first left once the agent has exited", async () => {
			const svc = service();
			archive("claude-code", "1.0.0", "tar", versionOne);
			await svc.install("claude-code", "1.0.0");
			await lockFile(bin("claude-code", "1.0.0", `claude${EXE}`));
			await refusal(svc.remove("claude-code"));

			await releaseHolders();
			await svc.remove("claude-code");

			expect(children(bin("claude-code"))).toEqual([]);
		}, 30_000);

		it("the prune after two updates leaves the running old version whole, and the sweep removes it once unlocked", async () => {
			const svc = service();
			await install(svc, "1.0.0");
			const held = await snapshot(bin("claude-code", "1.0.0"));
			await lockFile(bin("claude-code", "1.0.0", `claude${EXE}`));
			await install(svc, "2.0.0");

			await expect(install(svc, "3.0.0")).resolves.toBeUndefined();

			expect(await state("claude-code")).toEqual({
				active: "3.0.0",
				previous: "2.0.0",
			});
			expect(await snapshot(bin("claude-code", "1.0.0"))).toEqual(held);

			await releaseHolders();
			await svc.sweep();

			expect(children(bin("claude-code"))).toEqual([
				"2.0.0",
				"3.0.0",
				"state.json",
			]);
		}, 30_000);
	},
);
