// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What a staged agent copy must answer before it is activated (#1398).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qualifyAgent } from "./agent-install.service.js";

const spawned = vi.hoisted(() => ({ count: 0 }));
vi.mock("@prismalens/agent-host", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@prismalens/agent-host")>();
	return {
		...actual,
		probeAgent: (...args: Parameters<typeof actual.probeAgent>) => {
			spawned.count++;
			return actual.probeAgent(...args);
		},
	};
});

vi.setConfig({ testTimeout: 15_000 });

const SECRETS = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME"] as const;

/** Answers ACP `initialize` alone; argv is the report file and the protocol version. */
const FAKE = `
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [report, protocol, gate] = process.argv.slice(2);
writeFileSync(report + ".started", "");
const methods = [];
createInterface({ input: process.stdin }).on("line", async (line) => {
	const { id, method } = JSON.parse(line);
	methods.push(method);
	const { HOME, USERPROFILE, OPENAI_API_KEY, CODEX_API_KEY, CODEX_HOME, CODEX_PATH } = process.env;
	writeFileSync(report, JSON.stringify({ methods, HOME, USERPROFILE, OPENAI_API_KEY, CODEX_API_KEY, CODEX_HOME, CODEX_PATH }));
	const reply = method === "initialize"
		? { result: { protocolVersion: Number(protocol), agentCapabilities: {}, authMethods: [] } }
		: { error: { code: -32601, message: "Method not found" } };
	while (gate && !existsSync(gate)) await new Promise((done) => setTimeout(done, 20));
	process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\\n");
});
`;

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "agent-qualification-"));
	for (const key of SECRETS) vi.stubEnv(key, `inherited-${key}`);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true, maxRetries: 2 });
});

async function adapter(protocol: number, bundledVersion = "2.1.0") {
	const folder = join(dir, "dist", "adapters");
	await mkdir(folder, { recursive: true });
	const entry = join(folder, "codex-acp.mjs");
	await writeFile(entry, FAKE);
	await writeFile(
		join(folder, "bundled.json"),
		JSON.stringify({
			"@agentclientprotocol/codex-acp": {
				script: "codex-acp.mjs",
				version: bundledVersion,
			},
		}),
	);
	return {
		component: "codex-acp" as const,
		version: "2.1.0",
		entry,
		companion: join(dir, "codex"),
		pathDirs: [],
		env: {},
		args: [join(dir, "report.json"), String(protocol)],
	};
}

const CURSOR_BUILD = "2026.12.10-bbb5732";
const CURSOR_ARCHIVE =
	"https://downloads.cursor.com/lab/2026.12.10-bbb5732/linux/x64/agent-cli-package.tar.gz";

/** A native CLI that prints `printed` for --version and answers ACP `initialize`. */
async function nativeCli(
	component: "cursor" | "opencode",
	version: string,
	printed: string,
) {
	const entry = join(dir, "fake-agent");
	await writeFile(
		entry,
		`#!/usr/bin/env node
if (process.argv.includes("--version")) {
	process.stdout.write(${JSON.stringify(`${printed}\n`)});
} else {
	const methods = [];
	require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
		const { id, method } = JSON.parse(line);
		methods.push(method);
		require("node:fs").writeFileSync(${JSON.stringify(join(dir, "report.json"))}, JSON.stringify({ methods }));
		const reply = method === "initialize"
			? { result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }
			: { error: { code: -32601, message: "Method not found" } };
		process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\\n");
	});
}
`,
	);
	await chmod(entry, 0o755);
	return { component, version, entry, pathDirs: [], env: {} };
}

const report = async () =>
	JSON.parse(await readFile(join(dir, "report.json"), "utf8"));

describe("staged agent qualification", () => {
	it("reports the initialize facts contradicted by a managed adapter", async () => {
		const reportFacts = vi.fn();
		await qualifyAgent(await adapter(1), reportFacts);
		expect(reportFacts.mock.calls).toEqual([[
			["loadSession: registry true, agent false", "images: registry true, agent false",
			 "embeddedContext: registry true, agent false", "directories: registry true, agent false",
			"midTurn: registry has it, agent offers no steering"],
		]]);
	});

	it("passes a supported adapter on initialize alone, in a disposable HOME without inherited credentials", async () => {
		await expect(qualifyAgent(await adapter(1))).resolves.toBeUndefined();
		const seen = await report();
		expect(seen.methods).toEqual(["initialize"]);
		expect(seen.HOME).toEqual(expect.any(String));
		expect(seen.HOME).not.toBe(process.env.HOME);
		expect(seen.USERPROFILE).toBe(seen.HOME);
		expect(existsSync(seen.HOME)).toBe(false);
		expect(SECRETS.map((key) => seen[key])).toEqual([
			undefined,
			undefined,
			undefined,
		]);
	});

	it("runs a managed adapter with the companion it is given as CODEX_PATH", async () => {
		await qualifyAgent(await adapter(1));
		expect((await report()).CODEX_PATH).toBe(join(dir, "codex"));
	});

	it.skipIf(process.platform !== "win32")(
		"hands a managed adapter the .exe behind a .cmd companion, as a launch does",
		async () => {
			const exe = join(dir, "node_modules", "codex", "codex.exe");
			await mkdir(join(dir, "node_modules", "codex"), { recursive: true });
			await writeFile(exe, "");
			const shim = join(dir, "codex.cmd");
			await writeFile(shim, '@"%dp0%\\node_modules\\codex\\codex.exe" %*\r\n');
			await qualifyAgent({ ...(await adapter(1)), companion: shim });
			expect((await report()).CODEX_PATH).toBe(exe);
		},
	);

	// codex-acp 2.16 starts codex at launch; without CODEX_PATH it looks for an @openai/codex we never ship.
	it("refuses a managed adapter with no companion before starting it", async () => {
		const { companion: _, ...alone } = await adapter(1);
		spawned.count = 0;
		await expect(qualifyAgent(alone)).rejects.toMatchObject({ code: "unavailable" });
		expect(existsSync(join(dir, "report.json"))).toBe(false);
		expect(existsSync(join(dir, "report.json.started"))).toBe(false);
		expect(spawned.count).toBe(0);
	});

	it("refuses an adapter answering an unsupported protocol version", async () => {
		await expect(qualifyAgent(await adapter(99))).rejects.toMatchObject({
			code: "qualification",
		});
		expect((await report()).methods).toEqual(["initialize"]);
	});

	it("refuses an adapter whose bundled version is not the staged one", async () => {
		await expect(
			qualifyAgent(await adapter(1, "2.0.9")),
		).rejects.toMatchObject({ code: "version" });
	});

	it("refuses a native binary reporting another version", async () => {
		await expect(
			qualifyAgent({
				component: "opencode",
				version: "0.0.1",
				entry: process.execPath,
				pathDirs: [],
				env: {},
			}),
		).rejects.toMatchObject({
			code: "version",
			cause: {
				failure: "mismatch",
				expected: "0.0.1",
				actual: process.versions.node,
			},
		});
	});

	it("accepts the Cursor build its archive URL names, then asks it to initialize", async () => {
		const staged = await nativeCli("cursor", "2026.12.10", CURSOR_BUILD);
		await expect(
			qualifyAgent({ ...staged, archiveUrl: CURSOR_ARCHIVE }),
		).resolves.toBeUndefined();
		expect((await report()).methods).toEqual(["initialize"]);
	});

	it.each([
		["another hash", CURSOR_ARCHIVE, "2026.12.10-aaa1111"],
		["another date", CURSOR_ARCHIVE, "2026.12.11-bbb5732"],
		[
			"a date other than the staged version, though its URL names it",
			CURSOR_ARCHIVE.replace("2026.12.10", "2026.12.11"),
			"2026.12.11-bbb5732",
		],
		["a longer suffix", CURSOR_ARCHIVE, `${CURSOR_BUILD}-beta`],
		["no archive URL", undefined, CURSOR_BUILD],
		[
			"an archive URL on another host",
			CURSOR_ARCHIVE.replace("downloads.cursor.com", "downloads.example.com"),
			CURSOR_BUILD,
		],
	])("refuses a Cursor build with %s", async (_name, archiveUrl, printed) => {
		const staged = await nativeCli("cursor", "2026.12.10", printed);
		await expect(
			qualifyAgent({ ...staged, archiveUrl }),
		).rejects.toMatchObject({ code: "version" });
		expect(existsSync(join(dir, "report.json"))).toBe(false);
	});

	it.each([undefined, "https://example.com/1.2.3-beta.1/opencode.tar.gz"])("refuses another agent's prerelease with archive URL %s", async (archiveUrl) => {
		const staged = await nativeCli("opencode", "1.2.3", "1.2.3-beta.1");
		await expect(
			qualifyAgent({
				...staged,
				archiveUrl,
			}),
		).rejects.toMatchObject({ code: "version" });
		expect(existsSync(join(dir, "report.json"))).toBe(false);
	});

	// Windows only: hosted runners have taken up to 42 s to answer --version.
	it.skipIf(process.platform !== "win32")(
		"waits for a .cmd that reports its version after 5.5 seconds",
		async () => {
			const entry = join(dir, "slow-agent.cmd");
			await writeFile(
				entry,
				`@"${process.execPath}" -e "setTimeout(() => console.log('1.2.3'), 5500)"\r\n`,
			);
			await expect(
				qualifyAgent({
					component: "opencode",
					version: "0.0.1",
					entry,
					pathDirs: [],
					env: {},
				}),
			).rejects.toMatchObject({
				code: "version",
				cause: { failure: "mismatch", expected: "0.0.1", actual: "1.2.3" },
			});
		},
	);
});

/**
 * Runs qualification while a process outside the adapter's tree sits in its
 * disposable HOME, which on Windows makes removing that folder fail.
 */
async function qualifyWithLockedHome(protocol: number) {
	const staged = await adapter(protocol);
	const gate = join(dir, "locked");
	staged.args.push(gate);
	const outcome = qualifyAgent(staged).then(
		() => undefined,
		(error: unknown) => error,
	);
	const home: string = await vi.waitFor(async () => (await report()).HOME, {
		timeout: 8000,
	});
	const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		cwd: home,
		stdio: "ignore",
	});
	try {
		await once(holder, "spawn");
		await writeFile(gate, "");
		const error = await outcome;
		// The lock held: without this the test proves nothing about cleanup failing.
		expect(existsSync(home)).toBe(true);
		return error;
	} finally {
		const closed = once(holder, "close");
		holder.kill();
		await closed;
		await rm(home, { recursive: true, force: true, maxRetries: 5 });
	}
}

// Windows only: elsewhere a process's working directory does not block removal.
describe.skipIf(process.platform !== "win32")(
	"staged agent qualification when the disposable HOME cannot be removed",
	() => {
		it("still passes a supported adapter", async () => {
			expect(await qualifyWithLockedHome(1)).toBeUndefined();
		});

		it("still reports the qualification refusal, not the cleanup error", async () => {
			expect(await qualifyWithLockedHome(99)).toMatchObject({
				code: "qualification",
			});
		});
	},
);
