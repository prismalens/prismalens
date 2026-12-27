// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type OsProcess,
	type Receipt,
	treeOf,
} from "../../infrastructure/dispatch/harness-receipt.js";

/** Whether the agent mark is in a process's environment; `unknown` when that can't be read. */
export type MarkPresence = "present" | "absent" | "unknown";

export interface CallerProcess extends OsProcess {
	/** The exact birth, as the platform gives it: tells a process from a later one with its number. */
	birth: string;
	name: string;
	/** POSIX: the process group. */
	group?: number;
}

/** What the platform tells about processes. Any read may fail. */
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
}

/** One process can serve many windows and tabs, so what started it says nothing about a tab. */
const TERMINALS =
	/^(windowsterminal|openconsole|conhost|wezterm-gui|alacritty|mintty|hyper|tabby|conemu(c?64)?|terminal|iterm2|ghostty|kitty|konsole|gnome-terminal.*|xterm|tmux.*|screen|sshd.*)(\.exe)?$/i;
const DESKTOP = /^explorer\.exe$/i;

interface Chain {
	hops: CallerProcess[];
	/** It ends at a parent that has exited, so who started the last hop is not known from it. */
	orphan: boolean;
}

/** The caller and its living parents, up to this app, the desktop or a terminal, none of them included. */
function chainOf(
	pid: number,
	all: ReadonlyMap<number, CallerProcess>,
	self: number,
): Chain {
	const hops: CallerProcess[] = [];
	let at = all.get(pid);
	while (at) {
		if (at.pid === self || DESKTOP.test(at.name) || TERMINALS.test(at.name))
			return { hops, orphan: false };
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
	return { hops, orphan: true };
}

/**
 * One of the hops is the agent. For an orphan, what was recorded of the agent's tree counts too; not
 * otherwise, because that tree also holds a terminal the agent opened and every tab in it.
 */
function fromAgent(
	{ hops, orphan }: Chain,
	agent: Receipt,
	platform: NodeJS.Platform,
): boolean {
	if (platform !== "win32")
		return hops.some((p) => p.pid === agent.pid || p.group === agent.pid);
	const tree = treeOf(agent, hops);
	return orphan ? tree.length > 0 : tree.some((p) => p.pid === agent.pid);
}

/**
 * Whether a loopback caller is known to come from inside an agent PrismaLens runs. Any one sign is
 * enough. False proves nothing, as when a read fails: the caller then still needs the person's Allow.
 */
export async function isInsideAgent(
	host: CallerHost,
	connection: { clientPort: number; serverPort: number },
	context: CallerContext,
): Promise<boolean> {
	const [owners, list] = await Promise.all([
		host
			.owners(connection.clientPort, connection.serverPort)
			.catch((): number[] => []),
		host.processes().catch((): CallerProcess[] => []),
	]);
	const all = new Map(list.map((p) => [p.pid, p] as const));
	for (const pid of owners) {
		const chain = chainOf(pid, all, context.self);
		if (context.agents.some((a) => fromAgent(chain, a, host.platform)))
			return true;
		for (const p of chain.hops)
			if (
				(await host.mark(p).catch((): MarkPresence => "unknown")) === "present"
			)
				return true;
	}
	return false;
}
