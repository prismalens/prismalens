// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import type { Receipt } from "../../infrastructure/dispatch/harness-receipt.js";
import { type CallerHost, type CallerProcess, identifyCaller, type MarkPresence } from "./caller.js";

const T = 1_700_000_000_000;
const PORTS = { clientPort: 50_123, serverPort: 4_000 };
/** The first agent ran a minute after T; people's programs below are older unless a case says so. */
const FIRST_AGENT = T + 60_000;
const SELF = 900;
const CALLER = 500;

/** A Windows process: `at` is ms after T, and `birth` is the matching FILETIME. */
function proc(pid: number, parent: number, name: string, at: number, over: Partial<CallerProcess> = {}): CallerProcess {
	const created = T + at;
	const birth = String((BigInt(created) + 11_644_473_600_000n) * 10_000n);
	return { pid, parent, name, created, birth, session: 1, ...over };
}
const explorer = proc(100, 4, "explorer.exe", 1_000);
const app = proc(SELF, 100, "node.exe", 5_000);

interface World {
	platform?: NodeJS.Platform;
	table: CallerProcess[];
	owners?: number[] | number[][];
	marks?: Record<number, MarkPresence>;
	agents?: Receipt[];
	firstAgentAt?: number | null;
	fail?: "owners" | "second owners" | "processes" | "mark";
}

function identify(world: World) {
	let asked = 0;
	const answers = world.owners ?? [CALLER];
	const host: CallerHost = {
		platform: world.platform ?? "win32",
		owners: async (clientPort, serverPort) => {
			asked++;
			if (world.fail === "owners" || (world.fail === "second owners" && asked > 1)) throw new Error("owners failed");
			if (clientPort !== PORTS.clientPort || serverPort !== PORTS.serverPort) return [];
			if (!Array.isArray(answers[0])) return answers as number[];
			const turns = answers as number[][];
			return turns[Math.min(asked, turns.length) - 1] as number[];
		},
		processes: async () => {
			if (world.fail === "processes") throw new Error("processes failed");
			return world.table;
		},
		mark: async (p) => {
			if (world.fail === "mark") throw new Error("mark failed");
			return world.marks?.[p.pid] ?? "absent";
		},
	};
	return identifyCaller(host, PORTS, {
		self: SELF,
		agents: world.agents ?? [],
		firstAgentAt: world.firstAgentAt === undefined ? FIRST_AGENT : world.firstAgentAt,
	});
}

const receipt = (p: CallerProcess, over: Partial<Receipt> = {}): Receipt => ({
	pid: p.pid,
	startedAt: p.created + 20,
	rootCreated: p.created,
	...over,
});

const INSIDE = { inside: true };
const UNKNOWN = { inside: false, origin: "unknown" };

/** The person's own terminal tab: caller, shell, terminal, explorer. */
const terminal = proc(200, 100, "WindowsTerminal.exe", 10_000);
const shell = proc(300, 200, "pwsh.exe", 20_000);
const caller = proc(CALLER, 300, "node.exe", 30_000);
const clean = [explorer, app, terminal, shell, caller];
const PERSON = { inside: false, origin: "terminal", program: "WindowsTerminal.exe" };

describe("identifyCaller on Windows: a placed caller", () => {
	it("names the terminal in the chain", async () => {
		expect(await identify({ table: clean })).toEqual(PERSON);
	});

	it("is placed when no agent has run yet", async () => {
		expect(await identify({ table: clean, firstAgentAt: null })).toEqual(PERSON);
	});

	it.each(["cmd.exe", "powershell.exe", "pwsh.exe", "bash.exe"])("takes %s straight under explorer as a terminal", async (name) => {
		const table = [explorer, app, proc(300, 100, name, 20_000), caller];
		expect(await identify({ table })).toEqual({ inside: false, origin: "terminal", program: name });
	});

	it("takes a program under explorer that is no terminal or shell as desktop, and names it", async () => {
		const table = [explorer, app, proc(300, 100, "Code.exe", 20_000), caller];
		expect(await identify({ table })).toEqual({ inside: false, origin: "desktop", program: "Code.exe" });
	});

	it("takes a shell that is not straight under explorer as desktop", async () => {
		const table = [explorer, app, proc(200, 100, "Code.exe", 10_000), shell, caller];
		expect(await identify({ table })).toEqual({ inside: false, origin: "desktop", program: "Code.exe" });
	});
});

describe("identifyCaller on Windows: anything else is unknown", () => {
	it("a chain broken by a dead parent", async () => {
		expect(await identify({ table: [explorer, app, shell, caller] })).toEqual(UNKNOWN);
	});

	it("a parent born after its child, even one sitting under explorer", async () => {
		const reused = proc(300, 100, "pwsh.exe", 40_000);
		expect(await identify({ table: [explorer, app, reused, caller] })).toEqual(UNKNOWN);
	});

	it.each([CALLER, 300])("a single unknown mark, on process %i", async (pid) => {
		expect(await identify({ table: clean, marks: { [pid]: "unknown" } })).toEqual(UNKNOWN);
	});

	it.each([CALLER, 300, 200])("another session, on process %i", async (pid) => {
		const table = clean.map((p) => (p.pid === pid ? { ...p, session: 2 } : p));
		expect(await identify({ table })).toEqual(UNKNOWN);
	});

	it.each([0, 1])("a topmost program as new as the first agent, %i ms after it", async (after) => {
		const firstAgentAt = terminal.created - after;
		expect(await identify({ table: clean, firstAgentAt })).toEqual(UNKNOWN);
	});

	it("places a topmost program 1 ms older than the first agent, whatever runs below it", async () => {
		expect(await identify({ table: clean, firstAgentAt: terminal.created + 1 })).toEqual(PERSON);
	});

	it("no owner", async () => {
		expect(await identify({ table: clean, owners: [] })).toEqual(UNKNOWN);
	});

	it("two owners, neither an agent's", async () => {
		const other = proc(501, 300, "node.exe", 31_000);
		expect(await identify({ table: [...clean, other], owners: [CALLER, 501] })).toEqual(UNKNOWN);
	});

	it("two owners that became one by the second look", async () => {
		const other = proc(501, 300, "node.exe", 31_000);
		expect(await identify({ table: [...clean, other], owners: [[CALLER, 501], [CALLER]] })).toEqual(UNKNOWN);
	});

	it.each([[[]], [[501]], [[CALLER, 501]]])("an owner that became %j by the second look", async (second) => {
		const other = proc(501, 300, "node.exe", 31_000);
		expect(await identify({ table: [...clean, other], owners: [[CALLER], second] })).toEqual(UNKNOWN);
	});

	it.each(["owners", "second owners", "processes", "mark"] as const)("a rejected read of %s, without throwing", async (fail) => {
		expect(await identify({ table: clean, fail })).toEqual(UNKNOWN);
	});
});

describe("identifyCaller on Windows: inside", () => {
	// An agent under this app, its shell, and the caller it started.
	const agent = proc(600, SELF, "claude.exe", 70_000);
	const tool = proc(700, 600, "cmd.exe", 80_000);
	const inner = proc(CALLER, 700, "node.exe", 90_000);

	it("the caller is a recorded agent", async () => {
		const self = proc(CALLER, SELF, "claude.exe", 70_000);
		expect(await identify({ table: [explorer, app, self], agents: [receipt(self)] })).toEqual(INSIDE);
	});

	it("a living parent is a recorded agent", async () => {
		const table = [explorer, app, agent, tool, inner];
		expect(await identify({ table, agents: [receipt(agent)] })).toEqual(INSIDE);
	});

	it("does not take a later process with the agent's number for it", async () => {
		const stale = receipt(agent, { startedAt: agent.created - 3_600_000, rootCreated: agent.created - 3_600_000 });
		const table = [explorer, app, terminal, proc(600, 200, "pwsh.exe", 70_000), proc(CALLER, 600, "node.exe", 90_000)];
		expect(await identify({ table, agents: [stale] })).toEqual(PERSON);
	});

	it("the caller's dead parent is in an agent's recorded tree", async () => {
		const table = [explorer, app, agent, inner];
		const agents = [receipt(agent, { tree: [{ pid: 700, created: tool.created }] })];
		expect(await identify({ table, agents })).toEqual(INSIDE);
	});

	it("is unknown when the dead parent is in no recorded tree", async () => {
		const table = [explorer, app, agent, inner];
		const agents = [receipt(agent, { tree: [{ pid: 701, created: tool.created }] })];
		expect(await identify({ table, agents })).toEqual(UNKNOWN);
	});

	it.each([CALLER, 300])("the mark is on process %i and no agent is recorded", async (pid) => {
		expect(await identify({ table: clean, marks: { [pid]: "present" } })).toEqual(INSIDE);
	});

	it("the mark is on the caller and the recorded agents are others", async () => {
		const agents = [receipt(proc(600, SELF, "claude.exe", 70_000))];
		expect(await identify({ table: clean, marks: { [CALLER]: "present" }, agents })).toEqual(INSIDE);
	});

	it("the mark is on the caller of a broken chain", async () => {
		expect(await identify({ table: [explorer, app, inner], marks: { [CALLER]: "present" } })).toEqual(INSIDE);
	});

	it("one of two owners is an agent's process", async () => {
		const table = [...clean, agent, tool, proc(501, 700, "node.exe", 90_000)];
		expect(await identify({ table, owners: [CALLER, 501], agents: [receipt(agent)] })).toEqual(INSIDE);
	});
});

describe("identifyCaller on Windows: where signs stop", () => {
	const agent = proc(600, SELF, "claude.exe", 70_000, {});
	const late = proc(200, 600, "WindowsTerminal.exe", 80_000);
	const tab = proc(300, 200, "pwsh.exe", 90_000);
	const inTab = proc(CALLER, 300, "node.exe", 95_000);

	it.each(["WindowsTerminal.exe", "gnome-terminal-server", "tmux: server"])(
		"a clean tab of %s that an agent started is not inside and has an unknown origin",
		async (name) => {
			const table = [explorer, app, agent, { ...late, name }, tab, inTab];
			expect(await identify({ table, agents: [receipt(agent)], marks: { 200: "present", 600: "present" } })).toEqual(UNKNOWN);
		},
	);

	it("a marked process in the person's own terminal is inside", async () => {
		expect(await identify({ table: clean, marks: { [CALLER]: "present" } })).toEqual(INSIDE);
	});

	it("ignores a mark on explorer", async () => {
		expect(await identify({ table: clean, marks: { 100: "present" } })).toEqual(PERSON);
	});

	it("a shell under this app is not inside when this app is marked and is an agent's process", async () => {
		const table = [explorer, app, proc(300, SELF, "pwsh.exe", 20_000), caller];
		expect(await identify({ table, agents: [receipt(app)], marks: { [SELF]: "present", 100: "present" } })).toEqual(UNKNOWN);
	});

	it("a shell under this app is not inside when what started this app is marked and is an agent", async () => {
		const starter = proc(800, 100, "claude.exe", 2_000);
		const table = [explorer, starter, { ...app, parent: 800 }, proc(300, SELF, "pwsh.exe", 20_000), caller];
		expect(await identify({ table, agents: [receipt(starter)], marks: { 800: "present" } })).toEqual(UNKNOWN);
	});
});

describe.each(["linux", "darwin"] as const)("identifyCaller on %s", (platform) => {
	const unix = (pid: number, parent: number, name: string, at: number, group = pid) =>
		proc(pid, parent, name, at, { group, session: undefined, birth: String(88_000 + at / 10) });
	const init = unix(1, 0, "systemd", 0);
	const self = unix(SELF, 1, "node", 5_000);
	const agent = unix(600, SELF, "claude", 70_000);

	it("is inside when a parent is a recorded agent", async () => {
		const table = [init, self, agent, unix(700, 600, "sh", 80_000), unix(CALLER, 700, "node", 90_000)];
		expect(await identify({ platform, table, agents: [receipt(agent)] })).toEqual(INSIDE);
	});

	it("is inside when a hop's process group is a recorded agent's pid, its leader gone", async () => {
		const table = [init, self, unix(CALLER, 1, "node", 90_000, 600)];
		expect(await identify({ platform, table, agents: [receipt(agent)] })).toEqual(INSIDE);
	});

	it("is not inside in a tab of a terminal that an agent started", async () => {
		const table = [init, self, agent, unix(200, 600, "tmux: server", 80_000), unix(300, 200, "bash", 90_000), unix(CALLER, 300, "node", 95_000)];
		expect(await identify({ platform, table, agents: [receipt(agent)] })).toEqual(UNKNOWN);
	});

	it("is unknown, never terminal, for a clean terminal chain", async () => {
		const table = [init, self, unix(200, 1, "gnome-terminal-server", 10_000), unix(300, 200, "bash", 20_000), unix(CALLER, 300, "node", 30_000)];
		expect(await identify({ platform, table, agents: [receipt(agent)] })).toEqual(UNKNOWN);
	});

	it("is unknown, never desktop, for a clean desktop chain", async () => {
		const table = [init, self, unix(300, 1, "code", 20_000), unix(CALLER, 300, "node", 30_000)];
		expect(await identify({ platform, table })).toEqual(UNKNOWN);
	});

	it("is unknown under a program that carries the Windows desktop's name", async () => {
		const table = [init, self, unix(300, 1, "explorer.exe", 20_000), unix(CALLER, 300, "node", 30_000)];
		expect(await identify({ platform, table })).toEqual(UNKNOWN);
	});

	it("is not inside for a shell under this app, though this app's group is an agent's", async () => {
		const table = [init, unix(SELF, 1, "node", 5_000, 600), unix(300, SELF, "bash", 20_000), unix(CALLER, 300, "node", 30_000, 300)];
		expect(await identify({ platform, table, agents: [receipt(agent)] })).toEqual(UNKNOWN);
	});
});
