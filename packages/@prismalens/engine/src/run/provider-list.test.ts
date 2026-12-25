// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listProviders, parseProviderList } from "./harness-doctor.js";

// What `opencode auth list` 1.19.6 prints: @clack/prompts `intro`, `log.info("<name> <dim><type>")`
// and `outro` (cli/cmd/providers.ts, ProvidersListCommand), one space before the type.
const E = "\u001b";
const clack = (...lines: string[]) =>
	lines.join("\n") + "\n";
const OPENCODE_1_19_6 = clack(
	`${E}[90m┌${E}[39m  Credentials ${E}[90m~/.local/share/opencode/auth.json${E}[39m`,
	`${E}[90m│${E}[39m`,
	`${E}[34m●${E}[39m  Google ${E}[90moauth${E}[39m`,
	`${E}[90m│${E}[39m`,
	`${E}[34m●${E}[39m  Ollama Cloud ${E}[90mapi${E}[39m`,
	`${E}[90m│${E}[39m`,
	`${E}[90m└${E}[39m  2 credentials`,
	"",
	`${E}[90m┌${E}[39m  Environment`,
	`${E}[90m│${E}[39m`,
	`${E}[34m●${E}[39m  OpenAI ${E}[90mOPENAI_API_KEY${E}[39m`,
	`${E}[90m│${E}[39m`,
	`${E}[90m└${E}[39m  1 environment variable`,
);

describe("parseProviderList", () => {
	it("reads the provider names from the pinned CLI's list: stored logins, then env keys", () => {
		expect(parseProviderList(OPENCODE_1_19_6)).toEqual([
			"Google",
			"Ollama Cloud",
			"OpenAI",
		]);
	});

	it("reads the provider names from a CLI that pads its columns", () => {
		const out =
			"\u001b[0m\u001b[32mGoogle        OAuth                       stored\u001b[0m\r\nOllama Cloud  Ollama Cloud                stored\r\n";
		expect(parseProviderList(out)).toEqual(["Google", "Ollama Cloud"]);
	});

	it("reads none from a list that says it holds no credentials", () => {
		expect(parseProviderList("┌  Credentials\n│\n└  0 credentials\n")).toEqual(
			[],
		);
	});

	it("reads names and none from 2.x's own list", () => {
		const row = (name: string, source: string, type: string) =>
			`${name.padEnd(14)}${source.padEnd(28)}${type}\n`;
		expect(
			parseProviderList(
				row("Ollama Cloud", "Ollama Cloud", "stored") +
					row("OpenAI", "OPENAI_API_KEY", "environment"),
			),
		).toEqual(["Ollama Cloud", "OpenAI"]);
		expect(parseProviderList("No authenticated integrations\n")).toEqual([]);
	});

	it("says it cannot tell from output it does not recognise, and from none", () => {
		expect(parseProviderList("")).toBeNull();
		expect(parseProviderList("error: unknown command\n")).toBeNull();
	});
});

describe.skipIf(process.platform !== "win32")("listProviders asks the agent on PATH", () => {
	it.each(["my tools", "a & b"])("reads the answer of a .cmd in a folder named %j", async (name) => {
		const root = mkdtempSync(join(tmpdir(), "pl-providers-"));
		const dir = join(root, name);
		mkdirSync(dir);
		writeFileSync(join(dir, "answer.txt"), OPENCODE_1_19_6);
		writeFileSync(join(dir, "plagent.cmd"), '@if not "%~1 %~2"=="auth list" exit /b 1\r\n@type "%~dp0answer.txt"\r\n');
		const env = { SystemRoot: process.env.SystemRoot ?? "", PATH: tmpdir() };
		try {
			const full = join(dir, "plagent.cmd");
			expect(await listProviders(full, ["auth", "list"], env)).toEqual(["Google", "Ollama Cloud", "OpenAI"]);
			expect(await listProviders("plagent", ["auth", "list"], { ...env, PATH: dir })).toEqual(["Google", "Ollama Cloud", "OpenAI"]);
			expect(await listProviders(full, ["other"], env)).toBeNull();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("answers from PATH's agent, and null when only the current folder has one", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-providers-"));
		const startedIn = process.cwd();
		// A shell with this set hides the folder lookup; a person's app runs without it.
		const hiding = process.env.NoDefaultCurrentDirectoryInExePath;
		delete process.env.NoDefaultCurrentDirectoryInExePath;
		const args = ["-p", JSON.stringify(OPENCODE_1_19_6)];
		const env = { SystemRoot: process.env.SystemRoot ?? "" };
		copyFileSync(process.execPath, join(dir, "plagent.exe"));
		process.chdir(dir);
		try {
			expect(await listProviders("plagent", args, { ...env, PATH: dir })).toEqual(["Google", "Ollama Cloud", "OpenAI"]);
			expect(await listProviders("plagent", args, { ...env, PATH: tmpdir() })).toBeNull();
		} finally {
			process.chdir(startedIn);
			if (hiding !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = hiding;
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

it("listProviders gives null for an agent that prints more than 1 MiB, however the list ends", async () => {
	const line = OPENCODE_1_19_6;
	const args = (bytes: number) => ["-e", `process.stdout.write("\\n".repeat(${bytes}) + ${JSON.stringify(line)})`];
	const env = { SystemRoot: process.env.SystemRoot ?? "", PATH: "" };
	expect(await listProviders(process.execPath, args(1_000), env)).toEqual(["Google", "Ollama Cloud", "OpenAI"]);
	expect(await listProviders(process.execPath, args(1024 * 1024), env)).toBeNull();
});
