// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	admissionProblem,
	AGENTS,
	agentEnv,
	FAKE_MODEL,
	KNOWN_ADMISSION_FAILURES,
	matrixSignature,
	parseArgs,
	signature,
	verdictOf,
} from "../../../../scripts/admission-fake.mjs";

// A throwaway HOME keeps runner credentials out of agent environments during test runs.
let tempHome: string | undefined;

afterEach(() => {
	if (tempHome) {
		rmSync(tempHome, { recursive: true, force: true });
		tempHome = undefined;
	}
});

describe("admission-fake verdictOf and signature", () => {
	it("parses passing verdict with check results and R-lines", () => {
		const report = {
			pass: true,
			checks: {
				toolRan: true,
				answerValid: true,
				evidenceMatches: true,
			},
		};
		const stdout = [
			"preamble",
			JSON.stringify(report, null, 2),
			"R5 resume: pass (the reply recalled the marker)",
			"R6 user model: pass (user model was respected)",
			"R7 resume after a failed turn: skipped (disabled in quick run)",
		].join("\n");

		const verdict = verdictOf(stdout);
		expect(verdict).toEqual({
			pass: true,
			failedChecks: [],
			r5: "pass",
			r6: "pass",
			r7: "skipped",
			r8: "missing",
			r9: "missing",
			r10: "missing",
			r11: "missing",
		});
	});

	it("extracts failed checks, marks missing R-lines, and marks garbage as failed", () => {
		const report = {
			pass: false,
			checks: {
				toolRan: false,
				answerValid: false,
				evidenceMatches: true,
			},
		};
		const stdout = [
			JSON.stringify(report, null, 2),
			"R5 resume: pass (the reply recalled the marker)",
		].join("\n");

		const verdict = verdictOf(stdout);
		expect(verdict.pass).toBe(false);
		expect(verdict.failedChecks).toEqual(["toolRan", "answerValid"]);
		expect(verdict.r5).toBe("pass");
		expect(verdict.r6).toBe("missing");
		expect(verdict.r7).toBe("missing");

		const garbageVerdict = verdictOf("some random output with no json");
		expect(garbageVerdict.pass).toBe(false);
		expect(garbageVerdict.failedChecks).toEqual([]);
		expect(garbageVerdict.r5).toBe("missing");
		expect(garbageVerdict.r6).toBe("missing");
		expect(garbageVerdict.r7).toBe("missing");
	});

	it("produces deterministic signatures that vary with any single field change", () => {
		const base = {
			pass: true,
			failedChecks: [],
			r5: "pass",
			r6: "pass",
			r7: "skipped",
		};
		const sigBase = signature(base);
		expect(signature({ ...base })).toBe(sigBase);

		expect(signature({ ...base, pass: false })).not.toBe(sigBase);
		expect(
			signature({ ...base, pass: false, failedChecks: ["toolRan"] }),
		).not.toBe(sigBase);
		expect(signature({ ...base, r5: "fail" })).not.toBe(sigBase);
		expect(signature({ ...base, r6: "fail" })).not.toBe(sigBase);
		expect(signature({ ...base, r7: "fail" })).not.toBe(sigBase);
	});

	it("parses R8 and R9 in verdictOf and includes them in signature (#848 C14)", () => {
		const stdout = [
			JSON.stringify({ pass: true, checks: {} }),
			"R5 resume: pass",
			"R6 user model: pass",
			"R7 resume after a failed turn: pass",
			"R8 tool call, first turn: pass",
			"R9 tool call, follow-up: pass",
			"R10 resume streams no history: n/a (reopened by load-dedupe, not session/resume)",
			"R11 killed mid-turn: pass (the next request carried the first prompt)",
		].join("\n");

		const v = verdictOf(stdout);
		expect(v.r7).toBe("pass");
		expect(v.r8).toBe("pass");
		expect(v.r9).toBe("pass");
		expect(v.r10).toBe("n/a");
		expect(v.r11).toBe("pass");

		const sig = signature(v);
		expect(sig).toContain("R8=pass");
		expect(sig).toContain("R9=pass");
		expect(sig).toContain("R10=n/a");
		expect(sig).toContain("R11=pass");
	});
});

describe("admission-fake agentEnv", () => {
	it("configures opencode environment pointing to loopback fake", () => {
		tempHome = mkdtempSync(join(tmpdir(), "pl-test-home-"));
		const fake = {
			url: "http://127.0.0.1:45678",
			openaiBaseUrl: "http://127.0.0.1:45678/v1",
		};

		const env = agentEnv("opencode", fake, tempHome);
		expect(env.XDG_CONFIG_HOME?.startsWith(tempHome)).toBe(true);
		expect(env.PRISMALENS_HARNESS_MODEL).toBe(FAKE_MODEL);

		const configFile = join(
			env.XDG_CONFIG_HOME as string,
			"opencode",
			"opencode.json",
		);
		const config = JSON.parse(readFileSync(configFile, "utf8"));
		expect(config.provider.fake.options.baseURL).toBe(fake.openaiBaseUrl);
		expect(config.provider.fake.models.scripted).toBeDefined();
		expect(
			new URL(config.provider.fake.options.baseURL).hostname,
		).toBe("127.0.0.1");
	});

	it("configures claude-code environment pointing to loopback fake", () => {
		tempHome = mkdtempSync(join(tmpdir(), "pl-test-home-"));
		const fake = {
			url: "http://127.0.0.1:45678",
			openaiBaseUrl: "http://127.0.0.1:45678/v1",
		};

		const env = agentEnv("claude-code", fake, tempHome);
		expect(env.ANTHROPIC_BASE_URL).toBe(fake.url);
		expect(typeof env.ANTHROPIC_API_KEY).toBe("string");
		expect(env.ANTHROPIC_API_KEY?.length).toBeGreaterThan(0);
		expect(env.CLAUDE_CONFIG_DIR?.startsWith(tempHome)).toBe(true);
		expect(env.PRISMALENS_HARNESS_MODEL).toBeUndefined();
	});

	it("configures a codex home whose provider speaks Responses to the loopback fake", () => {
		tempHome = mkdtempSync(join(tmpdir(), "pl-test-home-"));
		const fake = {
			url: "http://127.0.0.1:45678",
			openaiBaseUrl: "http://127.0.0.1:45678/v1",
		};

		const env = agentEnv("codex", fake, tempHome);
		expect(env.CODEX_HOME?.startsWith(tempHome)).toBe(true);
		expect(env.OPENAI_API_KEY).toBe("scripted");
		const toml = readFileSync(join(env.CODEX_HOME as string, "config.toml"), "utf8");
		expect(toml).toContain(`base_url = "${fake.openaiBaseUrl}"`);
		expect(toml).toContain('wire_api = "responses"');
		expect(toml).toContain('env_key = "OPENAI_API_KEY"');
	});

	it("contains no PRISMALENS_ keys other than PRISMALENS_HARNESS_MODEL", () => {
		tempHome = mkdtempSync(join(tmpdir(), "pl-test-home-"));
		const fake = {
			url: "http://127.0.0.1:45678",
			openaiBaseUrl: "http://127.0.0.1:45678/v1",
		};

		const opencodeEnv = agentEnv("opencode", fake, tempHome);
		const opencodePrismaKeys = Object.keys(opencodeEnv).filter(
			(k) => k.startsWith("PRISMALENS_") && k !== "PRISMALENS_HARNESS_MODEL",
		);
		expect(opencodePrismaKeys).toEqual([]);

		const claudeEnv = agentEnv("claude-code", fake, tempHome);
		const claudePrismaKeys = Object.keys(claudeEnv).filter(
			(k) => k.startsWith("PRISMALENS_") && k !== "PRISMALENS_HARNESS_MODEL",
		);
		expect(claudePrismaKeys).toEqual([]);
	});
});

describe("admission-fake for the tier-2 agents and the signed-out row (#914)", () => {
	const model = {
		url: "http://127.0.0.1:45678",
		openaiBaseUrl: "http://127.0.0.1:45678/v1",
	};


	it("admits OpenCode, Claude Code and Codex", () => {
		expect(AGENTS).toEqual(["opencode", "claude-code", "codex"]);
	});

	it.each(AGENTS)(
		"leaves %s with no key when signed out, still pointed at aimock",
		(agent) => {
			tempHome = mkdtempSync(join(tmpdir(), "pl-test-home-"));
			const env = agentEnv(agent, model, tempHome, null);
			for (const key of [
				"ANTHROPIC_API_KEY",
				"OPENAI_API_KEY",
				"GEMINI_API_KEY",
			])
				expect(env[key]).toBeUndefined();
			if (agent === "opencode") {
				const config = JSON.parse(
					readFileSync(
						join(env.XDG_CONFIG_HOME as string, "opencode", "opencode.json"),
						"utf8",
					),
				);
				expect(config.provider.fake.options.apiKey).toBeUndefined();
				expect(config.model).toBe(FAKE_MODEL);
			}
		},
	);

	it.each([
		["signed in", undefined],
		["signed out", null],
	])(
		"seeds an installed plugin tree into the OpenCode config home, %s, so no background npm install starts",
		(_label, key) => {
			tempHome = mkdtempSync(join(tmpdir(), "pl-test-home-"));
			const tree = join(tempHome, "plugin-tree");
			const pluginDir = join(tree, "node_modules", "@opencode-ai", "plugin");
			mkdirSync(pluginDir, { recursive: true });
			const manifest = '{"dependencies":{"@opencode-ai/plugin":"0.0.0-fixture"}}';
			const lock = '{"packages":{"":{"dependencies":{"@opencode-ai/plugin":"0.0.0-fixture"}}}}';
			const pluginManifest = '{"name":"@opencode-ai/plugin","version":"0.0.0-fixture"}';
			writeFileSync(join(tree, "package.json"), manifest);
			writeFileSync(join(tree, "package-lock.json"), lock);
			writeFileSync(join(pluginDir, "package.json"), pluginManifest);

			const env = agentEnv("opencode", model, join(tempHome, "run"), key, tree);
			const opencodeHome = join(env.XDG_CONFIG_HOME as string, "opencode");

			expect(readFileSync(join(opencodeHome, "package.json"), "utf8")).toBe(manifest);
			expect(readFileSync(join(opencodeHome, "package-lock.json"), "utf8")).toBe(lock);
			expect(
				readFileSync(
					join(opencodeHome, "node_modules", "@opencode-ai", "plugin", "package.json"),
					"utf8",
				),
			).toBe(pluginManifest);
			const config = JSON.parse(readFileSync(join(opencodeHome, "opencode.json"), "utf8"));
			expect(config.model).toBe(FAKE_MODEL);
			expect(config.provider.fake.options.baseURL).toBe(model.openaiBaseUrl);
		},
	);

	it("reads each matrix row's verdict word", () => {
		const out = [
			"ROW cancel: pass [cancelled; 2s]",
			"ROW http-500: fail (hung) [fault; 200s]",
			"ROW refusal: n/a (no refusal on this wire)",
		].join("\n");
		expect(matrixSignature(out)).toBe("cancel=pass http-500=fail refusal=n/a");
		expect(matrixSignature("")).toBe("no rows");
	});

	it("parses the agent, the repeat and the part to run", () => {
		expect(parseArgs(["codex", ".", "--repeat", "3", "--only", "matrix"])).toMatchObject({
			harness: "codex",
			repeat: 3,
			admission: false,
			matrix: true,
		});
		expect(parseArgs(["codex", ".", "--rows", "a,b", "--require"])).toMatchObject({
			rows: "a,b",
			require: true,
		});
		expect(parseArgs(["codex", "."])).toMatchObject({ require: false });
		expect(parseArgs(["nope", "."])).toBeNull();
		expect(parseArgs(["codex", ".", "--only", "both"])).toBeNull();
	});
});

describe("admissionProblem (#914)", () => {
	const v = { pass: false, failedChecks: ["cwdProved", "readAllowed"] };

	it("has no known admission failures", () => {
		expect(KNOWN_ADMISSION_FAILURES).toEqual({});
	});

	it("keeps every agent strict", () => {
		expect(admissionProblem("claude-code", v, 1)).toBe("the admission failed");
		expect(admissionProblem("claude-code", v, 0)).toBeNull();
		expect(admissionProblem("codex", v, 1)).toBe("the admission failed");
		expect(admissionProblem("codex", v, 0)).toBeNull();
		expect(admissionProblem("opencode", v, 1)).toBe("the admission failed");
		expect(admissionProblem("opencode", v, 0)).toBeNull();
	});

});
