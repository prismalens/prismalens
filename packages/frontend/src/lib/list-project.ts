// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useSyncExternalStore } from "react";

/** The project the thread list is kept to. */
export interface ListProject {
	id: string;
	name: string;
	iconUrl: string | null;
}

let kept: ListProject | null = null;
/** Someone asked to see the list, and nothing has shown it yet. */
let asked = false;
const heard = new Set<() => void>();
const hear = (f: () => void) => {
	heard.add(f);
	return () => heard.delete(f);
};
const tell = () => {
	for (const f of heard) f();
};

export function setListProject(to: ListProject | null) {
	kept = to;
	asked = false;
	tell();
}

/** Keeps the thread list to one project, and has whatever holds the list on this screen show it. */
export function showProjectThreads(project: ListProject) {
	kept = project;
	asked = true;
	tell();
}

/** Like the list's search, it stays while threads are opened, and a reload clears it. */
export const useListProject = () =>
	useSyncExternalStore(
		hear,
		() => kept,
		() => null,
	);

/**
 * Answers an ask to see the list, for the part that `holds` it on this screen. `show`
 * returns true to leave the ask for the part it just brought up.
 */
export function useListAsked(show: () => unknown, holds: () => boolean) {
	const wanted = useSyncExternalStore(
		hear,
		() => asked,
		() => false,
	);
	useEffect(() => {
		if (!wanted || !asked || !holds()) return;
		if (show() === true) return;
		asked = false;
		tell();
	});
}
