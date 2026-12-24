// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdir, readFile, readlink } from "node:fs/promises";
import { AGENT_MARK } from "@prismalens/agent-host";
import type { CallerHost, CallerProcess, MarkPresence } from "./caller.js";

/** `/proc` counts process start times in these; the kernel fixes it at 100 a second for user space. */
const TICKS_PER_SECOND = 100;

const port = (address: string | undefined) =>
	Number.parseInt(address?.split(":")[1] ?? "", 16);

async function pids(): Promise<string[]> {
	return (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
}

async function owners(
	clientPort: number,
	serverPort: number,
): Promise<number[]> {
	const inodes = new Set<string>();
	const tables = await Promise.all([
		readFile("/proc/net/tcp", "utf8"),
		// `localhost` may be `::1`; a kernel with IPv6 off has no such file.
		readFile("/proc/net/tcp6", "utf8").catch(() => ""),
	]);
	for (const line of tables.flatMap((t) => t.split("\n").slice(1))) {
		const field = line.trim().split(/\s+/);
		if (
			port(field[1]) === clientPort &&
			port(field[2]) === serverPort &&
			field[9]
		)
			inodes.add(`socket:[${field[9]}]`);
	}
	if (!inodes.size) return [];
	const found: number[] = [];
	for (const pid of await pids()) {
		// Another user's process, or one that has just ended, can't be looked into.
		const files = await readdir(`/proc/${pid}/fd`).catch(() => []);
		for (const file of files) {
			const link = await readlink(`/proc/${pid}/fd/${file}`).catch(() => "");
			if (!inodes.has(link)) continue;
			found.push(Number(pid));
			break;
		}
	}
	return found;
}

/** `/proc/<pid>/stat`: the name (field 2) may hold spaces and parentheses, so the rest is read after its end. */
export function statOf(
	stat: string,
	bootedAt: number,
): Omit<CallerProcess, "pid"> | null {
	const end = stat.lastIndexOf(")");
	const field = stat.slice(end + 2).split(" ");
	const birth = field[19];
	if (end < 0 || !birth || !/^\d+$/.test(birth)) return null;
	return {
		name: stat.slice(stat.indexOf("(") + 1, end),
		parent: Number(field[1]),
		group: Number(field[2]),
		birth,
		created: bootedAt + (Number(birth) * 1_000) / TICKS_PER_SECOND,
	};
}

async function processes(): Promise<CallerProcess[]> {
	const boot = /^btime (\d+)$/m.exec(await readFile("/proc/stat", "utf8"));
	const bootedAt = Number(boot?.[1]) * 1_000;
	const all = await Promise.all(
		(await pids()).map(async (pid) => {
			const text = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
			const stat = statOf(text, bootedAt);
			return stat ? [{ pid: Number(pid), ...stat }] : [];
		}),
	);
	return all.flat();
}

async function mark(process: CallerProcess): Promise<MarkPresence> {
	try {
		const block = await readFile(`/proc/${process.pid}/environ`);
		// Read after it, the birth proves whose environment that was: numbers are not reused backwards.
		const stat = statOf(await readFile(`/proc/${process.pid}/stat`, "utf8"), 0);
		const empty = block.length === 0;
		const present =
			block
				.subarray(0, AGENT_MARK.length + 1)
				.equals(Buffer.from(`${AGENT_MARK}=`)) ||
			block.includes(`\0${AGENT_MARK}=`);
		block.fill(0);
		if (stat?.birth !== process.birth || empty) return "unknown";
		return present ? "present" : "absent";
	} catch {
		return "unknown";
	}
}

export function linuxCallerHost(): CallerHost {
	return { platform: "linux", owners, processes, mark };
}
