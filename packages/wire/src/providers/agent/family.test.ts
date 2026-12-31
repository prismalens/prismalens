// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { agents, providers } from "../index.ts";
import { hostLines, installCommand, modeNamed, noModeLines, offers } from "./family.ts";

const LEVELS = ["supervised", "auto-edits", "auto", "full-access"] as const;

describe("agent family helpers", () => {
	it("installCommand names the npm package, or the uv CLI with its extras", () => {
		expect(installCommand({ npm: "opencode-ai" })).toBe("npm i -g opencode-ai");
		expect(installCommand({ uv: ["deepagents-code", "deepagents-acp"] })).toBe(
			'uv tool install -U deepagents-code --with "deepagents-acp"',
		);
	});

	it("modeNamed reads the agent's own name for a mode, else the fallback; offers says whether it was listed", () => {
		const checked = { modes: [{ id: "auto", name: "Auto mode" }] };
		expect(modeNamed(checked, "auto", "Auto")).toBe("Auto mode");
		expect(modeNamed(checked, "plan", "Plan")).toBe("Plan");
		expect(modeNamed(null, "auto", "Auto")).toBe("Auto");
		expect(offers(checked, "auto")).toBe(true);
		expect(offers(checked, "plan")).toBe(false);
		expect(offers(null, "auto")).toBe(false);
	});

	it("noModeLines and hostLines say what PrismaLens does at each of the four levels", () => {
		const expected = (about: string) => [
			`${about}; PrismaLens asks you whenever the agent asks, except for reads and searches.`,
			`${about}; PrismaLens approves the reads and file changes it asks about and asks you about the rest.`,
			`${about}; PrismaLens's rules review what it asks and leave the rest to you.`,
			`${about}; PrismaLens approves whatever it asks.`,
		];
		expect(LEVELS.map((l) => noModeLines("Local agent")[l](null))).toEqual(expected("Local agent has no modes"));
		expect(LEVELS.map((l) => hostLines("Cursor (legacy)'s modes are not permission levels")[l](null))).toEqual(
			expected("Cursor (legacy)'s modes are not permission levels"),
		);
	});
});

describe("built-in agents", () => {
	it("lists the eight registered agents in their declared order and resolves by id", () => {
		expect(agents().map((a) => a.id)).toEqual([
			"agent.opencode",
			"agent.claude-code",
			"agent.codex",
			"agent.cursor",
			"agent.antigravity",
			"agent.copilot",
			"agent.grok",
			"agent.local",
		]);
		expect(providers.resolve("agent.claude-code")).toMatchObject({ ok: true, provider: { launch: "claude-code" } });
	});

	it("are each named after the launch row they run", () => {
		expect(agents().map((a) => a.id)).toEqual(agents().map((a) => `agent.${a.launch}`));
	});

	it("Claude Code's full-access line follows whether the check listed Bypass Permissions", () => {
		const line = providers.resolve("agent.claude-code");
		if (!line.ok) throw new Error(line.reason);
		const full = (line.provider as ReturnType<typeof agents>[number]).facts.lines["full-access"];
		expect(full(null)).toBe("Claude Code runs in Bypass Permissions, or Accept Edits where your settings turn it off.");
		expect(full({ modes: [{ id: "acceptEdits", name: "Accept Edits" }] })).toBe(
			"Claude Code runs in Accept Edits: your settings turn Bypass Permissions off.",
		);
	});

	it("Codex explains its edit mode when the check offers or omits workspace write", () => {
		const row = providers.resolve("agent.codex");
		if (!row.ok) throw new Error(row.reason);
		const facts = (row.provider as ReturnType<typeof agents>[number]).facts;
		const withWrite = { modes: [{ id: "workspace-write", name: "Workspace access" }] };
		const withoutWrite = { modes: [{ id: "read-only", name: "Ask first" }] };
		expect(facts.lines["auto-edits"](withWrite)).toBe("Codex runs in Workspace access.");
		expect(facts.lines["auto-edits"](withoutWrite)).toBe("Codex runs in Ask first, the same mode as Ask always on this version.");
		expect(facts.lines["auto-edits"](null)).toBe("Codex runs in Workspace write, or Ask for approval on a version without it.");
		expect(facts.ownSettingsNote?.(withWrite)).toBeNull();
		expect(facts.ownSettingsNote?.(withoutWrite)).toBe("This codex-acp runs Ask always and Auto-accept edits in the same mode, Ask for approval; edits inside the copy need no ask.");
	});
});

describe("each agent's Auto line says who reviews", () => {
	const RULES = "PrismaLens's rules review what it asks and leave the rest to you.";
	const claudeNamed = { modes: [{ id: "auto", name: "Auto mode" }, { id: "acceptEdits", name: "Accept Edits mode" }] };

	it.each([
		["agent.opencode", null, `The level decides what runs and overrides OpenCode's own permission rules; ${RULES}`],
		[
			"agent.claude-code",
			null,
			"Claude Code runs in Auto, its own reviewer; with a model that has none it runs Accept Edits and PrismaLens's rules review what it asks.",
		],
		[
			"agent.claude-code",
			claudeNamed,
			"Claude Code runs in Auto mode, its own reviewer; with a model that has none it runs Accept Edits mode and PrismaLens's rules review what it asks.",
		],
		["agent.codex", null, "Codex runs in Approve for me, its own reviewer; what it still asks waits for you."],
		[
			"agent.codex",
			{ modes: [{ id: "agent", name: "Agent mode" }] },
			"Codex runs in Agent mode, its own reviewer; what it still asks waits for you.",
		],
		["agent.cursor", null, `Cursor (legacy)'s modes are not permission levels; ${RULES}`],
		[
			"agent.antigravity",
			null,
			"Antigravity runs in Auto, its own reviewer; what it still asks waits for you.",
		],
		["agent.copilot", null, `GitHub Copilot's modes are not permission levels; ${RULES}`],
		["agent.grok", null, `Grok Build has no modes; ${RULES}`],
		["agent.local", null, `Local agent has no modes; ${RULES}`],
	])("%s at Auto, checked modes %j", (id, checked, line) => {
		const row = providers.resolve(id);
		if (!row.ok) throw new Error(row.reason);
		expect((row.provider as ReturnType<typeof agents>[number]).facts.lines.auto(checked)).toBe(line);
	});
});
