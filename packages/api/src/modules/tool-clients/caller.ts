// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type OsProcess,
	type Receipt,
	treeOf,
} from "../../infrastructure/dispatch/harness-receipt.js";

/** Where a call that isn't from inside came from. It never proves who asked for it; it only words the question to the person. */
export type CallerOrigin = "terminal" | "desktop" | "unknown";

export type Caller =
	| { inside: true }
	| {
			inside: false;
			origin: CallerOrigin;
			/** The terminal's or app's program, when the origin is one. */
			program?: string;
	  };

/** Whether the agent mark is in a process's environment; `unknown` when that can't be read. */
export type MarkPresence = "present" | "absent" | "unknown";

export interface CallerProcess extends OsProcess {
	/** The exact birth, as the platform gives it: tells a process from a later one with its number. */
	birth: string;
	name: string;
	/** Windows: the sign-in session. */
	session?: number;
	/** POSIX: the process group. */
	group?: number;
}

/** What the platform tells about processes. Reads may fail; a failure never makes a caller look placed. */
export interface CallerHost {
	platform: NodeJS.Platform;
	/** The processes holding the client end of this loopback connection. */
	owners(clientPort: number, serverPort: number): Promise<number[]>;
	processes(): Promise<CallerProcess[]>;
	/** Looks for the mark in exactly this process, never in a later one with its number. */
	mark(process: CallerProcess): Promise<MarkPresence>;
}

export interface CallerContext {
	/** This app's own process. */
	self: number;
	/** The agents this app has running. */
	agents: readonly Receipt[];
	/** When an agent first ran on this computer since it started, epoch ms; null when none has. */
	firstAgentAt: number | null;
}

/** One process can serve many windows and tabs, so what started it says nothing about a tab. */
const TERMINALS =
	/^(windowsterminal|openconsole|conhost|wezterm-gui|alacritty|mintty|hyper|tabby|conemu(c?64)?|terminal|iterm2|ghostty|kitty|konsole|gnome-terminal.*|xterm|tmux.*|screen|sshd.*)(\.exe)?$/i;
const SHELLS = /^(cmd|powershell|pwsh|bash|zsh|fish|nu|wsl)(\.exe)?$/i;
const DESKTOP = /^explorer\.exe$/i;

type Chain = {
	hops: CallerProcess[];
	end: "self" | "desktop" | "broken";
};

function chainOf(
	pid: number,
	all: ReadonlyMap<number, CallerProcess>,
	self: number,
): Chain {
	const hops: CallerProcess[] = [];
	let at = all.get(pid);
	while (at) {
		if (at.pid === self) return { hops, end: "self" };
		if (DESKTOP.test(at.name)) return { hops, end: "desktop" };
		hops.push(at);
		const parent = all.get(at.parent);
		// A parent born after its child is a stranger that got a dead parent's number.
		if (
			!parent ||
			BigInt(parent.birth) > BigInt(at.birth) ||
			hops.includes(parent)
		)
			break;
		at = parent;
	}
	return { hops, end: "broken" };
}

/** Descends from an agent of ours, by the live tree or by what was recorded of it. */
function fromAgent(
	near: readonly CallerProcess[],
	all: readonly CallerProcess[],
	agent: Receipt,
	platform: NodeJS.Platform,
): boolean {
	if (platform !== "win32")
		return near.some((p) => p.pid === agent.pid || p.group === agent.pid);
	const tree = new Set(treeOf(agent, all).map((p) => p.pid));
	return near.some((p) => tree.has(p.pid));
}

/**
 * Says whether a loopback caller comes from inside an agent PrismaLens runs, and otherwise what
 * to tell the person about it. Any one sign of an agent is enough for inside; a terminal or an
 * app is named only when every step up to the desktop was read and none was in doubt.
 */
export async function identifyCaller(
	host: CallerHost,
	connection: { clientPort: number; serverPort: number },
	context: CallerContext,
): Promise<Caller> {
	const unknown: Caller = { inside: false, origin: "unknown" };
	const { clientPort, serverPort } = connection;
	const owners = await host.owners(clientPort, serverPort).catch(() => []);
	const list = await host.processes().catch(() => []);
	const all = new Map(list.map((p) => [p.pid, p] as const));
	let placed: Caller = unknown;
	for (const pid of owners) {
		const chain = chainOf(pid, all, context.self);
		const terminal = chain.hops.findIndex((p) => TERMINALS.test(p.name));
		const near = terminal < 0 ? chain.hops : chain.hops.slice(0, terminal);
		if (context.agents.some((a) => fromAgent(near, list, a, host.platform)))
			return { inside: true };
		const marks: MarkPresence[] = [];
		for (const p of chain.hops)
			marks.push(await host.mark(p).catch(() => "unknown" as const));
		if (marks.slice(0, near.length).includes("present"))
			return { inside: true };
		if (marks.every((m) => m === "absent"))
			placed = place(chain, all.get(context.self), context, host.platform);
	}
	if (placed === unknown || owners.length !== 1) return unknown;
	// The connection must still be the same process's: its number may have changed hands meanwhile.
	const after = await host.owners(clientPort, serverPort).catch(() => []);
	return after.length === 1 && after[0] === owners[0] ? placed : unknown;
}

function place(
	{ hops, end }: Chain,
	self: CallerProcess | undefined,
	{ firstAgentAt }: CallerContext,
	platform: NodeJS.Platform,
): Caller {
	const unknown: Caller = { inside: false, origin: "unknown" };
	const top = hops.at(-1);
	if (platform !== "win32" || end !== "desktop" || !top || !self)
		return unknown;
	if (hops.some((p) => p.session !== self.session)) return unknown;
	// An agent can have the desktop open a program, so only one older than every agent is named.
	if (firstAgentAt !== null && top.created >= firstAgentAt) return unknown;
	const terminal = hops.find((p) => TERMINALS.test(p.name)) ?? top;
	return {
		inside: false,
		origin:
			TERMINALS.test(terminal.name) || SHELLS.test(top.name)
				? "terminal"
				: "desktop",
		program: terminal.name,
	};
}
