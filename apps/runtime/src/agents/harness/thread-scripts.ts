// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

type Open = { script: boolean; stop: () => void };

/** The terminals a person has open in each thread, those that run one of its project's scripts marked. */
const open = new Map<string, Set<Open>>();

/** Answers what to call once the terminal has ended. */
export function onThreadTerminal(threadId: string, terminal: Open): () => void {
	const all = open.get(threadId) ?? new Set();
	open.set(threadId, all.add(terminal));
	return () => {
		all.delete(terminal);
		if (!all.size && open.get(threadId) === all) open.delete(threadId);
	};
}

/** Settling a thread ends its scripts; a shell the person opened stays theirs. */
export function stopThreadScripts(threadIds: readonly string[]): void {
	for (const id of threadIds)
		for (const t of [...(open.get(id) ?? [])]) if (t.script) t.stop();
}

/** Every terminal of a thread whose folder goes: Windows deletes no folder a process stands in. */
export function stopThreadTerminals(threadId: string): void {
	for (const t of [...(open.get(threadId) ?? [])]) t.stop();
}

/** A shell the person opened, which settling leaves. */
export const hasOwnShell = (threadId: string): boolean =>
	[...(open.get(threadId) ?? [])].some((t) => !t.script);

export const hasThreadTerminal = (threadId: string): boolean =>
	open.has(threadId);
