// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	agentCommand,
	installChannelOf,
	instanceNote,
	instanceVersionRefusal,
	signInCommand,
	updateRoute,
	versionVsTested,
} from "./agent-status.js";
import { HARNESS_REGISTRY } from "./harness.js";

describe("signInCommand (#1171)", () => {
	const claudeRow = {
		binary: "claude",
		signInArgs: ["auth", "login"],
		configDir: { envKey: "CLAUDE_CONFIG_DIR", shownDefault: "~/.claude" },
	};

	it("win32 quotes binary path with single quotes doubled", () => {
		const cmd = signInCommand(claudeRow, {
			binaryPath: "C:\\Users\\O'Neil\\bin\\claude.exe",
			platform: "win32",
		});
		expect(cmd).toBe("& 'C:\\Users\\O''Neil\\bin\\claude.exe' auth login");
	});

	it("win32 doubles smart quotation marks in config dir preventing command injection", () => {
		const smartQuotes = ["\u2018", "\u2019", "\u201A", "\u201B"];
		for (const q of smartQuotes) {
			const cmd = signInCommand(claudeRow, {
				configDir: `C:\\dir${q}test`,
				platform: "win32",
			});
			expect(cmd).toBe(
				`$env:CLAUDE_CONFIG_DIR='C:\\dir${q}${q}test'; claude auth login`,
			);
		}

		// #1171: smart quote injection stays enclosed inside single-quoted string
		const injected = "C:\\a\u2019; Write-Output PWNED; #";
		const cmd = signInCommand(claudeRow, {
			configDir: injected,
			platform: "win32",
		});
		expect(cmd).toBe(
			"$env:CLAUDE_CONFIG_DIR='C:\\a\u2019\u2019; Write-Output PWNED; #'; claude auth login",
		);
		const match = /^\$env:[A-Za-z0-9_]+='(.*)'; (.*)$/.exec(cmd ?? "");
		expect(match).not.toBeNull();
		expect(match?.[1]).toBe("C:\\a\u2019\u2019; Write-Output PWNED; #");
		expect(match?.[2]).toBe("claude auth login");
		expect(match?.[2].split(";")).toHaveLength(1);
	});

	it("returns null when any value contains a control character", () => {
		expect(
			signInCommand(claudeRow, {
				binaryPath: "C:\\bin\\claude\n.exe",
				platform: "win32",
			}),
		).toBeNull();
		expect(
			signInCommand(
				{ ...claudeRow, signInArgs: ["auth", "login\u0000"] },
				{ platform: "win32" },
			),
		).toBeNull();
		expect(
			signInCommand(claudeRow, {
				configDir: "C:\\config\u007f",
				platform: "win32",
			}),
		).toBeNull();
	});

	it("posix quotes path with spaces and dollar signs and prefixes config env", () => {
		const cmd = signInCommand(claudeRow, {
			binaryPath: "/opt/my bin/$special/claude",
			configDir: "/home/user/$my config",
			platform: "linux",
		});
		expect(cmd).toBe(
			"CLAUDE_CONFIG_DIR='/home/user/$my config' '/opt/my bin/$special/claude' auth login",
		);
	});

	it("returns null without signInArgs and bare program name without binaryPath", () => {
		expect(
			signInCommand({ binary: "claude" }, { platform: "linux" }),
		).toBeNull();
		expect(
			signInCommand(claudeRow, { platform: "linux" }),
		).toBe("claude auth login");
		expect(
			signInCommand(claudeRow, { platform: "win32" }),
		).toBe("claude auth login");
	});
});

describe("versionVsTested (#1171)", () => {
	it("compares ran version against tested version", () => {
		expect(versionVsTested("0.163.0", "0.169.0")).toBe("older");
		expect(versionVsTested("2.1.323", "2.1.323")).toBe("same");
		expect(versionVsTested("2.3.0", "1.19.5")).toBe("newer");
		expect(versionVsTested(null, "1.0.0")).toBeNull();
		expect(versionVsTested("v1.2", "1.2.0")).toBe("same");
	});
});

describe("agentCommand (#1180)", () => {
	const codex = HARNESS_REGISTRY.codex;
	const claude = HARNESS_REGISTRY["claude-code"];

	it("stages each agent's sign-out and change-account lines on linux and win32", () => {
		const lines = (["claude-code", "codex", "opencode"] as const).map(
			(id) => {
				const row = HARNESS_REGISTRY[id];
				const at = (args: readonly string[] | undefined, platform: string) =>
					args ? agentCommand(row, args, { platform }) : null;
				return [
					id,
					at(row.signOutArgs, "linux"),
					at(row.switchAccountArgs, "linux"),
					at(row.switchAccountArgs, "win32"),
				];
			},
		);
		expect(lines).toEqual([
			["claude-code", "claude auth logout", "claude auth login", "claude auth login"],
			["codex", "codex logout", "codex login", "codex login"],
			["opencode", "opencode auth logout", null, null],
		]);
	});

	it("sets the config folder before the program, in each shell's own syntax", () => {
		const opts = { configDir: "/home/o'n/.codex", binaryPath: "/opt/codex" };
		expect(agentCommand(codex, ["logout"], { ...opts, platform: "linux" })).toBe(
			`CODEX_HOME="/home/o'n/.codex" /opt/codex logout`,
		);
		expect(
			agentCommand(codex, ["logout"], {
				configDir: "C:\\Users\\o'n\\.codex",
				binaryPath: "C:\\bin\\codex.cmd",
				platform: "win32",
			}),
		).toBe("$env:CODEX_HOME='C:\\Users\\o''n\\.codex'; & 'C:\\bin\\codex.cmd' logout");
	});

	it("signInCommand is agentCommand over the row's sign-in args", () => {
		expect(signInCommand(claude, { platform: "linux" })).toBe("claude auth login");
	});
});

describe("managed CLI commands", () => {
	const managed = (entry: string, pathDirs: string[] = []) => ({ entry, version: "1.2.3", pathDirs, args: [] });
	const claude = HARNESS_REGISTRY["claude-code"];
	const codex = HARNESS_REGISTRY.codex;

	it("runs the managed entry with its helper folder ahead of the shell PATH, in POSIX and PowerShell", () => {
		expect(agentCommand(codex, ["logout"], { platform: "linux", copy: managed("/bin/codex", ["/helpers"]) })).toBe(
			'PATH=/helpers:"$PATH" /bin/codex logout',
		);
		expect(agentCommand(codex, ["logout"], { platform: "win32", copy: managed("C:\\bin\\codex.exe", ["C:\\helpers"]) })).toBe(
			"$env:PATH='C:\\helpers;' + $env:PATH; & 'C:\\bin\\codex.exe' logout",
		);
	});

	it("joins several helper folders in order, and leaves PATH alone with none", () => {
		expect(agentCommand(codex, ["logout"], { platform: "linux", copy: managed("/bin/codex", ["/a", "/b"]) })).toBe(
			'PATH=/a:/b:"$PATH" /bin/codex logout',
		);
		expect(agentCommand(codex, ["logout"], { platform: "win32", copy: managed("C:\\bin\\codex.exe", ["C:\\a", "C:\\b"]) })).toBe(
			"$env:PATH='C:\\a;C:\\b;' + $env:PATH; & 'C:\\bin\\codex.exe' logout",
		);
		expect(agentCommand(codex, ["logout"], { platform: "linux", copy: managed("/bin/codex") })).toBe("/bin/codex logout");
		expect(agentCommand(codex, ["logout"], { platform: "win32", copy: managed("C:\\bin\\codex.exe") })).toBe(
			"& 'C:\\bin\\codex.exe' logout",
		);
	});

	it("signs in with the managed Claude env, then the config folder, then PATH, in POSIX and PowerShell", () => {
		expect(signInCommand(claude, { platform: "linux", configDir: "/cfg", copy: managed("/bin/claude", ["/helpers"]) })).toBe(
			'DISABLE_UPDATES=1 CLAUDE_CONFIG_DIR=/cfg PATH=/helpers:"$PATH" /bin/claude auth login',
		);
		expect(
			signInCommand(claude, { platform: "win32", configDir: "C:\\cfg", copy: managed("C:\\bin\\claude.exe", ["C:\\helpers"]) }),
		).toBe(
			"$env:DISABLE_UPDATES='1'; $env:CLAUDE_CONFIG_DIR='C:\\cfg'; $env:PATH='C:\\helpers;' + $env:PATH; & 'C:\\bin\\claude.exe' auth login",
		);
	});
});

describe("OpenCode isolated instances (#1398)", () => {
	const row = HARNESS_REGISTRY.opencode;

	it.each(["login", "logout"])("stages isolated OpenCode auth %s on POSIX and Windows", (action) => {
		const args = action === "login" ? row.signInArgs : row.signOutArgs;
		if (!args) throw new Error(`OpenCode has no ${action} command`);
		expect(agentCommand(row, args, { instanceHome: "/instance home", platform: "linux" })).toBe(
			"for v in $(env | cut -d= -f1 | grep -ixE 'OPENCODE_AUTH_CONTENT|OPENCODE_DB|ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|GOOGLE_API_KEY|OPENROUTER_API_KEY'); do unset \"$v\"; done; " +
				`XDG_DATA_HOME='/instance home/data' opencode auth ${action}`,
		);
		expect(agentCommand(row, args, { instanceHome: "C:\\instance home", platform: "win32" })).toBe(
			"Remove-Item Env:OPENCODE_AUTH_CONTENT, Env:OPENCODE_DB, Env:ANTHROPIC_API_KEY, Env:OPENAI_API_KEY, Env:GEMINI_API_KEY, Env:GOOGLE_GENERATIVE_AI_API_KEY, Env:GOOGLE_API_KEY, Env:OPENROUTER_API_KEY -ErrorAction Ignore; " +
				`$env:XDG_DATA_HOME='C:\\instance home\\data'; opencode auth ${action}`,
		);
	});

	it.skipIf(process.platform === "win32")(
		"clears mixed-case auth variables and sets the instance data folder (requires POSIX sh, skipped on Windows)",
		() => {
			const instanceHome = "/instance home";
			const readEnv =
				"process.stdout.write(JSON.stringify([process.env.opencode_db, process.env.Anthropic_Api_Key, process.env.XDG_DATA_HOME]))";
			const line = agentCommand(row, ["-e", readEnv], {
				binaryPath: process.execPath,
				instanceHome,
				platform: process.platform,
			});
			if (!line) throw new Error("OpenCode has no staged command");
			const output = execFileSync(
				"sh",
				["-c", `export opencode_db=x Anthropic_Api_Key=y; ${line}`],
				{ encoding: "utf8" },
			);
			expect(JSON.parse(output)).toEqual([null, null, `${instanceHome}/data`]);
		},
	);

	it("lists only reaching keys, in uppercase, sorted and without duplicates", () => {
		expect(instanceNote(row, { HOME: "/host" })).toBe(
			"Own saved logins. Your OpenCode config still applies.",
		);
		expect(instanceNote(row, { GROQ_API_KEY: "host", groq_api_key: "host", OPENAI_API_KEY: "cleared" })).toBe(
			"Own saved logins. Your OpenCode config still applies, and these keys from your environment still reach it: GROQ_API_KEY.",
		);
		expect(instanceNote(row, { Z_API_KEY: "z", a_api_key: "a" })).toBe(
			"Own saved logins. Your OpenCode config still applies, and these keys from your environment still reach it: A_API_KEY, Z_API_KEY.",
		);
		expect(instanceNote(HARNESS_REGISTRY.codex, {})).toBeNull();
	});

	it.each([
		["2.5.1", "OpenCode 2.5.1 isolated instances need the tested 1.19 release."],
		["opencode 2.5.1", "OpenCode 2.5.1 isolated instances need the tested 1.19 release."],
		["1.19.2", null],
		["opencode 1.19.2", null],
		[null, null],
		["garbage", null],
	] as const)("returns the OpenCode isolated instance version refusal for %s", (version, expected) => {
		expect(instanceVersionRefusal(row, version)).toBe(expected);
	});

	it("returns no version refusal for Codex", () => {
		expect(instanceVersionRefusal(HARNESS_REGISTRY.codex, "2.5.1")).toBeNull();
	});
});

describe("installChannelOf (#1180)", () => {
	const brew = { cask: "codex" };

	it("a Windows npm shim lies in the prefix itself, matched without case", () => {
		const prefix = "C:\\Users\\o\\AppData\\Roaming\\npm";
		expect(
			installChannelOf(
				{
					path: "c:\\users\\o\\appdata\\roaming\\npm\\codex.CMD",
					realPath: "c:\\users\\o\\appdata\\roaming\\npm\\codex.CMD",
				},
				{ npmPrefix: prefix, brewPrefix: null },
				brew,
				"win32",
			),
		).toBe("npm");
	});

	it("a custom prefix on linux: the bin link or its target in lib/node_modules", () => {
		const where = { npmPrefix: "/home/o/.npm-global", brewPrefix: null };
		expect(
			installChannelOf(
				{
					path: "/usr/local/bin/codex",
					realPath: "/home/o/.npm-global/lib/node_modules/@openai/codex/bin/codex.js",
				},
				where,
				brew,
				"linux",
			),
		).toBe("npm");
		expect(
			installChannelOf(
				{ path: "/home/o/.npm-global/bin/codex", realPath: "/elsewhere/codex" },
				where,
				brew,
				"linux",
			),
		).toBe("npm");
		// Case matters off Windows: another folder is not npm's.
		expect(
			installChannelOf(
				{ path: "/home/o/.NPM-global/bin/codex", realPath: "/x/codex" },
				where,
				brew,
				"linux",
			),
		).toBeNull();
	});

	it("a Homebrew cask or formula path names the brew upgrade", () => {
		const where = { npmPrefix: "/usr/local", brewPrefix: "/opt/homebrew" };
		const cask = installChannelOf(
			{
				path: "/opt/homebrew/bin/codex",
				realPath: "/opt/homebrew/Caskroom/codex/9.9.9/codex-aarch64-apple-darwin",
			},
			where,
			brew,
			"darwin",
		);
		expect(cask).toEqual({ cask: "codex" });
		expect(updateRoute(HARNESS_REGISTRY.codex, cask, { platform: "darwin" })).toEqual({
			command: "brew upgrade --cask codex",
		});
		const formula = installChannelOf(
			{
				path: "/opt/homebrew/bin/codex",
				realPath: "/opt/homebrew/Cellar/codex/9.9.9/libexec/bin/codex",
			},
			where,
			{ formula: "codex" },
			"darwin",
		);
		expect(formula).toEqual({ formula: "codex" });
		expect(updateRoute(HARNESS_REGISTRY.codex, formula, { platform: "darwin" })).toEqual({
			command: "brew upgrade codex",
		});
	});

	it("a Homebrew cask under a prefix npm shares is Homebrew's, not npm's", () => {
		expect(
			installChannelOf(
				{
					path: "/opt/homebrew/bin/codex",
					realPath: "/opt/homebrew/Caskroom/codex/9.9.9/codex",
				},
				{ npmPrefix: "/opt/homebrew", brewPrefix: "/opt/homebrew" },
				brew,
				"darwin",
			),
		).toEqual({ cask: "codex" });
	});

	it("an unknown path shows the agent's own update line, never another install's command", () => {
		const found = installChannelOf(
			{ path: "/home/o/bin/codex", realPath: "/home/o/bin/codex" },
			{ npmPrefix: "/usr/local", brewPrefix: "/opt/homebrew" },
			{ formula: "codex" },
			"linux",
		);
		expect(found).toBeNull();
		expect(updateRoute(HARNESS_REGISTRY.codex, found, { platform: "linux" })).toEqual({
			command: "codex update",
		});
	});

	it("Codex on an unknown path runs its own `codex update`; a found channel still wins", () => {
		expect(
			updateRoute(HARNESS_REGISTRY.codex, null, {
				platform: "linux",
				binaryPath: "/home/o/bin/codex",
			}),
		).toEqual({ command: "/home/o/bin/codex update" });
		expect(updateRoute(HARNESS_REGISTRY.codex, "npm", { platform: "linux" })).toEqual({
			command: "npm i -g @openai/codex@latest",
		});
	});
});

describe("updateRoute (#1180)", () => {
	it("npm installs take the pinned package at latest", () => {
		expect(updateRoute(HARNESS_REGISTRY.codex, "npm", { platform: "win32" })).toEqual({
			command: "npm i -g @openai/codex@latest",
		});

	});

	it("an agent with its own updater runs it whatever the channel", () => {
		expect(
			updateRoute(HARNESS_REGISTRY["claude-code"], "npm", {
				platform: "win32",
				binaryPath: "C:\\tools\\claude.exe",
			}),
		).toEqual({ command: "& 'C:\\tools\\claude.exe' update" });
		expect(updateRoute(HARNESS_REGISTRY.opencode, null, { platform: "linux" })).toEqual({
			command: "opencode upgrade",
		});
	});

	it("no line on the row falls back to the generic words", () => {
		expect(
			updateRoute({ binary: "x", configDir: undefined }, null, { platform: "linux" }),
		).toEqual({ line: "Update it the way you installed it" });
	});
});

describe("isolated agent auth commands (#1398)", () => {
	const claude = {
		binary: "claude",
		configDir: { envKey: "CLAUDE_CONFIG_DIR", shownDefault: "~/.claude" },
		instanceCredentials: {
			unset: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
			dirs: { ANTHROPIC_CONFIG_DIR: "anthropic" },
		},
	};

	it("stages Claude login with credential removals and both quoted instance folders in PowerShell", () => {
		expect(
			agentCommand(claude, ["auth", "login"], {
				platform: "win32",
				binaryPath: "C:\\Program Files\\claude.exe",
				configDir: "C:\\external",
				instanceHome: "C:\\O'Neil\\Work home",
			}),
		).toBe(
			"Remove-Item Env:ANTHROPIC_API_KEY, Env:CLAUDE_CODE_OAUTH_TOKEN -ErrorAction Ignore; $env:CLAUDE_CONFIG_DIR='C:\\O''Neil\\Work home'; $env:ANTHROPIC_CONFIG_DIR='C:\\O''Neil\\Work home\\anthropic'; & 'C:\\Program Files\\claude.exe' auth login",
		);
	});

	it("stages isolated Claude login in POSIX shells and keeps the external command without removals", () => {
		const opts = { platform: "linux", configDir: "/external" };
		expect(
			agentCommand(claude, ["auth", "login"], {
				...opts,
				instanceHome: "/home/Work account",
			}),
		).toBe(
			"for v in $(env | cut -d= -f1 | grep -ixE 'ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN'); do unset \"$v\"; done; CLAUDE_CONFIG_DIR='/home/Work account' ANTHROPIC_CONFIG_DIR='/home/Work account/anthropic' claude auth login",
		);
		expect(agentCommand(claude, ["auth", "login"], opts)).toBe(
			"CLAUDE_CONFIG_DIR=/external claude auth login",
		);
	});

	it("stages Codex logout with credential removals and only CODEX_HOME", () => {
		const codex = {
			binary: "codex",
			configDir: { envKey: "CODEX_HOME", shownDefault: "~/.codex" },
			instanceCredentials: { unset: ["CODEX_API_KEY", "OPENAI_API_KEY"] },
		};
		expect(
			agentCommand(codex, ["logout"], {
				platform: "linux",
				instanceHome: "/home/Work account",
			}),
		).toBe("for v in $(env | cut -d= -f1 | grep -ixE 'CODEX_API_KEY|OPENAI_API_KEY'); do unset \"$v\"; done; CODEX_HOME='/home/Work account' codex logout");
	});
});

describe("Cursor's managed copy on Windows", () => {
	it("signs in through index.js before login, without the copy's acp argument", () => {
		expect(
			agentCommand(HARNESS_REGISTRY.cursor, ["login"], {
				platform: "win32",
				copy: {
					entry: "C:\\cursor\\node.exe",
					args: ["C:\\cursor\\index.js", "acp"],
					pathDirs: [],
					version: "2026.12.10",
				},
			}),
		).toBe("& 'C:\\cursor\\node.exe' 'C:\\cursor\\index.js' login");
	});
});
