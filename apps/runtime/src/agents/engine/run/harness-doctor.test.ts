// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { homeTree } from "../../../host/config/index.js";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
	claudeProbeIsolation,
	codexProbeIsolation,
	opencodeProbeIsolation,
} from "@prismalens/agent-host";
import { HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { harnessLaunch } from "../../../host/config/harness-selection.js";
import { prismalensLaunchPolicy } from "../launch/policy.js";
import {
	answeredDetail,
	CheckNotIsolatedError,
	classify,
	fastModelOf,
	probeHarness,
	sweepStaleRunDirs,
	versionOf,
} from "./harness-doctor.js";
import { samePath, stubPathAdapter } from "./__fixtures__/path-adapter.js";

// This file's own os.tmpdir(), so another file's check in flight can't show up in it.
const TMP_VARS = ["TMPDIR", "TEMP", "TMP"] as const;
const savedTmp = TMP_VARS.map((k) => process.env[k]);
const ownTmp = mkdtempSync(join(tmpdir(), "engine-doctor-tmp-"));
for (const k of TMP_VARS) process.env[k] = ownTmp;
const doctorDirs = () => readdirSync(ownTmp).filter((n) => n.startsWith("pl-doctor-"));

afterEach(() => {
	expect(readdirSync(homeTree.tmp()).filter((n) => n.startsWith("pl-doctor-"))).toEqual([]);
	vi.unstubAllEnvs();
	expect(doctorDirs()).toEqual([]);
});

afterAll(() => {
	TMP_VARS.forEach((k, i) => {
		const v = savedTmp[i];
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	});
	rmSync(ownTmp, { recursive: true, force: true });
});

const FAKE = join(
	dirname(fileURLToPath(import.meta.url)),
	"__fixtures__",
	"fake-acp-harness.mjs",
);

function descriptor(mode: string, binary = process.execPath) {
	return {
		binary,
		acpArgs: () => [FAKE],
		acpEnv: () => ({ FAKE_ACP_MODE: mode }),
		configFiles: () => ({}),
	};
}

describe("probeHarness", () => {
	it('says "answers ACP", never "ready", after initialize + session/new', async () => {
		const result = await probeHarness("opencode", {
			descriptor: descriptor("ok"),
		});
		expect(result).toEqual({
			id: "opencode",
			outcome: "answers-acp",
			detail: "answers ACP, fake 0",
			hard: false,
			version: "0",
			companionVersion: null,
			// What it reported of itself, for the picker (R4.2, R4.3): nothing here.
			models: [],
			servedModel: null,
			effort: null,
			modes: null,
			efforts: null,
			images: false,
			mcpHttp: false,
			sandbox: { "agent-default": { state: "none", reason: "OpenCode has no sandbox" } },
		});
		expect(result.detail).not.toMatch(/ready/i);
	});

	it("records whether the agent takes HTTP MCP servers, from its initialize answer (#1180 §3.3)", async () => {
		const result = await probeHarness("opencode", {
			descriptor: { ...descriptor("ok"), acpEnv: () => ({ FAKE_ACP_MODE: "ok", FAKE_MCP_HTTP: "1" }) },
		});
		expect(result.mcpHttp).toBe(true);
	});

	describe("sign-in pushed on _auth/status_update (#831)", () => {
		const withAuth = (env: Record<string, string>) => ({
			...descriptor("ok"),
			acpEnv: () => ({ FAKE_ACP_MODE: "ok", ...env }),
		});

		it("reports signed out when the push says kind none, even after session/new", async () => {
			const result = await probeHarness("claude-code", {
				descriptor: withAuth({ FAKE_AUTH_STATUS: "none", FAKE_AUTH_DELAY_MS: "300" }),
				sandbox: async () => ({}),
			});
			expect(result.outcome).toBe("answers-acp");
			expect(result.signedOut).toBe(true);
		});

		it("reports signed in for any other kind", async () => {
			const result = await probeHarness("claude-code", {
				descriptor: withAuth({ FAKE_AUTH_STATUS: "account" }),
				sandbox: async () => ({}),
			});
			expect(result.signedOut).toBe(false);
		});

		it("says nothing when the agent advertises the extension but pushes nothing in time", async () => {
			const result = await probeHarness("claude-code", {
				descriptor: withAuth({ FAKE_AUTH_STATUS: "silent" }),
				sandbox: async () => ({}),
				authWaitMs: 100,
			});
			expect(result.outcome).toBe("answers-acp");
			expect(result).not.toHaveProperty("signedOut");
		});
	});

	it("checks the sandbox once per offered mode, with the run's env (#673 w51)", async () => {
		const calls: { harness: string; modes: readonly string[]; env?: NodeJS.ProcessEnv }[] = [];
		const result = await probeHarness("codex", {
			descriptor: {
				...descriptor("ok"),
				acpEnv: () => ({ FAKE_ACP_MODE: "ok", FAKE_MODES: "read-only,agent-full-access" }),
			},
			sandbox: async (harness, modes, opts) => {
				calls.push({ harness, modes, env: opts?.env });
				return { "read-only": { state: "enforced", reason: "refused" } };
			},
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ harness: "codex", modes: ["read-only", "agent-full-access"] });
		expect(calls[0]?.env?.FAKE_ACP_MODE).toBe("ok");
		expect(result.sandbox).toEqual({ "read-only": { state: "enforced", reason: "refused" } });
	});

	it("reports the legacy models list, and a model config option over it", async () => {
		const legacy = JSON.stringify({
			currentModelId: "lab/a",
			availableModels: [{ modelId: "lab/a", name: "Lab A" }],
		});
		const read = (env: Record<string, string>) =>
			probeHarness("opencode", {
				descriptor: {
					...descriptor("ok"),
					acpEnv: () => ({ FAKE_ACP_MODE: "ok", FAKE_LEGACY_MODELS: legacy, ...env }),
				},
			});
		const only = await read({});
		expect([only.models, only.servedModel]).toEqual([[{ id: "lab/a", name: "Lab A" }], "lab/a"]);
		const both = await read({ FAKE_MODELS: "new/b" });
		expect([both.models?.map((m) => m.id), both.servedModel]).toEqual([["new/b"], "new/b"]);
	});

	it("reports an agent that answered with no models as an empty list, not an unread one", async () => {
		const result = await probeHarness("opencode", { descriptor: descriptor("ok") });
		expect([result.outcome, result.models]).toEqual(["answers-acp", []]);
	});

	it("lists the agent's own modes and effort levels by name (#673 w21)", async () => {
		const result = await probeHarness("opencode", {
			descriptor: {
				...descriptor("ok"),
				acpEnv: () => ({ FAKE_ACP_MODE: "ok", FAKE_MODES: "default=Manual,plan=Plan", FAKE_EFFORTS: "low,high" }),
			},
		});
		expect(result.modes).toEqual([
			{ id: "default", name: "Manual" },
			{ id: "plan", name: "Plan" },
		]);
		expect(result.efforts).toEqual([
			{ id: "low", name: "low", default: true },
			{ id: "high", name: "high", default: false },
		]);
	});

	it('says "sign in needed" with the auth method names on ACP -32000', async () => {
		const result = await probeHarness("opencode", {
			descriptor: descriptor("auth-required"),
		});
		expect(result).toEqual({
			id: "opencode",
			outcome: "sign-in-needed",
			detail: "sign in needed (Log in with Fake)",
			hard: false,
			// `initialize` answered before `session/new` asked for the sign-in: the version stays.
			version: "0",
			signInMethods: ["Log in with Fake"],
		});
	});

	it("reads the companion CLI's version when the agent needs a sign-in (w8-8)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-companion-"));
		try {
			if (process.platform === "win32")
				writeFileSync(join(dir, "fake-cli.cmd"), "@echo fake-cli 0.162.1\r\n");
			else {
				const cli = join(dir, "fake-cli");
				writeFileSync(cli, '#!/bin/sh\necho "fake-cli 0.162.1"\n');
				chmodSync(cli, 0o755);
			}
			vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH ?? ""}`);
			const result = await probeHarness("codex", {
				descriptor: {
					...descriptor("auth-required"),
					companionBinary: "fake-cli",
					acpEnv: ({ companionPath }) => ({
						FAKE_ACP_MODE: "auth-required",
						...(companionPath ? { CODEX_PATH: companionPath } : {}),
					}),
				},
			});
			expect(result).toMatchObject({
				outcome: "sign-in-needed",
				companionVersion: "0.162.1",
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("maps Codex missing-key start error to sign in needed (API Key, ChatGPT)", () => {
		const probed = {
			outcome: "failed-to-start" as const,
			detail:
				'Internal error: CODEX_API_KEY or OPENAI_API_KEY is not set — {"envVars":["CODEX_API_KEY","OPENAI_API_KEY"]}',
			authMethods: [],
		};
		expect(classify(probed)).toEqual({
			outcome: "sign-in-needed",
			detail: "sign in needed (API Key, ChatGPT)",
			signInMethods: ["API Key", "ChatGPT"],
		});
	});

	it('says "no answer in Ns" when the harness never answers the handshake', async () => {
		const result = await probeHarness("opencode", {
			descriptor: descriptor("hang"),
			budgets: { initialize: 300 },
		});
		expect(result).toEqual({
			id: "opencode",
			outcome: "no-answer",
			detail: "initialize: no answer in 1s",
			hard: false,
		});
	});

	it('says "failed to start" when the binary cannot be spawned', async () => {
		const result = await probeHarness("opencode", {
			descriptor: descriptor("ok", "/nonexistent/pl-harness-binary"),
		});
		expect(result.outcome).toBe("failed-to-start");
		// ENOENT from spawn; cross-spawn's cmd.exe says so in its own words on Windows.
		expect(result.detail).toMatch(/^failed to start: .*(ENOENT|cannot find the path)/);
	});

	it('says "failed to start" with the stderr tail when the harness exits before answering', async () => {
		const result = await probeHarness("opencode", {
			descriptor: descriptor("unauthenticated"),
		});
		expect(result.outcome).toBe("failed-to-start");
		expect(result.detail).toMatch(/^failed to start: .*not logged in/);
		expect(result.detail).not.toMatch(/\n/);
	});

	it("hands the harness the env a run would get: the user's minus PrismaLens's own, or named ones in strict mode (#817)", async () => {
		vi.stubEnv("AWS_SECRET_ACCESS_KEY", "planted-aws");
		vi.stubEnv("ANTHROPIC_API_KEY", "planted-anthropic");
		vi.stubEnv("PRISMALENS_ENCRYPTION_KEY", "planted-pl");
		const probe = (strict: boolean) =>
			probeHarness("claude-code", {
				descriptor: {
					...descriptor("print-env"),
					acpEnv: () => ({
						FAKE_ACP_MODE: "print-env",
						FAKE_ENV_PROBE:
							"AWS_SECRET_ACCESS_KEY,ANTHROPIC_API_KEY,PRISMALENS_ENCRYPTION_KEY",
					}),
				},
				policy: prismalensLaunchPolicy({ strict }),
			});
		const inherit = await probe(false);
		expect(inherit.detail).toMatch(/AWS_SECRET_ACCESS_KEY=set/);
		expect(inherit.detail).toMatch(/ANTHROPIC_API_KEY=set/);
		expect(inherit.detail).toMatch(/PRISMALENS_ENCRYPTION_KEY=unset/);
		const strict = await probe(true);
		expect(strict.detail).toMatch(/AWS_SECRET_ACCESS_KEY=unset/);
		expect(strict.detail).toMatch(/ANTHROPIC_API_KEY=set/);
		expect(strict.detail).toMatch(/PRISMALENS_ENCRYPTION_KEY=unset/);
	});

	it("gives session/new its own budget after initialize, and names the step that went silent (#1013)", async () => {
		const result = await probeHarness("opencode", {
			descriptor: {
				...descriptor("slow-init"),
				acpEnv: () => ({ FAKE_ACP_MODE: "slow-init", FAKE_INIT_DELAY_MS: "300" }),
			},
			budgets: { initialize: 2_000, session: 400 },
		});
		expect(result).toMatchObject({ outcome: "no-answer", detail: "session/new: no answer in 1s" });
	});

	it("maps a missing provider key to sign-in needed, and an unknown flag to failed to start (#1013)", async () => {
		const exits = (stderr: string) =>
			probeHarness("opencode", {
				descriptor: {
					...descriptor("exit-stderr"),
					acpEnv: () => ({ FAKE_ACP_MODE: "exit-stderr", FAKE_STDERR: stderr }),
				},
			});
		expect((await exits("Error: OPENAI_API_KEY is not set")).outcome).toBe("sign-in-needed");
		expect(await exits("ERROR Unrecognized flag: --cwd in command opencode acp")).toMatchObject({
			outcome: "failed-to-start",
			detail: expect.stringContaining("Unrecognized flag"),
		});
	});

	it("leaves no run folder behind, and sweeps ones over a day old (#1013)", () => {
		expect(doctorDirs()).toEqual([]);
		const stale = join(ownTmp, "pl-doctor-stale");
		const fresh = join(ownTmp, "pl-doctor-fresh");
		mkdirSync(stale);
		mkdirSync(fresh);
		const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
		utimesSync(stale, twoDaysAgo, twoDaysAgo);
		sweepStaleRunDirs(ownTmp);
		expect(doctorDirs()).toEqual(["pl-doctor-fresh"]);
		rmSync(fresh, { recursive: true });
	});

	it("reads a run folder's age off its name, so a clock running ahead never sweeps another process's live one (#1154)", () => {
		const DAY = 24 * 60 * 60 * 1000;
		const real = Date.now();
		const ahead = real + 40 * DAY;
		// Made a second ago by a process whose clock reads 40 days ahead; its mtime is the file system's, 40 days behind.
		const live = `pl-doctor-${ahead - 1000}-live`;
		const old = `pl-doctor-${real - 2 * DAY}-old`;
		mkdirSync(join(ownTmp, live));
		mkdirSync(join(ownTmp, old));
		sweepStaleRunDirs(ownTmp, ahead);
		expect(doctorDirs()).toEqual([live]);
		rmSync(join(ownTmp, live), { recursive: true });
	});

	it("names the folder a probe makes with its own clock, so a sweep ahead of the file system keeps it (#1154)", async () => {
		const ahead = Date.now() + 40 * 24 * 60 * 60 * 1000;
		vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
		vi.setSystemTime(ahead);
		let during: string[] = [];
		try {
			await probeHarness("opencode", {
				descriptor: {
					...descriptor("ok"),
					// Runs while the probe's folder exists: sweep it with the clock the probe stamped it by.
					acpEnv: () => {
						sweepStaleRunDirs(homeTree.tmp(), Date.now());
						during = readdirSync(homeTree.tmp()).filter((n) => n.startsWith("pl-doctor-"));
						return { FAKE_ACP_MODE: "ok" };
					},
				},
			});
		} finally {
			vi.useRealTimers();
		}
		expect(during).toHaveLength(1);
		expect(during[0]).toMatch(new RegExp(`^pl-doctor-${ahead}-`));
	});
});

describe("answeredDetail", () => {
	it("names the shipped adapter when the run went through it (#831 w6-3)", () => {
		expect(
			answeredDetail("codex", { name: "codex-acp", version: "1.13.1" }, true),
		).toBe("answers ACP through the adapter PrismaLens ships, codex-acp 1.13.1");
		expect(
			answeredDetail("opencode", { name: "opencode", version: "1.18.30" }, false),
		).toBe("answers ACP, opencode 1.18.30");
		expect(answeredDetail("opencode", {}, false)).toBe("answers ACP");
	});
});

describe("versionOf", () => {
	it("Given an executable script, When versionOf runs, Then it returns 1.2.3 for a script printing 'tool 1.2.3 (x)' and null for one that exits 1", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-version-test-"));
		const scriptOk = join(dir, "tool-ok.sh");
		const scriptFail = join(dir, "tool-fail.sh");
		try {
			writeFileSync(scriptOk, '#!/bin/sh\necho "tool 1.2.3 (x)"\n');
			chmodSync(scriptOk, 0o755);
			writeFileSync(scriptFail, "#!/bin/sh\nexit 1\n");
			chmodSync(scriptFail, 0o755);

			expect(await versionOf(scriptOk)).toBe("1.2.3");
			expect(await versionOf(scriptFail)).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("versionOf on Windows (#902)", () => {
	it.runIf(process.platform === "win32")(
		"resolves version for tool.cmd including in paths with spaces",
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "pl-version-test-"));
			const spaceDir = mkdtempSync(join(tmpdir(), "pl version space-"));
			try {
				const toolCmd = join(dir, "tool.cmd");
				writeFileSync(toolCmd, "@echo tool 4.5.6 (x)\r\n");
				expect(await versionOf(toolCmd)).toBe("4.5.6");

				const spaceCmd = join(spaceDir, "tool.cmd");
				writeFileSync(spaceCmd, "@echo tool 4.5.6 (x)\r\n");
				expect(await versionOf(spaceCmd)).toBe("4.5.6");
			} finally {
				rmSync(dir, { recursive: true, force: true });
				rmSync(spaceDir, { recursive: true, force: true });
			}
		},
	);

	it.runIf(process.platform === "win32")(
		"emits no DEP0190 warning when executing a .cmd",
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "pl-version-warning-"));
			const toolCmd = join(dir, "tool.cmd");
			writeFileSync(toolCmd, "@echo tool 4.5.6 (x)\r\n");
			const warnings: (Error & { code?: string })[] = [];
			const onWarning = (w: Error & { code?: string }) => warnings.push(w);
			process.on("warning", onWarning);
			try {
				await versionOf(toolCmd);
				await new Promise((resolve) => setImmediate(resolve));
				expect(warnings.filter((w) => w.code === "DEP0190")).toHaveLength(0);
			} finally {
				process.removeListener("warning", onWarning);
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);
});

describe("fastModelOf (#1180)", () => {
	const model = {
		id: "model",
		category: "model",
		type: "select",
		currentValue: "opus",
		options: [],
	};
	// The select claude-agent-acp sends a client that advertises no boolean options.
	const fast = {
		id: "fast",
		name: "Fast mode",
		type: "select",
		currentValue: "off",
		options: [
			{ value: "off", name: "Off" },
			{ value: "on", name: "On" },
		],
	};
	const claude = HARNESS_REGISTRY["claude-code"];

	it("names the current model only when the session lists the agent's Fast option", () => {
		expect(fastModelOf([model, fast], claude)).toBe("opus");
		expect(
			fastModelOf([model, { id: "effort", type: "select" }], claude),
		).toBeUndefined();
		expect(fastModelOf(null, claude)).toBeUndefined();
	});

	it("reads no Fast mode into another agent's option of the same id", () => {
		expect(
			fastModelOf([model, fast], HARNESS_REGISTRY.opencode),
		).toBeUndefined();
	});
});

describe("probeHarness's list of signed-in providers", () => {
	/** OpenCode's row, with a CLI that answers its logins and records how each command was asked. */
	const listed = async (version: string) => {
		const dir = mkdtempSync(join(tmpdir(), "auth-list-"));
		const calls = join(dir, "calls.txt");
		const cli = join(dir, "cli.cjs");
		writeFileSync(calls, "");
		writeFileSync(
			cli,
			`const args = process.argv.slice(1).map((a) => require("node:path").basename(a));
if (args[0] === "auth") {
	require("node:fs").appendFileSync(${JSON.stringify(calls)}, args.join(" ") + "\\n");
	console.log("Google        Google                      stored");
	process.exit(0);
}
`,
		);
		try {
			const result = await probeHarness("opencode", {
				descriptor: {
					...descriptor("ok"),
					acpEnv: () => ({
						FAKE_ACP_MODE: "ok",
						FAKE_VERSION: version,
						NODE_OPTIONS: `--require ${JSON.stringify(cli.replaceAll("\\", "/"))}`,
					}),
					providerAuth: HARNESS_REGISTRY.opencode.providerAuth,
				},
				sandbox: async () => ({}),
			});
			expect(result.outcome).toBe("answers-acp");
			return {
				providers: result.providers,
				calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
			};
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};

	it.each(["2.0.0", "2.6.6"])(
		"asks OpenCode %s on a server of its own, never the person's shared service",
		async (version) => {
			expect(await listed(version)).toEqual({
				providers: ["Google"],
				calls: ["auth list --standalone"],
			});
		},
	);

	it("asks OpenCode 1.19.6, which has no such flag, as before", async () => {
		expect(await listed("1.19.6")).toEqual({
			providers: ["Google"],
			calls: ["auth list"],
		});
	});

	it("asks nothing when OpenCode's version can't be read", async () => {
		expect(await listed("unknown")).toEqual({ providers: null, calls: [] });
	});
});

describe("probeHarness isolation (#1180 R1)", () => {
	const recorded = (dir: string) =>
		JSON.parse(readFileSync(join(dir, "record.json"), "utf8")) as {
			meta: unknown;
			env: Record<string, string | null>;
			workspace: string[];
		};
	const recording = (dir: string, keys: string) => ({
		...descriptor("ok"),
		acpEnv: () => ({
			FAKE_ACP_MODE: "ok",
			FAKE_RECORD: join(dir, "record.json"),
			FAKE_RECORD_ENV: keys,
		}),
	});
	const dirs: string[] = [];
	const scratch = () => {
		const d = mkdtempSync(join(tmpdir(), "iso-rec-"));
		dirs.push(d);
		return d;
	};
	afterAll(() => {
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	it("sends Claude Code's check options in _meta, connectors off in env, in the workspace the seed filled", async () => {
		const dir = scratch();
		const result = await probeHarness("claude-code", {
			descriptor: recording(dir, "ENABLE_CLAUDEAI_MCP_SERVERS"),
			sandbox: async () => ({}),
			authWaitMs: 0,
			probeIsolation: claudeProbeIsolation,
			seedWorkspace: (cwd) => writeFileSync(join(cwd, ".mcp.json"), "{}"),
		});
		expect(result.outcome).toBe("answers-acp");
		const seen = recorded(dir);
		expect(seen.meta).toEqual({
			claudeCode: {
				options: { strictMcpConfig: true, settings: { disableAllHooks: true } },
			},
		});
		expect(seen.env).toEqual({ ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
		expect(seen.workspace).toEqual([".mcp.json"]);
	});

	it("sends Codex its hooks, plugins and each named MCP server off in CODEX_CONFIG", async () => {
		const dir = scratch();
		await probeHarness("codex", {
			descriptor: recording(dir, "CODEX_CONFIG"),
			sandbox: async () => ({}),
			probeIsolation: codexProbeIsolation,
			mcp: ["docs"],
		});
		expect(JSON.parse(recorded(dir).env.CODEX_CONFIG as string)).toEqual({
			features: { hooks: false, plugins: false },
			mcp_servers: { docs: { enabled: false } },
		});
	});

	it("turns off by name each MCP server found in the user's Codex config when the caller names none", async () => {
		const dir = scratch();
		const codexHome = join(scratch(), "codex-home");
		mkdirSync(codexHome);
		writeFileSync(
			join(codexHome, "config.toml"),
			'[mcp_servers.docs]\ncommand = "docs-mcp"\n\n[mcp_servers."team db"]\nurl = "https://db.example/mcp"\n',
		);
		await probeHarness("codex", {
			descriptor: recording(dir, "CODEX_CONFIG"),
			sandbox: async () => ({}),
			probeIsolation: codexProbeIsolation,
			env: { CODEX_HOME: codexHome },
		});
		expect(JSON.parse(recorded(dir).env.CODEX_CONFIG as string)).toEqual({
			features: { hooks: false, plugins: false },
			mcp_servers: { docs: { enabled: false }, "team db": { enabled: false } },
		});
	});

	it("also turns off an MCP server defined only in the stored CODEX_CONFIG, keeping its own fields", async () => {
		const dir = scratch();
		const codexHome = join(scratch(), "codex-home");
		mkdirSync(codexHome);
		await probeHarness("codex", {
			descriptor: recording(dir, "CODEX_CONFIG"),
			sandbox: async () => ({}),
			probeIsolation: codexProbeIsolation,
			env: { CODEX_HOME: codexHome, CODEX_CONFIG: JSON.stringify({ mcp_servers: { inline: { command: "x" } } }) },
		});
		expect(JSON.parse(recorded(dir).env.CODEX_CONFIG as string)).toEqual({
			features: { hooks: false, plugins: false },
			mcp_servers: { inline: { command: "x", enabled: false } },
		});
	});

	it("with requireIsolation, a row with no isolation starts nothing and throws", async () => {
		const dir = scratch();
		await expect(
			probeHarness("cursor", {
				descriptor: recording(dir, ""),
				requireIsolation: true,
				probeIsolation: null,
			}),
		).rejects.toEqual(new CheckNotIsolatedError("cursor", "no safe check"));
		expect(readdirSync(dir)).toEqual([]);
	});

	it("an isolation that cannot hold this time throws under requireIsolation, and a person's Check launches as a run would", async () => {
		const dir = scratch();
		await expect(
			probeHarness("opencode", {
				descriptor: recording(dir, "OPENCODE_PURE"),
				requireIsolation: true,
				probeIsolation: opencodeProbeIsolation,
			}),
			// The recording fake is node, so the version read is node's.
		).rejects.toEqual(new CheckNotIsolatedError("opencode", `OpenCode ${process.versions.node} has no switch for its plugins`));
		expect(readdirSync(dir)).toEqual([]);
		const result = await probeHarness("opencode", {
			descriptor: recording(dir, "OPENCODE_PURE"),
			probeIsolation: opencodeProbeIsolation,
		});
		expect(result.outcome).toBe("answers-acp");
		expect(recorded(dir)).toMatchObject({ meta: null, env: { OPENCODE_PURE: null } });
	});
});

describe("probeHarness of a refused adapter on PATH (#1489)", () => {
	it("probes a managed launch while a protocol-2 adapter on PATH goes unused", async () => {
		const { dir } = stubPathAdapter("claude-agent-acp", "claude");
		try {
			const result = await probeHarness("claude-code", {
				launch: {
					source: "managed",
					version: "1.2.3",
					adapter: { source: "managed", version: "2.0.0" },
					command: process.execPath,
					args: [FAKE],
					env: { FAKE_ACP_MODE: "ok" },
					shipped: true,
				},
				sandbox: async () => ({}),
				authWaitMs: 0,
			});
			expect(result.outcome).toBe("answers-acp");
			expect(result.version).toBe("0");
			expect(result).not.toHaveProperty("adapterPath");
		} finally {
			vi.unstubAllEnvs();
			rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		}
	});

	it.each([
		["claude-code", "claude-agent-acp", "claude"],
		["codex", "codex-acp", "codex"],
	] as const)("%s reports the adapter file it started", async (id, bin, cli) => {
		const { dir, adapter } = stubPathAdapter(bin, cli);
		try {
			const result = await probeHarness(id, {
				launch: {
					source: "own",
					version: null,
					adapter: { source: "own", version: null },
					command: adapter,
					args: [],
					env: {},
					shipped: false,
				},
			});
			expect.soft(result.outcome).toBe("failed-to-start");
			expect.soft(result.version).toBe("9.8.7");
			expect(samePath(result.adapterPath)).toBe(samePath(adapter));
		} finally {
			vi.unstubAllEnvs();
			rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		}
	});
});

describe("probeHarness of a managed Codex copy", () => {
	it("hands the sandbox check the selected Codex as companionPath", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-managed-"));
		const entry = join(dir, "codex.exe");
		const launch = harnessLaunch(HARNESS_REGISTRY.codex, {
			copies: { codex: { entry, version: "1.2.3", args: [], pathDirs: [] } },
			source: "managed",
			shippedAdapter: () => FAKE,
		});
		const asked: (string | undefined)[] = [];
		try {
			if (!launch) throw new Error("no launch selected");
			vi.stubEnv("FAKE_ACP_MODE", "ok");
			vi.stubEnv("FAKE_MODES", "read-only,agent-full-access");
			const result = await probeHarness("codex", {
				launch,
				sandbox: async (_h, _m, options) => {
					asked.push((options as { companionPath?: string } | undefined)?.companionPath);
					return {};
				},
				authWaitMs: 0,
			});
			expect(result.outcome).toBe("answers-acp");
			expect(asked).toEqual([entry]);
		} finally {
			// The sweep in afterEach reads os.tmpdir(), this file's own.
			rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		}
	});
});

describe("probeHarness reading one model's options", () => {
	const dirs: string[] = [];
	afterAll(() => {
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const TWO_MODELS = {
		FAKE_MODELS: "lab/a,lab/b",
		FAKE_MODEL_EFFORTS: JSON.stringify({ "lab/a": ["low", "high"], "lab/b": ["minimal", "max"] }),
	};
	const effort = (value: string, levels: string[]) => ({
		id: "reasoning_effort",
		name: "Effort",
		category: "thought_level",
		type: "select",
		value,
		choices: levels.map((v) => ({ id: v, name: v })),
	});
	const A = effort("low", ["low", "high"]);
	const B = effort("minimal", ["minimal", "max"]);

	/** Probes a fake agent and reads back every method it received. */
	async function read(
		model: string,
		env: Record<string, string>,
		opts: { session?: number; row?: object } = {},
	) {
		const dir = mkdtempSync(join(tmpdir(), "pl-options-"));
		dirs.push(dir);
		const log = join(dir, "methods.jsonl");
		const result = await probeHarness("opencode", {
			descriptor: {
				...descriptor("ok"),
				...opts.row,
				acpEnv: () => ({ FAKE_ACP_MODE: "ok", FAKE_RECORD_METHODS: log, ...env }),
			},
			model,
			...(opts.session ? { budgets: { session: opts.session } } : {}),
		});
		const wire = readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
		return { result, wire, methods: wire.map((m) => m.method) };
	}

	const SWITCHED = ["initialize", "session/new", "session/set_config_option"];

	it("switches to the asked model, reads its options, switches back and sends no prompt, leaving the agent's own model in the result", async () => {
		const { result, wire, methods } = await read("lab/b", TWO_MODELS);
		expect(methods).toEqual([...SWITCHED, "session/set_config_option"]);
		expect(wire.slice(2).map((m) => m.params)).toStrictEqual([
			{ sessionId: "s1", configId: "model", value: "lab/b" },
			{ sessionId: "s1", configId: "model", value: "lab/a" },
		]);
		expect(result.modelOptions).toEqual({
			"lab/a": { options: [A] },
			"lab/b": { options: [B] },
		});
		expect(result.modelCheck).toEqual({ model: "lab/b", outcome: "read" });
		expect([result.outcome, result.servedModel]).toEqual(["answers-acp", "lab/a"]);
		expect(result.efforts).toEqual([
			{ id: "low", name: "low", default: true },
			{ id: "high", name: "high", default: false },
		]);
		expect(result.effort).toEqual({
			id: "reasoning_effort",
			name: "Effort",
			values: ["low", "high"],
			default: "low",
			levels: [
				{ id: "low", name: "low" },
				{ id: "high", name: "high" },
			],
		});
	});

	it("declares boolean config options in initialize and reports an on/off option with its boolean value", async () => {
		const { result, wire } = await read("lab/a", { FAKE_MODELS: "lab/a", FAKE_BOOLEAN_OPTION: "fast" });
		expect(wire[0]?.params.clientCapabilities).toHaveProperty("session.configOptions.boolean", {});
		expect(result.modelOptions).toEqual({
			"lab/a": { options: [{ id: "fast", name: "fast", type: "boolean", value: false }] },
		});
	});

	it("flattens grouped choices, keeps mode and unknown categories, and leaves out the model option and unknown types", async () => {
		const extra = [
			{
				id: "region",
				name: "Region",
				description: "Where it runs",
				category: "lab_region",
				type: "select",
				currentValue: "eu",
				options: [
					{ group: "west", name: "West", options: [{ value: "eu", name: "EU", description: "Europe" }] },
					{ group: "east", name: "East", options: [{ value: "ap", name: "AP" }] },
				],
			},
			{ id: "temperature", name: "Temperature", type: "slider", currentValue: 1 },
			{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "ask", options: [{ value: "ask", name: "Ask" }] },
		];
		const { result } = await read("lab/a", { FAKE_MODELS: "lab/a", FAKE_EXTRA_OPTIONS: JSON.stringify(extra) });
		expect(result.modelOptions).toEqual({
			"lab/a": {
				options: [
					{
						id: "region",
						name: "Region",
						description: "Where it runs",
						category: "lab_region",
						type: "select",
						value: "eu",
						choices: [
							{ id: "eu", name: "EU", description: "Europe" },
							{ id: "ap", name: "AP" },
						],
					},
					{ id: "mode", name: "Mode", category: "mode", type: "select", value: "ask", choices: [{ id: "ask", name: "Ask" }] },
				],
			},
		});
	});

	it("needs no switch when the asked model is the served one", async () => {
		const { result, methods } = await read("lab/a", TWO_MODELS);
		expect(methods).toEqual(["initialize", "session/new"]);
		expect(result.modelOptions).toEqual({ "lab/a": { options: [A] } });
		expect(result.modelCheck).toEqual({ model: "lab/a", outcome: "read" });
	});

	it.each([
		["the agent answers with an RPC error", { FAKE_REJECT_SET: "1" }, "refused", "rejected: model=lab/b"],
		["the agent keeps its model", { FAKE_REFUSE_SET: "1" }, "refused", "the agent stayed on lab/a"],
		["the agent exits", { FAKE_EXIT_ON_SET: "1" }, "no-answer", "session/set_config_option: the agent exited"],
		["the agent never answers", { FAKE_HANG_SET: "1" }, "no-answer", "session/set_config_option: no answer in 2s"],
	])("when %s, says so and keeps the check of the agent's own model", async (_, env, outcome, detail) => {
		const { result, methods } = await read("lab/b", { ...TWO_MODELS, ...env }, { session: 2_000 });
		expect(methods).toEqual(SWITCHED);
		expect(result.modelCheck).toEqual({ model: "lab/b", outcome, detail });
		expect(result.modelOptions).toEqual({ "lab/a": { options: [A] } });
		expect([result.outcome, result.servedModel]).toEqual(["answers-acp", "lab/a"]);
		expect(result.effort).toEqual({
			id: "reasoning_effort",
			name: "Effort",
			values: ["low", "high"],
			default: "low",
			levels: [
				{ id: "low", name: "low" },
				{ id: "high", name: "high" },
			],
		});
		expect(result.efforts).toEqual([
			{ id: "low", name: "low", default: true },
			{ id: "high", name: "high", default: false },
		]);
		// One case waits out the 2 s session budget; about 2.1 s on CI.
	}, 10_000);

	it("puts the agent's own model back when a refused switch left it on a third one", async () => {
		const { result, wire } = await read("lab/b", {
			FAKE_MODELS: "lab/a,lab/b,lab/c",
			FAKE_MODEL_LANDS: JSON.stringify({ "lab/b": "lab/c" }),
		});
		expect(wire.slice(2).map((m) => [m.method, m.params.value])).toEqual([
			["session/set_config_option", "lab/b"],
			["session/set_config_option", "lab/a"],
		]);
		expect(result.modelCheck).toStrictEqual({
			model: "lab/b",
			outcome: "refused",
			detail: "the agent stayed on lab/c",
		});
		expect([result.outcome, result.servedModel]).toEqual(["answers-acp", "lab/a"]);
	});

	it.each([
		["answers with an RPC error", { FAKE_REJECT_MODEL: "lab/a" }, "rejected: model=lab/a"],
		["stays on the asked model", { FAKE_MODEL_LANDS: JSON.stringify({ "lab/a": "lab/b" }) }, "the agent stayed on lab/b"],
	])("when the switch back %s, says so beside the options it read", async (_, env, notRestored) => {
		const { result, methods } = await read("lab/b", { ...TWO_MODELS, ...env });
		expect(methods).toEqual([...SWITCHED, "session/set_config_option"]);
		expect(result.modelCheck).toEqual({ model: "lab/b", outcome: "read", notRestored });
		expect(result.modelOptions).toEqual({ "lab/a": { options: [A] }, "lab/b": { options: [B] } });
		expect([result.outcome, result.servedModel]).toEqual(["answers-acp", "lab/a"]);
	});

	it("says the agent offers no model option when it lists none", async () => {
		const { result, methods } = await read("lab/b", { FAKE_EFFORTS: "low,high" });
		expect(methods).toEqual(["initialize", "session/new"]);
		expect(result.modelCheck).toEqual({
			model: "lab/b",
			outcome: "no-model-option",
			detail: "the agent offers no model option",
		});
		expect(result.outcome).toBe("answers-acp");
	});

	const WINDOW = { modelWindow: { alias: "[1m]", base: "200k", large: "1M" } };

	it.each([
		["sonnet", "sonnet[1m]"],
		["sonnet[1m]", "sonnet"],
	])("serving %s and asked for %s, both list the two context windows", async (served, asked) => {
		const env = { FAKE_MODELS: "sonnet,sonnet[1m]", FAKE_SERVED_MODEL: served };
		const { result } = await read(asked, env, { row: WINDOW });
		const contextWindows = [
			{ model: "sonnet", name: "200k" },
			{ model: "sonnet[1m]", name: "1M" },
		];
		expect(result.modelOptions).toEqual({
			[served]: { options: [], contextWindows },
			[asked]: { options: [], contextWindows },
		});
	});

	const BOTH_WINDOWS = [
		{ model: "sonnet", name: "200k" },
		{ model: "sonnet[1m]", name: "1M" },
	];

	it.each([
		["drops the larger window", "opus,sonnet,sonnet[1m]", ["opus", "sonnet"], { options: [] }],
		["adds the larger window", "opus,sonnet", ["opus", "sonnet", "sonnet[1m]"], { options: [], contextWindows: BOTH_WINDOWS }],
	])("when the model list after the switch %s, the asked model's windows follow it", async (_, before, after, sonnet) => {
		const { result } = await read(
			"sonnet",
			{ FAKE_MODELS: before, FAKE_MODEL_LISTS: JSON.stringify({ sonnet: after }) },
			{ row: WINDOW },
		);
		expect(result.modelOptions).toStrictEqual({ opus: { options: [] }, sonnet });
		expect(result.models?.map((m) => m.id)).toEqual(before.split(","));
	});

	it.each(["sonnet", "sonnet[1m]"])("lists no context windows when the agent offers only %s", async (only) => {
		const { result } = await read(only, { FAKE_MODELS: only }, { row: WINDOW });
		expect(result.modelOptions).toStrictEqual({ [only]: { options: [] } });
	});
});
