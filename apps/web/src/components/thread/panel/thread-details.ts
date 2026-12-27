// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext, ThreadLinks } from "@prismalens/wire";

const OS_WORD: Record<ThreadContext["machine"]["os"], string> = {
	windows: "Windows",
	macos: "macOS",
	linux: "Linux",
	other: "",
};

/** The computer a thread works on, by its name and system. */
export function machineName({ machine }: Pick<ThreadContext, "machine">) {
	const os = OS_WORD[machine.os];
	return os ? `${machine.hostName} · ${os}` : machine.hostName;
}

/** Threads and sub-agents it started, and how many run now, from stored links (#1176 D16). */
export function startedCount(links: ThreadLinks | undefined): {
	count: number;
	running: number;
} {
	const started = links?.started ?? [];
	const subagents = links?.subagents ?? [];
	return {
		count: started.length + subagents.length,
		running:
			started.filter((l) => l.state === "running").length +
			subagents.filter((s) => s.state === "running").length,
	};
}
