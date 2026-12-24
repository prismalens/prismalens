// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { memoryFs } from "./__fixtures__/memory-fs.js";
import { configFingerprint, entriesAt, foundMcpNames, readOnDisk } from "./agent-config.js";

const home = resolve("/home/user");
const repo = resolve(home, "src", "app");
const env = { HOME: home, USERPROFILE: home };
const h = (...p: string[]) => resolve(home, ...p);
const r = (...p: string[]) => resolve(repo, ...p);
const SECRET = "S3NTINEL-secret";

/** Rows as (kind, name, scope, state, path, extras) so a failure reads as a table. */
const rows = (items: ReturnType<typeof readOnDisk>) =>
	items.map((i) => [
		i.kind,
		i.name,
		i.scope,
		i.state,
		i.path,
		...(i.via ? [`via ${i.via}`] : []),
		...(i.transport ? [i.transport] : []),
	]);

describe("readOnDisk (#1180 §3.1)", () => {
	it("Claude Code: global and project files, both MCP scopes as two rows, AGENTS.md only beside no CLAUDE.md", () => {
		const fs = memoryFs({
			[h(".claude", "CLAUDE.md")]: "mine",
			[h(".claude", "skills", "triage", "SKILL.md")]: "x",
			[h(".claude", "skills", "notes", "README.md")]: "not a skill",
			[h(".claude", "settings.json")]: JSON.stringify({
				hooks: { PreToolUse: [] },
				enabledPlugins: { "lint@market": true, "old@market": false },
			}),
			[h(".claude.json")]: JSON.stringify({
				mcpServers: {
					docs: { command: "docs-mcp", args: [SECRET], env: { TOKEN: SECRET } },
				},
				projects: {
					[repo]: { mcpServers: { db: { type: "http", url: `https://${SECRET}@db/x` } } },
				},
			}),
			[r(".mcp.json")]: JSON.stringify({
				mcpServers: { docs: { type: "sse", url: "https://docs/sse", headers: { A: SECRET } } },
			}),
			[r("CLAUDE.md")]: "repo",
			[r("AGENTS.md")]: "skipped: CLAUDE.md is here",
			[resolve(repo, "..", "AGENTS.md")]: "read: no CLAUDE.md beside it",
			[r(".claude", "settings.json")]: JSON.stringify({ hooks: { Stop: [] } }),
		});
		const items = readOnDisk("claude-code", env, repo, fs);
		expect(rows(items)).toEqual([
			["instructions", "CLAUDE.md", "global", "found", h(".claude", "CLAUDE.md")],
			["instructions", "CLAUDE.md", "repo", "found", r("CLAUDE.md")],
			["instructions", "AGENTS.md", "repo", "found", resolve(repo, "..", "AGENTS.md")],
			["skill", "triage", "global", "found", h(".claude", "skills", "triage")],
			["mcp", "docs", "global", "found", h(".claude.json"), "stdio"],
			["mcp", "db", "repo", "in-project", h(".claude.json"), "http"],
			["mcp", "docs", "repo", "in-project", r(".mcp.json"), "sse"],
			["hook", "PreToolUse", "global", "found", h(".claude", "settings.json")],
			["hook", "Stop", "repo", "in-project", r(".claude", "settings.json")],
			["plugin", "lint@market", "global", "found", h(".claude", "settings.json")],
			["plugin", "old@market", "global", "off", h(".claude", "settings.json")],
		]);
		expect(JSON.stringify(items)).not.toContain(SECRET);
		expect(JSON.stringify(items)).not.toContain("docs-mcp");
	});

	it("Claude Code: CLAUDE_CONFIG_DIR moves .claude.json, settings and skills", () => {
		const dir = h("alt");
		const fs = memoryFs({
			[resolve(dir, ".claude.json")]: JSON.stringify({ mcpServers: { alt: { command: "a" } } }),
			[h(".claude.json")]: JSON.stringify({ mcpServers: { ignored: { command: "b" } } }),
			[resolve(dir, "settings.json")]: JSON.stringify({ hooks: { Stop: [] } }),
			[resolve(dir, "skills", "moved", "SKILL.md")]: "x",
			[h(".claude", "skills", "default", "SKILL.md")]: "x",
		});
		expect(rows(readOnDisk("claude-code", { ...env, CLAUDE_CONFIG_DIR: dir }, null, fs))).toEqual([
			["skill", "moved", "global", "found", resolve(dir, "skills", "moved")],
			["mcp", "alt", "global", "found", resolve(dir, ".claude.json"), "stdio"],
			["hook", "Stop", "global", "found", resolve(dir, "settings.json")],
		]);
	});

	it("Codex: the override wins over AGENTS.md, ~/.agents/skills, a disabled server is off, project TOML", () => {
		const fs = memoryFs({
			[h(".codex", "AGENTS.override.md")]: "o",
			[h(".codex", "AGENTS.md")]: "skipped",
			[h(".agents", "skills", "deploy", "SKILL.md")]: "x",
			[h(".codex", "config.toml")]: [
				"[mcp_servers.docs]",
				`command = "docs"`,
				`args = ["${SECRET}"]`,
				"[mcp_servers.old]",
				`command = "old"`,
				"enabled = false",
				"[plugins.review]",
				"enabled = true",
			].join("\n"),
			[r(".codex", "config.toml")]: `[mcp_servers.web]\nurl = "https://web/mcp?key=${SECRET}"\n`,
			[r("AGENTS.md")]: "repo",
		});
		const items = readOnDisk("codex", env, repo, fs);
		expect(rows(items)).toEqual([
			["instructions", "AGENTS.override.md", "global", "found", h(".codex", "AGENTS.override.md")],
			["instructions", "AGENTS.md", "repo", "found", r("AGENTS.md")],
			["skill", "deploy", "global", "found", h(".agents", "skills", "deploy")],
			["mcp", "docs", "global", "found", h(".codex", "config.toml"), "stdio"],
			["mcp", "old", "global", "off", h(".codex", "config.toml"), "stdio"],
			["mcp", "web", "repo", "in-project", r(".codex", "config.toml"), "http"],
			["plugin", "review", "global", "found", h(".codex", "config.toml")],
		]);
		expect(JSON.stringify(items)).not.toContain(SECRET);
	});

	it("Codex: hooks from config.toml and from hooks.json, user and project alike", () => {
		const hook = { hooks: [{ type: "command", command: "x" }] };
		const fs = memoryFs({
			[h(".codex", "config.toml")]: `[[hooks.Stop]]
hooks = [{ type = "command", command = "x" }]
`,
			[h(".codex", "hooks.json")]: JSON.stringify({ hooks: { SessionStart: [hook] } }),
			[r(".codex", "config.toml")]: `[[hooks.PreToolUse]]
hooks = [{ type = "command", command = "x" }]
`,
			[r(".codex", "hooks.json")]: JSON.stringify({ hooks: { UserPromptSubmit: [hook] } }),
		});
		expect(rows(readOnDisk("codex", env, repo, fs).filter((i) => i.kind === "hook"))).toEqual([
			["hook", "Stop", "global", "found", h(".codex", "config.toml")],
			["hook", "PreToolUse", "repo", "in-project", r(".codex", "config.toml")],
			["hook", "SessionStart", "global", "found", h(".codex", "hooks.json")],
			["hook", "UserPromptSubmit", "repo", "in-project", r(".codex", "hooks.json")],
		]);
	});

	it("OpenCode: Claude's files via claude-code only where no AGENTS.md, plugins as a list", () => {
		const fs = memoryFs({
			[h(".claude", "CLAUDE.md")]: "read: no opencode AGENTS.md",
			[h(".claude", "skills", "triage", "SKILL.md")]: "x",
			[h(".config", "opencode", "opencode.jsonc")]: `{
				// comments are allowed
				"mcp": { "docs": { "type": "local", "command": ["docs"], "environment": { "K": "${SECRET}" } } },
			}`,
			[h(".config", "opencode", "opencode.json")]: JSON.stringify({ plugin: ["opencode-wakatime"] }),
			[r("AGENTS.md")]: "repo",
			[r("CLAUDE.md")]: "skipped: AGENTS.md is here",
			[r("opencode.json")]: JSON.stringify({ mcp: { web: { type: "remote", url: "https://w", enabled: false } } }),
		});
		const items = readOnDisk("opencode", env, repo, fs);
		expect(rows(items)).toEqual([
			["instructions", "CLAUDE.md", "global", "found", h(".claude", "CLAUDE.md"), "via claude-code"],
			["instructions", "AGENTS.md", "repo", "found", r("AGENTS.md")],
			["skill", "triage", "global", "found", h(".claude", "skills", "triage"), "via claude-code"],
			["mcp", "docs", "global", "found", h(".config", "opencode", "opencode.jsonc"), "stdio"],
			["mcp", "web", "repo", "off", r("opencode.json"), "http"],
			["plugin", "opencode-wakatime", "global", "found", h(".config", "opencode", "opencode.json")],
		]);
		expect(JSON.stringify(items)).not.toContain(SECRET);
	});

	it("OpenCode: plugins listed in opencode.jsonc, global and in the project", () => {
		const fs = memoryFs({
			[h(".config", "opencode", "opencode.jsonc")]: `{
				// comments are allowed
				"plugin": ["p-global"],
			}`,
			[r("opencode.jsonc")]: JSON.stringify({ plugin: ["p-repo"] }),
		});
		expect(rows(readOnDisk("opencode", env, repo, fs))).toEqual([
			["plugin", "p-global", "global", "found", h(".config", "opencode", "opencode.jsonc")],
			["plugin", "p-repo", "repo", "in-project", r("opencode.jsonc")],
		]);
	});


	it("an agent with no layout reads nothing", () => {
		const fs = memoryFs({ [r(".mcp.json")]: JSON.stringify({ mcpServers: { a: {} } }) });
		expect(readOnDisk("cursor", env, repo, fs)).toEqual([]);
	});
});

describe("foundMcpNames (#1180 R1)", () => {
	const fs = memoryFs({
		[h(".claude.json")]: JSON.stringify({ mcpServers: { docs: {}, prismalens: {} } }),
		[r(".mcp.json")]: JSON.stringify({ mcpServers: { docs: {}, db: {} } }),
	});

	it("names each server once across scopes, project ones only with a project", () => {
		expect(foundMcpNames("claude-code", env, repo, fs)).toEqual(["docs", "prismalens", "db"]);
		expect(foundMcpNames("claude-code", env, null, fs)).toEqual(["docs", "prismalens"]);
	});

	it("leaves out the names the launch sends itself", () => {
		expect(foundMcpNames("claude-code", env, null, fs, ["prismalens"])).toEqual(["docs"]);
	});

	it("keeps a name longer than the display limit whole, for turning it off and for except", () => {
		const long = "m".repeat(201);
		const longFs = memoryFs({ [h(".claude.json")]: JSON.stringify({ mcpServers: { [long]: {}, docs: {} } }) });
		expect([foundMcpNames("claude-code", env, null, longFs), foundMcpNames("claude-code", env, null, longFs, [long])]).toEqual([
			[long, "docs"],
			["docs"],
		]);
	});

	it("names a server that comes after 500 skills, which the bounded view leaves out", () => {
		const skills = Object.fromEntries(
			Array.from({ length: 500 }, (_, i) => [h(".claude", "skills", `s${i}`, "SKILL.md"), "x"]),
		);
		const many = memoryFs({ ...skills, [h(".claude.json")]: JSON.stringify({ mcpServers: { late: {} } }) });
		expect([readOnDisk("claude-code", env, null, many).length, foundMcpNames("claude-code", env, null, many)]).toEqual([
			500,
			["late"],
		]);
	});
});

describe("configFingerprint (#1180 §3.1)", () => {
	const policy = { profile: "own" as const, isolation: null, sharedRevision: "r1", member: true, sharedServers: [] as string[] };
	const files = { [r(".mcp.json")]: JSON.stringify({ mcpServers: { a: {} } }) };

	it("changes when a config file's content, the profile or the shared revision changes, and not otherwise", () => {
		const base = configFingerprint("claude-code", env, repo, policy, memoryFs(files));
		expect(configFingerprint("claude-code", env, repo, policy, memoryFs(files))).toBe(base);
		const edited = memoryFs({ [r(".mcp.json")]: JSON.stringify({ mcpServers: { a: { command: "x" } } }) });
		expect(configFingerprint("claude-code", env, repo, policy, edited)).not.toBe(base);
		expect(configFingerprint("claude-code", env, repo, { ...policy, profile: "clean" }, memoryFs(files))).not.toBe(base);
		expect(configFingerprint("claude-code", env, repo, { ...policy, sharedRevision: "r2" }, memoryFs(files))).not.toBe(base);
	});

	it("is the same for the same project files at two checkout paths", () => {
		const snapshot = resolve(home, "snapshots", "app-1");
		const fs = memoryFs({ ...files, [resolve(snapshot, ".mcp.json")]: files[r(".mcp.json")] as string });
		expect(configFingerprint("claude-code", env, snapshot, policy, fs)).toBe(
			configFingerprint("claude-code", env, repo, policy, fs),
		);
	});

	it("changes when the PrismaLens servers delivered to the agent change", () => {
		const fs = memoryFs(files);
		const base = configFingerprint("claude-code", env, repo, { ...policy, sharedServers: ["web:h1"] }, fs);
		expect([
			configFingerprint("claude-code", env, repo, { ...policy, sharedServers: [] }, fs) === base,
			configFingerprint("claude-code", env, repo, { ...policy, sharedServers: ["web:h2"] }, fs) === base,
			configFingerprint("claude-code", env, repo, { ...policy, sharedServers: ["web:h1"] }, fs) === base,
		]).toEqual([false, false, true]);
	});

	it("differs between two worktrees of one project whose .mcp.json differ", () => {
		const other = resolve(home, "src", "app-wt");
		const fs = memoryFs({ ...files, [resolve(other, ".mcp.json")]: JSON.stringify({ mcpServers: { b: {} } }) });
		expect(configFingerprint("claude-code", env, repo, policy, fs)).not.toBe(
			configFingerprint("claude-code", env, other, policy, fs),
		);
	});
});

describe("readMcpSource (#1180 §3.3)", () => {
	it("normalizes Claude stdio and HTTP entries and an OpenCode command array, naming env keys", async () => {
		const { readMcpSource } = await import("./agent-config.js");
		const fs = memoryFs({
			[h(".claude.json")]: JSON.stringify({ mcpServers: { docs: { command: "docs", args: ["--k", SECRET], env: { TOKEN: SECRET } }, web: { url: "https://u:p@w/x?k=1", headers: { Authorization: SECRET } } } }),
			[h(".config", "opencode", "opencode.json")]: JSON.stringify({ mcp: { db: { type: "local", command: ["db-mcp", "/data"], environment: { PW: SECRET } } } }),
		});
		expect(readMcpSource("claude-code", env, h(".claude.json"), "docs", fs)).toEqual({
			transport: "stdio", command: "docs", args: ["--k", SECRET], url: null, env: ["TOKEN"], headers: [],
		});
		expect(readMcpSource("opencode", env, h(".config", "opencode", "opencode.json"), "db", fs)).toEqual({
			transport: "stdio", command: "db-mcp", args: ["/data"], url: null, env: ["PW"], headers: [],
		});
		expect(readMcpSource("claude-code", env, h(".claude.json"), "web", fs)).toEqual({
			transport: "http", command: null, args: [], url: "https://u:p@w/x?k=1", env: [], headers: ["Authorization"],
		});
		expect(readMcpSource("claude-code", env, r(".mcp.json"), "docs", fs)).toBeNull();
	});
});

describe("entriesAt", () => {
	const OURS = "http://localhost:6474/mcp";
	const user = h(".claude.json");
	const claude = (servers: Record<string, unknown>) =>
		memoryFs({ [user]: JSON.stringify({ mcpServers: servers }) });
	const byName = (found: ReturnType<typeof entriesAt>) => [...found].sort((a, b) => a.name.localeCompare(b.name));
	const found = (name: string, url: string, shared = false) => ({ name, url, shared });

	it.each([
		["127.0.0.1 for localhost", OURS, "http://127.0.0.1:6474/mcp"],
		["[::1] for localhost", OURS, "http://[::1]:6474/mcp"],
		["localhost for 127.0.0.1", "http://127.0.0.1:6474/mcp", "http://localhost:6474/mcp"],
		["[::1] for 127.0.0.1", "http://127.0.0.1:6474/mcp", "http://[::1]:6474/mcp"],
		["a query", OURS, "http://localhost:6474/mcp?key=1"],
		["a trailing slash", OURS, "http://localhost:6474/mcp/"],
		["https's default port, unwritten", "https://localhost:443/mcp", "https://127.0.0.1/mcp"],
	])("matches %s, giving the address as written", (_name, address, url) => {
		expect(entriesAt("claude-code", env, null, [address], claude({ a: { type: "http", url } }))).toEqual([found("a", url)]);
	});

	it.each([
		["another port", { url: "http://localhost:6475/mcp" }],
		["a longer last segment", { url: "http://localhost:6474/mcp2" }],
		["a path under it", { url: "http://localhost:6474/mcp/x" }],
		["a run's own tools on the same port", { url: "http://localhost:6474/api/mcp/runs/r1" }],
		["a relayed server on the same port", { url: "http://localhost:6474/api/mcp/runs/r1/servers/s1" }],
		["another host", { url: "http://evil.test:6474/mcp" }],
		["the address only inside a query", { url: "http://evil.test/?u=http://localhost:6474/mcp" }],
		["a command server", { command: "node", args: [OURS] }],
		["a malformed address", { url: "localhost:6474/mcp" }],
	])("does not match %s, beside one that does", (_name, def) => {
		const fs = claude({ ours: { url: OURS }, not: def });
		expect(entriesAt("claude-code", env, null, [OURS], fs)).toEqual([found("ours", OURS)]);
	});

	it("reads Claude Code's user, local project and .mcp.json scopes", () => {
		const fs = memoryFs({
			[user]: JSON.stringify({
				mcpServers: { u: { url: `${OURS}?u` } },
				projects: { [repo]: { mcpServers: { p: { url: `${OURS}?p` } } } },
			}),
			[r(".mcp.json")]: JSON.stringify({ mcpServers: { m: { url: `${OURS}?m` } } }),
		});
		expect(byName(entriesAt("claude-code", env, repo, [OURS], fs))).toEqual([
			found("m", `${OURS}?m`),
			found("p", `${OURS}?p`),
			found("u", `${OURS}?u`),
		]);
	});

	it("reads Codex's user and project files and CODEX_CONFIG", () => {
		const fs = memoryFs({
			[h(".codex", "config.toml")]: `[mcp_servers.u]\nurl = "${OURS}?u"\n`,
			[r(".codex", "config.toml")]: `[mcp_servers.p]\nurl = "${OURS}?p"\n`,
		});
		const held = { ...env, CODEX_CONFIG: JSON.stringify({ mcp_servers: { c: { url: `${OURS}?c` } } }) };
		expect(byName(entriesAt("codex", held, repo, [OURS], fs))).toEqual([
			found("c", `${OURS}?c`),
			found("p", `${OURS}?p`),
			found("u", `${OURS}?u`),
		]);
	});

	it.each([
		["a different address", { url: "http://other.test/mcp" }],
		["a command", { command: "node" }],
	])("says a name is shared when another file gives it %s", (_name, def) => {
		const fs = memoryFs({
			[user]: JSON.stringify({ mcpServers: { a: { url: OURS } } }),
			[r(".mcp.json")]: JSON.stringify({ mcpServers: { a: def } }),
		});
		expect(entriesAt("claude-code", env, repo, [OURS], fs)).toEqual([found("a", OURS, true)]);
	});

	it.each([
		["is also PrismaLens's", { url: "http://127.0.0.1:6474/mcp" }, [found("a", "http://127.0.0.1:6474/mcp"), found("a", OURS)]],
		["carries neither an address nor a command", { enabled: true }, [found("a", OURS)]],
	])("does not say a name is shared when its other definition %s", (_name, def, expected) => {
		const fs = memoryFs({
			[user]: JSON.stringify({ mcpServers: { a: { url: OURS } } }),
			[r(".mcp.json")]: JSON.stringify({ mcpServers: { a: def } }),
		});
		const got = entriesAt("claude-code", env, repo, [OURS], fs);
		expect([...got].sort((x, y) => x.url.localeCompare(y.url))).toEqual(expected);
	});

	it("skips a broken config file without throwing and still reads the others", () => {
		const broken = memoryFs({ [user]: "{not json", [r(".mcp.json")]: "[" });
		expect(entriesAt("claude-code", env, repo, [OURS], broken)).toEqual([]);
		const fs = memoryFs({ [user]: "{not json", [r(".mcp.json")]: JSON.stringify({ mcpServers: { m: { url: OURS } } }) });
		expect(entriesAt("claude-code", env, repo, [OURS], fs)).toEqual([found("m", OURS)]);
	});
});
