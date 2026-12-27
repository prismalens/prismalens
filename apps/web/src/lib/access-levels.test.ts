// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel, HarnessId } from "@prismalens/wire/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type AxisSource,
	type HarnessStatus,
	NO_SANDBOX,
	type SandboxCheck,
} from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import {
	agentHelp,
	agentNote,
	levelLine,
	levelTag,
	levelIcon,
	levelRowLine,
	levelSandbox,
	noLevelsHelp,
	permissionLine,
	levelModeId,
	sandboxLine,
} from "./access-levels";

const mockHarness = (
	id: HarnessId,
	over: Partial<HarnessStatus> = {},
): HarnessStatus => ({
	id,
	label: id === "claude-code" ? "Claude Code" : id === "codex" ? "Codex" : id === "opencode" ? "OpenCode" : "Grok Build",
	binary: id,
	installed: true,
	runnable: true,
	tested: null,
	install: "",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: { source: "harness", asOf: "", entries: [] },
	checked: null,
	...over,
});

describe("levelIcon and sandboxLine (#673 w51)", () => {
	const enforced: SandboxCheck = {
		state: "enforced",
		reason: "sandbox active",
	};
	const none: SandboxCheck = {
		state: "none",
		reason: "no sandbox",
	};
	const unknown: SandboxCheck = {
		state: "unknown",
		reason: "timed out",
	};

	it("levelIcon returns 'lock' only when enforced, null otherwise", () => {
		expect(levelIcon(enforced)).toBe("lock");
		expect(levelIcon(none)).toBeNull();
		expect(levelIcon(unknown)).toBeNull();
		expect(levelIcon(undefined)).toBeNull();
		expect(levelIcon(null)).toBeNull();
	});

	it("sandboxLine returns expected strings", () => {
		expect(sandboxLine(enforced)).toBe("Sandboxed: sandbox active.");
		expect(sandboxLine(none)).toBe(NO_SANDBOX);
		expect(sandboxLine(unknown)).toBe("Sandbox unknown: timed out.");
		expect(sandboxLine(undefined)).toBe("Sandbox not checked yet.");
		expect(sandboxLine(null)).toBe("Sandbox not checked yet.");
	});
});

describe("levelTag (#907: never \"Default\")", () => {
	it("returns expected tag for each axis source", () => {
		expect(levelTag("agent")).toBe("From your settings file");
		expect(levelTag("prismalens")).toBe("PrismaLens's pick");
		expect(levelTag("settings")).toBe("Set in Settings");
	});
});

describe("permissionLine variants (§1 Settings lines)", () => {
	it("operator set: no line, since Reset marks it", () => {
		expect(permissionLine(mockHarness("claude-code"), "supervised")).toBeNull();
		expect(permissionLine(mockHarness("codex"), "full-access")).toBeNull();
	});

	it("an agent without levels: no line on the row, the reason only behind its help", () => {
		const ids = ["grok", "opencode", "copilot", "claude-code"] as const;
		expect(ids.map((id) => permissionLine(mockHarness(id), undefined))).toEqual(
			ids.map(() => null),
		);
		expect(ids.map((id) => !!noLevelsHelp(mockHarness(id)))).toEqual([true, true, true, false]);
	});

	it("cursor: its own modes are named as not levels, never as no modes (#1235)", () => {
		expect([
			noLevelsHelp(mockHarness("cursor")),
			levelRowLine(mockHarness("cursor"), "full-access"),
		]).toEqual([
			"Cursor's Agent, Plan and Ask modes are not permission levels.",
			"Cursor (legacy)'s modes are not permission levels; PrismaLens approves whatever it asks.",
		]);
	});

	it("Settings not read: says so, whatever the agent's file names", () => {
		const h = mockHarness("claude-code", {
			localDefault: {
				permission: { level: "full-access", file: "~/.claude/settings.json", value: "bypassPermissions" },
			},
		});
		expect(permissionLine(h, undefined, true)).toBe(
			"PrismaLens could not read your settings",
		);
	});

	it("no level picked here or in the agent's file: no line", () => {
		expect(permissionLine(mockHarness("claude-code"), undefined)).toBeNull();
		expect(permissionLine(mockHarness("codex"), undefined)).toBeNull();
	});

	it("mapped: 'From <file> (\"<value>\")'", () => {
		const h = mockHarness("claude-code", {
			localDefault: {
				permission: { level: "auto", file: "~/.claude/settings.json", value: "auto" },
			},
		});
		expect(permissionLine(h, undefined)).toBe(
			'From ~/.claude/settings.json ("auto")',
		);
	});

	it("present, cannot run here: names the value and its file", () => {
		const h = mockHarness("codex", {
			localDefault: {
				permission: {
					level: null,
					file: "~/.codex/config.toml",
					value: "auto_edit",
					reason: "Codex does not offer it here",
				},
			},
		});
		expect(permissionLine(h, undefined)).toBe(
			`"auto_edit" in ~/.codex/config.toml has no level here`,
		);
	});

	it("present, no equivalent: names the value and its file", () => {
		const h = mockHarness("claude-code", {
			localDefault: {
				permission: { level: null, file: "~/.claude/settings.json", value: "dontAsk" },
			},
		});
		expect(permissionLine(h, undefined)).toBe(
			`"dontAsk" in ~/.claude/settings.json has no level here`,
		);
	});

	it("the agent's file could not be read: which file", () => {
		const h = mockHarness("claude-code", {
			localDefault: {
				permission: {
					level: null,
					file: "~/.claude/settings.json",
					value: "",
					unread: true,
				},
			},
		});
		expect(permissionLine(h, undefined)).toBe(
			"PrismaLens could not read ~/.claude/settings.json",
		);
	});
});

describe("agentHelp and agentNote", () => {
	it("what the agent's own settings decide is behind its help, not on the row", () => {
		const ids = ["claude-code", "opencode", "grok", "codex"] as const;
		expect(ids.map((id) => agentHelp(mockHarness(id)))).toEqual([
			"Your Claude Code settings still apply.",
			"OpenCode has per-tool rules, not one permission level. Your OpenCode rules still apply.",
			"Grok Build has no modes.",
			undefined,
		]);
		expect(ids.map((id) => agentNote(mockHarness(id)))).toEqual([null, null, null, null]);
	});

	it("an agent with no modes says it decides when to ask, at every level but Full access", () => {
		const line = (id: HarnessId) =>
			(["supervised", "full-access"] as const).map((l) => levelLine(mockHarness(id), l));
		expect(line("grok")).toEqual([
			"Asks before anything but reading. Grok Build itself decides when to ask.",
			"Runs commands and edits files without asking.",
		]);
		expect(line("opencode")).toEqual([
			"Asks before anything but reading.",
			"Runs commands and edits files without asking.",
		]);
	});

	it("Codex agent note when checked.modes lacks workspace-write", () => {
		const codexWithoutWorkspaceWrite = mockHarness("codex", {
			checked: {
				at: "",
				outcome: "answers-acp",
				detail: "",
				version: null,
				companionVersion: null,
				servedModel: null,
				effort: null,
				modes: [{ id: "read-only", name: "Ask for approval" }],
				efforts: [],
				images: false,
				sandbox: null,
			},
		});
		expect(agentNote(codexWithoutWorkspaceWrite)).toMatch(/Ask always .*edit files/);

		const codexWithWorkspaceWrite = mockHarness("codex", {
			checked: {
				at: "",
				outcome: "answers-acp",
				detail: "",
				version: null,
				companionVersion: null,
				servedModel: null,
				effort: null,
				modes: [
					{ id: "read-only", name: "Ask for approval" },
					{ id: "workspace-write", name: "Workspace write" },
				],
				efforts: [],
				images: false,
				sandbox: null,
			},
		});
		expect(agentNote(codexWithWorkspaceWrite)).toBeNull();
	});

	it("Antigravity and Cursor have no agent note (#1252)", () => {
		expect([agentNote(mockHarness("antigravity")), agentNote(mockHarness("cursor"))]).toEqual([null, null]);
	});
});

describe("levelRowLine, levelModeId, and levelSandbox", () => {
	it("levelRowLine reflects the agent's own mode", () => {
		expect(levelRowLine(mockHarness("claude-code"), "supervised")).toBe("Claude Code runs in Manual.");
		expect(levelRowLine(mockHarness("codex"), "supervised")).toBe("Codex runs in Ask for approval.");
	});

	it("levelModeId resolves the agent mode id for a level", () => {
		expect(levelModeId(mockHarness("claude-code"), "supervised")).toBe("default");
		expect(levelModeId(mockHarness("grok"), "supervised")).toBe("agent-default");
	});

	it("levelSandbox returns sandbox check from checked.sandbox", () => {
		const h = mockHarness("claude-code", {
			checked: {
				at: "",
				outcome: "answers-acp",
				detail: "",
				version: null,
				companionVersion: null,
				servedModel: null,
				effort: null,
				modes: [],
				efforts: [],
				images: false,
				sandbox: {
					default: { state: "enforced", reason: "sandbox active" },
				},
			},
		});
		expect(levelSandbox(h, "supervised")?.state).toBe("enforced");
		expect(levelSandbox(undefined, "supervised")).toBeUndefined();
	});
});
