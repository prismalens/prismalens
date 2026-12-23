// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	runnableCommand,
	type TerminalClientFrame,
} from "@prismalens/contracts";
import { useEffect, useSyncExternalStore } from "react";

/**
 * The terminal's tabs and staged commands, outside React so "Run in terminal"
 * anywhere in the app can reach the panel the layout mounts (#931, #973).
 * A staged command sits in the panel's own line until the user presses Enter;
 * nothing reaches the shell before that.
 */
export interface TerminalTab {
	id: number;
	title: string;
	draft: string;
	/** Undefined while the shell runs; its exit code once it ended. */
	exitCode?: number | null;
	/** The thread or project whose folder the shell starts in; none starts in the home folder. */
	place?: TerminalPlace;
}

export type TerminalPlace = { thread: string } | { project: string };

interface State {
	hosts: number;
	tabs: TerminalTab[];
	active: number | null;
}

/** False when the frame could not be sent (the socket is not open yet). */
type Sender = (frame: TerminalClientFrame) => boolean;

export function createTerminalStore() {
	let state: State = { hosts: 0, tabs: [], active: null };
	let place: TerminalPlace | undefined;
	let nextId = 1;
	const listeners = new Set<() => void>();
	const openListeners = new Set<() => void>();
	const senders = new Map<number, Sender>();
	/** Called once when its tab's shell exits or the tab closes (#1171). */
	const ends = new Map<number, () => void>();
	const end = (id: number) => {
		const onEnd = ends.get(id);
		ends.delete(id);
		onEnd?.();
	};

	const set = (next: Partial<State>) => {
		state = { ...state, ...next };
		listeners.forEach((l) => {
			l();
		});
	};
	const patch = (id: number, change: Partial<TerminalTab>) =>
		set({
			tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...change } : t)),
		});

	const store = {
		get: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		/** The layout's bottom slot mounts the panel; until then Run in terminal stays hidden. */
		registerHost() {
			set({ hosts: state.hosts + 1 });
			return () => set({ hosts: Math.max(0, state.hosts - 1) });
		},
		onOpenRequest(listener: () => void) {
			openListeners.add(listener);
			return () => openListeners.delete(listener);
		},
		/** Shows the panel without staging anything: the New tab page's Terminal. */
		requestOpen() {
			openListeners.forEach((l) => {
				l();
			});
		},
		/** The page's thread or project, for tabs opened while it shows; returns the leave. */
		setPlace(next: TerminalPlace): () => void {
			place = next;
			return () => {
				if (place === next) place = undefined;
			};
		},
		/** Where a tab's shell starts, read as it connects: a tab opened before its page set a place takes it then. */
		placeFor(id: number): TerminalPlace | undefined {
			const tab = state.tabs.find((t) => t.id === id);
			if (!tab || tab.place || !place) return tab?.place;
			patch(id, { place });
			return place;
		},
		newTab(): number {
			const id = nextId++;
			const n = state.tabs.length + 1;
			set({
				tabs: [
					...state.tabs,
					{
						id,
						title: n === 1 ? "Terminal" : `Terminal ${n}`,
						draft: "",
						...(place ? { place } : {}),
					},
				],
				active: id,
			});
			return id;
		},
		/** Shows a running tab that started in this project's folder, or opens one there. */
		openProject(project: string) {
			const tab = state.tabs.find(
				(t) =>
					t.exitCode === undefined &&
					t.place &&
					"project" in t.place &&
					t.place.project === project,
			);
			const id = tab?.id ?? store.newTab();
			if (!tab) patch(id, { place: { project } });
			set({ active: id });
			store.requestOpen();
		},
		closeTab(id: number) {
			senders.delete(id);
			end(id);
			const tabs = state.tabs.filter((t) => t.id !== id);
			set({
				tabs,
				active: state.active === id ? (tabs.at(-1)?.id ?? null) : state.active,
			});
		},
		activate(id: number) {
			set({ active: id });
		},
		markExited(id: number, code: number | null) {
			patch(id, { exitCode: code });
			end(id);
		},
		setDraft(id: number, draft: string) {
			patch(id, { draft });
		},
		/**
		 * Run in terminal: the command waits in the active shell's line. `fresh` gives it a
		 * tab of its own; `onEnd` runs once when that tab's shell exits or the tab closes.
		 */
		stage(command: string, opts: { fresh?: boolean; onEnd?: () => void } = {}) {
			if (!runnableCommand(command)) return;
			const current = state.tabs.find((t) => t.id === state.active);
			// A line already waiting in this shell is yours; a new command gets its own tab.
			const free =
				!opts.fresh &&
				current &&
				current.exitCode === undefined &&
				(!current.draft || current.draft === command);
			const id = free ? current.id : store.newTab();
			if (opts.onEnd) ends.set(id, opts.onEnd);
			set({ active: id });
			patch(id, { draft: command });
			openListeners.forEach((l) => {
				l();
			});
		},
		attachSender(id: number, send: Sender) {
			senders.set(id, send);
			return () => {
				if (senders.get(id) === send) senders.delete(id);
			};
		},
		send(id: number, frame: TerminalClientFrame) {
			senders.get(id)?.(frame);
		},
		/** Enter in the staged line: the only path a staged command takes to the shell. */
		runDraft(id: number) {
			const tab = state.tabs.find((t) => t.id === id);
			if (!tab || !runnableCommand(tab.draft)) return;
			const send = senders.get(id);
			if (!send) return;
			// A draft stays until the shell has it: Run before the socket opens keeps it.
			if (send({ t: "run", d: tab.draft })) patch(id, { draft: "" });
		},
	};
	return store;
}

export type TerminalStore = ReturnType<typeof createTerminalStore>;

export const terminalStore = createTerminalStore();

export function useTerminalState<T>(select: (state: State) => T): T {
	return useSyncExternalStore(
		terminalStore.subscribe,
		() => select(terminalStore.get()),
		() => select(terminalStore.get()),
	);
}

/** New terminal tabs start in this thread's folder, or this project's, while the page shows. */
export function useTerminalPlace(at: { thread?: string; project?: string }) {
	const { thread, project } = at;
	useEffect(() => {
		if (thread) return terminalStore.setPlace({ thread });
		if (project) return terminalStore.setPlace({ project });
	}, [thread, project]);
}
