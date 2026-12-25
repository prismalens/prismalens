// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AGENT_MARK } from "@prismalens/agent-host";
import type { CallerHost, CallerProcess, MarkPresence } from "./caller.js";

const run = async (file: string, args: string[]): Promise<string> =>
	(
		await promisify(execFile)(file, args, {
			encoding: "utf8",
			timeout: 5_000,
			maxBuffer: 16 * 1024 * 1024,
			env: { PATH: "/usr/sbin:/usr/bin:/bin:/sbin", LC_ALL: "C" },
		})
	).stdout;

/** `lsof -Fpn` output: the processes whose end of the connection starts at `clientPort`. */
export function ownersIn(
	output: string,
	clientPort: number,
	serverPort: number,
): number[] {
	const found = new Set<number>();
	let pid = 0;
	for (const line of output.split("\n")) {
		if (line.startsWith("p")) pid = Number(line.slice(1));
		else if (line.startsWith("n")) {
			const [from, to] = line.slice(1).split("->");
			if (from?.endsWith(`:${clientPort}`) && to?.endsWith(`:${serverPort}`))
				found.add(pid);
		}
	}
	return [...found];
}

/** One line of `ps -axo pid=,ppid=,pgid=,lstart=,comm=`; `lstart` is five words. */
export function processIn(line: string): CallerProcess | null {
	const found =
		/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/.exec(
			line,
		);
	const created = Date.parse(found?.[4] ?? "");
	if (!found || !Number.isFinite(created)) return null;
	return {
		pid: Number(found[1]),
		parent: Number(found[2]),
		group: Number(found[3]),
		created,
		birth: String(created),
		name: (found[5] ?? "").split("/").at(-1) ?? "",
	};
}

const PS = "/bin/ps";
const COLUMNS = "pid=,ppid=,pgid=,lstart=,comm=";

/**
 * `ps -E` prints the environment after the arguments and leaves it out without saying so for a
 * protected program, so a mark it does not show is unknown, never absent.
 */
async function mark(process: CallerProcess): Promise<MarkPresence> {
	const pid = String(process.pid);
	const shown = await run(PS, ["-E", "-ww", "-o", "command=", "-p", pid]);
	const now = processIn(await run(PS, ["-o", COLUMNS, "-p", pid]));
	if (now?.birth !== process.birth) return "unknown";
	return ` ${shown}`.includes(` ${AGENT_MARK}=`) ? "present" : "unknown";
}

export function macCallerHost(): CallerHost {
	return {
		platform: "darwin",
		owners: async (clientPort, serverPort) =>
			ownersIn(
				await run("/usr/sbin/lsof", [
					"-nP",
					"-a",
					`-iTCP:${clientPort}`,
					"-sTCP:ESTABLISHED",
					"-Fpn",
				]),
				clientPort,
				serverPort,
			),
		processes: async () =>
			(await run(PS, ["-axo", COLUMNS]))
				.split("\n")
				.flatMap((line) => processIn(line) ?? []),
		mark,
	};
}
