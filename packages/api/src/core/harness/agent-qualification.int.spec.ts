// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What a staged agent copy must answer before it is activated (#1398).
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qualifyAgent } from "./agent-install.service.js";

vi.setConfig({ testTimeout: 15_000 });

const SECRETS = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME"] as const;

/** Answers ACP `initialize` alone; argv is the report file and the protocol version. */
const FAKE = `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [report, protocol] = process.argv.slice(2);
const methods = [];
createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method } = JSON.parse(line);
	methods.push(method);
	const { HOME, USERPROFILE, OPENAI_API_KEY, CODEX_API_KEY, CODEX_HOME } = process.env;
	writeFileSync(report, JSON.stringify({ methods, HOME, USERPROFILE, OPENAI_API_KEY, CODEX_API_KEY, CODEX_HOME }));
	const reply = method === "initialize"
		? { result: { protocolVersion: Number(protocol), agentCapabilities: {}, authMethods: [] } }
		: { error: { code: -32601, message: "Method not found" } };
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
		pathDirs: [],
		env: {},
		args: [join(dir, "report.json"), String(protocol)],
	};
}

const report = async () =>
	JSON.parse(await readFile(join(dir, "report.json"), "utf8"));

describe("staged agent qualification", () => {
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
		).rejects.toMatchObject({ code: "version" });
	});
});
