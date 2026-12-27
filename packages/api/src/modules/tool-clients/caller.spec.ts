// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import type { Receipt } from "../../infrastructure/dispatch/harness-receipt.js";
import { type CallerHost, type CallerProcess, isInsideAgent, type MarkPresence } from "./caller.js";

const T = 1_700_000_000_000;
const PORTS = { clientPort: 50_123, serverPort: 4_000 };
const SELF = 900;
const CALLER = 500;

/** A Windows process: `at` is ms after T, and `birth` is the matching FILETIME. */
function proc(pid: number, parent: number, name: string, at: number, over: Partial<CallerProcess> = {}): CallerProcess {
	const created = T + at;
	const birth = String((BigInt(created) + 11_644_473_600_000n) * 10_000n);
	return { pid, parent, name, created, birth, ...over };
}
const explorer = proc(100, 4, "explorer.exe", 1_000);
const app = proc(SELF, 100, "node.exe", 5_000);

interface World {
	platform?: NodeJS.Platform;
	table: CallerProcess[];
	owners?: number[];
	marks?: Record<number, MarkPresence>;
	agents?: Receipt[];
	fail?: "owners" | "processes" | "mark";
	/** The one process whose mark read is rejected. */
	failMarkOf?: number;
	/** Filled with each pid whose mark was read. */
	looked?: number[];
}

function inside(world: World) {
	const host: CallerHost = {
		platform: world.platform ?? "win32",
		owners: async (clientPort, serverPort) => {
			if (world.fail === "owners") throw new Error("owners failed");
			if (clientPort !== PORTS.clientPort || serverPort !== PORTS.serverPort) return [];
			return world.owners ?? [CALLER];
		},
		processes: async () => {
			if (world.fail === "processes") throw new Error("processes failed");
			return world.table;
		},
		mark: async (p) => {
			world.looked?.push(p.pid);
			if (world.fail === "mark" || world.failMarkOf === p.pid) throw new Error("mark failed");
			return world.marks?.[p.pid] ?? "absent";
		},
	};
	return isInsideAgent(host, PORTS, { self: SELF, agents: world.agents ?? [] });
}

const receipt = (p: CallerProcess, over: Partial<Receipt> = {}): Receipt => ({
	pid: p.pid,
	startedAt: p.created + 20,
	rootCreated: p.created,
	...over,
});

/** The person's own terminal tab: caller, shell, terminal, explorer. */
const terminal = proc(200, 100, "WindowsTerminal.exe", 10_000);
const shell = proc(300, 200, "pwsh.exe", 20_000);
const caller = proc(CALLER, 300, "node.exe", 30_000);
const clean = [explorer, app, terminal, shell, caller];

describe("isInsideAgent on Windows: no sign", () => {
	it("is false for a clean chain, after reading the mark of the caller and its shell only", async () => {
		const looked: number[] = [];
		expect(await inside({ table: clean, looked })).toBe(false);
		expect([...new Set(looked)].sort((a, b) => a - b)).toEqual([300, CALLER]);
	});

	it.each(["cmd.exe", "powershell.exe", "pwsh.exe", "bash.exe", "Code.exe"])("is false for a clean chain through %s under explorer", async (name) => {
		expect(await inside({ table: [explorer, app, proc(300, 100, name, 20_000), caller] })).toBe(false);
	});

	it("is false for a chain broken by a dead parent", async () => {
		expect(await inside({ table: [explorer, app, shell, caller] })).toBe(false);
	});

	it("is false when the only mark is on a parent born after its child", async () => {
		const reused = proc(300, 100, "pwsh.exe", 40_000);
		expect(await inside({ table: [explorer, app, reused, caller], marks: { 300: "present" } })).toBe(false);
	});

	it.each([CALLER, 300])("is false for an unknown mark on process %i", async (pid) => {
		expect(await inside({ table: clean, marks: { [pid]: "unknown" } })).toBe(false);
	});

	it("is false when the connection has no owner", async () => {
		expect(await inside({ table: clean, owners: [], marks: { [CALLER]: "present" } })).toBe(false);
	});

	it("is false for two owners with no sign", async () => {
		const other = proc(501, 300, "node.exe", 31_000);
		expect(await inside({ table: [...clean, other], owners: [CALLER, 501] })).toBe(false);
	});

	it.each(["owners", "processes"] as const)("is false, without throwing, when the read of %s is rejected for a marked caller", async (fail) => {
		expect(await inside({ table: clean, marks: { [CALLER]: "present" }, fail })).toBe(false);
	});

	it("is false, without throwing, when every mark read is rejected and no agent runs", async () => {
		expect(await inside({ table: clean, fail: "mark" })).toBe(false);
	});
});

describe("isInsideAgent on Windows: inside", () => {
	// An agent under this app, its shell, and the caller it started.
	const agent = proc(600, SELF, "claude.exe", 70_000);
	const tool = proc(700, 600, "cmd.exe", 80_000);
	const inner = proc(CALLER, 700, "node.exe", 90_000);

	it("is true when the caller is a running agent", async () => {
		const own = proc(CALLER, SELF, "claude.exe", 70_000);
		expect(await inside({ table: [explorer, app, own], agents: [receipt(own)] })).toBe(true);
	});

	it("is true when a living parent is a running agent", async () => {
		expect(await inside({ table: [explorer, app, agent, tool, inner], agents: [receipt(agent)] })).toBe(true);
	});

	it("does not take a later process with the agent's number for it", async () => {
		const stale = receipt(agent, { startedAt: agent.created - 3_600_000, rootCreated: agent.created - 3_600_000 });
		const table = [explorer, app, terminal, proc(600, 200, "pwsh.exe", 70_000), proc(CALLER, 600, "node.exe", 90_000)];
		expect(await inside({ table, agents: [stale] })).toBe(false);
	});

	it("is true when the caller's dead parent is in an agent's recorded tree", async () => {
		const agents = [receipt(agent, { tree: [{ pid: 700, created: tool.created }] })];
		expect(await inside({ table: [explorer, app, agent, inner], agents })).toBe(true);
	});

	it("is true when the caller is in an agent's recorded tree and its parent is gone", async () => {
		const agents = [receipt(agent, { tree: [{ pid: CALLER, created: inner.created }] })];
		expect(await inside({ table: [explorer, app, agent, inner], agents })).toBe(true);
	});

	it("is false when the dead parent is in no recorded tree", async () => {
		const agents = [receipt(agent, { tree: [{ pid: 701, created: tool.created }] })];
		expect(await inside({ table: [explorer, app, agent, inner], agents })).toBe(false);
	});

	it.each([CALLER, 300])("is true with the mark on process %i and no agent running", async (pid) => {
		expect(await inside({ table: clean, marks: { [pid]: "present" } })).toBe(true);
	});

	it("is true with the mark on the caller when the running agents are others", async () => {
		expect(await inside({ table: clean, marks: { [CALLER]: "present" }, agents: [receipt(agent)] })).toBe(true);
	});

	it("is true with the mark on the caller of a broken chain", async () => {
		expect(await inside({ table: [explorer, app, inner], marks: { [CALLER]: "present" } })).toBe(true);
	});

	it("is true when one of two owners is in an agent's tree", async () => {
		const table = [...clean, agent, tool, proc(501, 700, "node.exe", 90_000)];
		expect(await inside({ table, owners: [CALLER, 501], agents: [receipt(agent)] })).toBe(true);
	});

	it("is true when only the second of two owners has the mark", async () => {
		const table = [...clean, proc(501, 300, "node.exe", 31_000)];
		expect(await inside({ table, owners: [CALLER, 501], marks: { 501: "present" } })).toBe(true);
	});

	it("is true for a caller in an agent's tree when every mark read is rejected", async () => {
		expect(await inside({ table: [explorer, app, agent, tool, inner], agents: [receipt(agent)], fail: "mark" })).toBe(true);
	});

	it("is true for a marked parent when the caller's mark read is rejected", async () => {
		expect(await inside({ table: clean, failMarkOf: CALLER, marks: { 300: "present" } })).toBe(true);
	});
});

describe("isInsideAgent on Windows: where signs stop", () => {
	const agent = proc(600, SELF, "claude.exe", 70_000);
	const late = proc(200, 600, "WindowsTerminal.exe", 80_000);
	const tab = proc(300, 200, "pwsh.exe", 90_000);
	const inTab = proc(CALLER, 300, "node.exe", 95_000);

	it.each(["WindowsTerminal.exe", "gnome-terminal-server", "tmux: server"])("is false in a clean tab of a marked %s that an agent started", async (name) => {
		const table = [explorer, app, agent, { ...late, name }, tab, inTab];
		expect(await inside({ table, agents: [receipt(agent)], marks: { 200: "present", 600: "present" } })).toBe(false);
	});

	it("is false in a tab of a terminal that is itself marked and a running agent", async () => {
		const table = [explorer, app, { ...late, parent: 100 }, tab, inTab];
		expect(await inside({ table, agents: [receipt(late)], marks: { 200: "present" } })).toBe(false);
	});

	it("is true for a marked process in the person's own terminal", async () => {
		expect(await inside({ table: clean, marks: { [CALLER]: "present" } })).toBe(true);
	});

	it("ignores a mark on explorer", async () => {
		expect(await inside({ table: clean, marks: { 100: "present" } })).toBe(false);
	});

	it("is false for a shell under this app when this app is marked and is an agent's process", async () => {
		const table = [explorer, app, proc(300, SELF, "pwsh.exe", 20_000), caller];
		expect(await inside({ table, agents: [receipt(app)], marks: { [SELF]: "present", 100: "present" } })).toBe(false);
	});

	it("is false for a shell under this app when what started this app is marked and is an agent", async () => {
		const starter = proc(800, 100, "claude.exe", 2_000);
		const table = [explorer, starter, { ...app, parent: 800 }, proc(300, SELF, "pwsh.exe", 20_000), caller];
		expect(await inside({ table, agents: [receipt(starter)], marks: { 800: "present" } })).toBe(false);
	});
});

describe.each(["linux", "darwin"] as const)("isInsideAgent on %s", (platform) => {
	const unix = (pid: number, parent: number, name: string, at: number, group = pid) =>
		proc(pid, parent, name, at, { group, birth: String(88_000 + at / 10) });
	const init = unix(1, 0, "systemd", 0);
	const self = unix(SELF, 1, "node", 5_000);
	const agent = unix(600, SELF, "claude", 70_000);

	it("is true when a parent is a running agent", async () => {
		const table = [init, self, agent, unix(700, 600, "sh", 80_000), unix(CALLER, 700, "node", 90_000)];
		expect(await inside({ platform, table, agents: [receipt(agent)] })).toBe(true);
	});

	it("is true when a process group is a running agent's pid, its leader gone", async () => {
		const table = [init, self, unix(CALLER, 1, "node", 90_000, 600)];
		expect(await inside({ platform, table, agents: [receipt(agent)] })).toBe(true);
	});

	it("is true for a caller in an agent's group when every mark read is rejected", async () => {
		const table = [init, self, unix(CALLER, 1, "node", 90_000, 600)];
		expect(await inside({ platform, table, agents: [receipt(agent)], fail: "mark" })).toBe(true);
	});

	it("is false in a tab of a terminal that an agent started", async () => {
		const table = [init, self, agent, unix(200, 600, "tmux: server", 80_000), unix(300, 200, "bash", 90_000), unix(CALLER, 300, "node", 95_000)];
		expect(await inside({ platform, table, agents: [receipt(agent)] })).toBe(false);
	});

	it("is false for a clean terminal chain", async () => {
		const table = [init, self, unix(200, 1, "gnome-terminal-server", 10_000), unix(300, 200, "bash", 20_000), unix(CALLER, 300, "node", 30_000)];
		expect(await inside({ platform, table, agents: [receipt(agent)] })).toBe(false);
	});

	it("is false for a clean desktop chain", async () => {
		const table = [init, self, unix(300, 1, "code", 20_000), unix(CALLER, 300, "node", 30_000)];
		expect(await inside({ platform, table })).toBe(false);
	});

	it("is false under a program that carries the Windows desktop's name", async () => {
		const table = [init, self, unix(300, 1, "explorer.exe", 20_000), unix(CALLER, 300, "node", 30_000)];
		expect(await inside({ platform, table })).toBe(false);
	});

	it("is false for a shell under this app, though this app's group is an agent's", async () => {
		const table = [init, unix(SELF, 1, "node", 5_000, 600), unix(300, SELF, "bash", 20_000), unix(CALLER, 300, "node", 30_000, 300)];
		expect(await inside({ platform, table, agents: [receipt(agent)] })).toBe(false);
	});
});
