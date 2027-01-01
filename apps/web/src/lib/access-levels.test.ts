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
	agentNote,
	levelTag,
	levelIcon,
	levelRowLine,
	levelSandbox,
	permissionLine,
	levelModeId,
	sandboxLine,
	ownModeOf,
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
	it("operator set: '<label>, set here.'", () => {
		expect(permissionLine(mockHarness("claude-code"), "supervised")).toBe("Ask always, set here.");
		expect(permissionLine(mockHarness("codex"), "full-access")).toBe("Full access, set here.");
	});

	it("Grok Build: 'Full access, PrismaLens's pick. Grok Build has no modes.'", () => {
		expect(permissionLine(mockHarness("grok"), undefined)).toBe(
			"Full access, PrismaLens's pick. Grok Build has no modes.",
		);
	});

	it("opencode: 'Full access, PrismaLens's pick. OpenCode has per-tool rules, not one permission level.'", () => {
		expect(permissionLine(mockHarness("opencode"), undefined)).toBe(
			"Full access, PrismaLens's pick. OpenCode has per-tool rules, not one permission level.",
		);
	});

	it("cursor: its own modes are named as not levels, never as no modes (#1235)", () => {
		expect([
			permissionLine(mockHarness("cursor"), undefined),
			levelRowLine(mockHarness("cursor"), "full-access"),
		]).toEqual([
			"Full access, PrismaLens's pick. Cursor's Agent, Plan and Ask modes are not permission levels.",
			"Cursor (legacy)'s modes are not permission levels; PrismaLens approves whatever it asks.",
		]);
	});

	it("Settings not read: Ask always, whatever the agent's file names", () => {
		const h = mockHarness("claude-code", {
			localDefault: {
				permission: { level: "full-access", file: "~/.claude/settings.json", value: "bypassPermissions" },
			},
		});
		expect(permissionLine(h, undefined, true)).toBe(
			"Ask always, until PrismaLens can read your settings.",
		);
	});

	it("no level picked here or in the agent's file: the level used and whose pick it is", () => {
		expect(permissionLine(mockHarness("claude-code"), undefined)).toBe(
			"Full access, PrismaLens's pick.",
		);
		expect(permissionLine(mockHarness("codex"), undefined)).toBe(
			"Full access, PrismaLens's pick.",
		);
	});

	it("mapped: '<label>, from <file> (\"<value>\").'", () => {
		const h = mockHarness("claude-code", {
			localDefault: {
				permission: { level: "auto", file: "~/.claude/settings.json", value: "auto" },
			},
		});
		expect(permissionLine(h, undefined)).toBe(
			'Auto, from ~/.claude/settings.json ("auto").',
		);
	});

	it("present, cannot run here (Codex reason): '<default label>, PrismaLens's pick. <reason>, so \"<value>\" cannot apply.'", () => {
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
			`Full access, PrismaLens's pick. Codex does not offer it here, so "auto_edit" cannot apply.`,
		);
	});

	it("present, no equivalent: '<default label>, PrismaLens's pick. No level matches \"<value>\" in <file>.'", () => {
		const h = mockHarness("claude-code", {
			localDefault: {
				permission: { level: null, file: "~/.claude/settings.json", value: "dontAsk" },
			},
		});
		expect(permissionLine(h, undefined)).toBe(
			`Full access, PrismaLens's pick. No level matches "dontAsk" in ~/.claude/settings.json.`,
		);
	});

	it("the agent's file could not be read: Ask always, and which file", () => {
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
			"Ask always, because PrismaLens could not read ~/.claude/settings.json.",
		);
	});
});

describe("agentNote variants (the four agent notes)", () => {
	it("Claude Code agent note", () => {
		expect(agentNote(mockHarness("claude-code"))).toBe(
			"Your ~/.claude/settings.json allow and deny rules, hooks and sandbox apply, as in your terminal. The terminal's own default may be Auto on Claude Code 2.1.228 and later; PrismaLens reads the key, not that default.",
		);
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
		expect(agentNote(codexWithoutWorkspaceWrite)).toBe(
			"This codex-acp runs Ask always and Auto-accept edits in the same mode, Ask for approval; edits inside the copy need no ask.",
		);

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

	it("OpenCode agent note", () => {
		expect(agentNote(mockHarness("opencode"))).toBe(
			"Your opencode.json rules stay; PrismaLens sets each tool's catch-all for the level.",
		);
	});


	it("Grok Build has no agent note", () => {
		expect(agentNote(mockHarness("grok"))).toBeNull();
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

describe("ownModeOf", () => {
	it.each([
		["a plan mode", { harness: "claude-code", agentMode: "plan", agentModeName: "Plan" }, "Plan"],
		["a mode its check never named", { harness: "claude-code", agentMode: "plan", agentModeName: null }, "plan"],
		["a level's own mode", { harness: "claude-code", agentMode: "auto", agentModeName: "Auto" }, null],
		["no recorded mode", { harness: "claude-code", agentMode: null }, null],
	])("names %s", (_case, thread, name) => {
		expect(ownModeOf(thread)).toBe(name);
	});
});
