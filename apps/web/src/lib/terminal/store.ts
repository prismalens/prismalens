// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { runnableCommand, type TerminalClientFrame } from "@prismalens/wire";
import { useEffect, useSyncExternalStore } from "react";

/**
 * The terminal's tabs and staged commands, outside React so "Run in terminal"
 * anywhere in the app can reach the panel the layout mounts (#931, #973).
 * A staged command sits in the panel's own line until the user presses Enter;
 * nothing reaches the shell before that. A project's script is the one exception: the person's
 * press on it is the confirmation, and no agent can make that press.
 */
export interface TerminalTab {
	id: number;
	title: string;
	draft: string;
	/** Undefined while the shell runs; its exit code once it ended. */
	exitCode?: number | null;
	/** The thread or project whose folder the shell starts in; none starts in the home folder. */
	place?: TerminalPlace;
	/** Something was typed, pasted or run in it, so it stays when the page moves to another folder. */
	used?: boolean;
	/** The script a person's press runs in it, named by `scriptKey`. */
	script?: string;
	/** The script's id, which names the folder it runs in; a declared script has none. */
	scriptId?: string;
	/** That script's line, until its socket takes it: the shell starts with it and ends when it does. */
	starting?: string;
}

/** One script in one place: a thread's id, or `project:` and a project's. */
export const scriptKey = (
	place: string,
	s: { id?: string | undefined; runner?: string; name: string },
) => `${place}:${s.id ?? `${s.runner}:${s.name}`}`;

export type TerminalPlace =
	/** `folder` tells a thread's worktree from the one it had before; `soon` while it is being made. */
	| { thread: string; folder?: string; soon?: boolean }
	/** `member` is one of its repositories. */
	| { project: string; member?: string | undefined; moved?: boolean };

function samePlace(
	a: TerminalPlace | undefined,
	b: TerminalPlace | undefined,
): boolean {
	if (!a || !b) return false;
	if ("project" in a || "project" in b)
		return (
			"project" in a &&
			"project" in b &&
			a.project === b.project &&
			a.member === b.member &&
			!a.moved === !b.moved
		);
	if (a.folder && a.folder === b.folder) return true;
	return a.thread === b.thread && a.folder === b.folder;
}

/** The thread's folder is still being made, so no shell can start in it yet. */
export const isSoon = (place: TerminalPlace | undefined): boolean =>
	!!place && "soon" in place && place.soon === true;

interface State {
	hosts: number;
	tabs: TerminalTab[];
	active: number | null;
	/** The folder of the page shown; undefined on a page that has none. */
	place?: TerminalPlace;
	/** A tab the page brought up, not the person: it takes no focus. */
	quiet: number | null;
}

/** False when the frame could not be sent (the socket is not open yet). */
type Sender = (frame: TerminalClientFrame) => boolean;

export function createTerminalStore() {
	let state: State = { hosts: 0, tabs: [], active: null, quiet: null };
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
		/**
		 * The page's thread or project, for tabs opened while it shows; returns the leave. Tabs that
		 * waited for this thread's folder take it; `thread` names it when it works in its project's.
		 */
		setPlace(
			next: TerminalPlace,
			thread = "thread" in next ? next.thread : undefined,
		): () => void {
			const waited = ({ place }: TerminalTab) =>
				isSoon(place) &&
				!!place &&
				"thread" in place &&
				place.thread === thread;
			set({
				place: next,
				...(!isSoon(next) && state.tabs.some(waited)
					? {
							tabs: state.tabs.map((t) =>
								waited(t) ? { ...t, place: next } : t,
							),
						}
					: {}),
			});
			return () => {
				if (state.place === next) set({ place: undefined });
			};
		},
		/** Where a tab's shell starts, read as it connects: a tab opened before its page set a place takes it then. */
		placeFor(id: number): TerminalPlace | undefined {
			const { place } = state;
			const tab = state.tabs.find((t) => t.id === id);
			if (!tab || tab.place || !place) return tab?.place;
			patch(id, { place });
			return place;
		},
		/** Opened while the page's folder is `soon`, a tab waits for it before its shell starts. */
		newTab(quiet = false): number {
			const id = nextId++;
			const n = state.tabs.length + 1;
			set({
				tabs: [
					...state.tabs,
					{
						id,
						title: n === 1 ? "Terminal" : `Terminal ${n}`,
						draft: "",
						...(state.place ? { place: state.place } : {}),
					},
				],
				active: id,
				quiet: quiet ? id : null,
			});
			return id;
		},
		/**
		 * Brings up a shell in `place`, the page's folder, so what is typed there never lands in another
		 * page's checkout. A shell nobody used is replaced; any other keeps running as its own tab.
		 */
		follow(place = state.place, opts: { quiet?: boolean } = {}) {
			const { tabs } = state;
			const { quiet = false } = opts;
			if (isSoon(place)) return;
			if (!tabs.length) {
				store.newTab(quiet);
				return;
			}
			const current = tabs.find((t) => t.id === state.active);
			if (!place) return;
			if (samePlace(current?.place, place)) {
				// Its shell may only be starting now, after it waited for this folder.
				if (quiet) set({ quiet: state.active });
				return;
			}
			const there = tabs.find(
				(t) => t.exitCode === undefined && samePlace(t.place, place),
			);
			if (there) store.activate(there.id, quiet);
			else if (
				current &&
				current.exitCode === undefined &&
				!current.used &&
				!current.draft &&
				!ends.has(current.id)
			) {
				const id = nextId++;
				senders.delete(current.id);
				set({
					tabs: tabs.map((t) =>
						t === current ? { id, title: t.title, draft: "", place } : t,
					),
					active: id,
					quiet: quiet ? id : null,
				});
			} else store.newTab(quiet);
		},
		markUsed(id: number) {
			if (state.tabs.some((t) => t.id === id && !t.used))
				patch(id, { used: true });
		},
		/** Shows a running tab that started in this project's folder, or its repository's, or opens one there. */
		openProject(project: string, member?: string) {
			const place = { project, ...(member ? { member } : {}) };
			const tab = state.tabs.find(
				(t) => t.exitCode === undefined && samePlace(t.place, place),
			);
			const id = tab?.id ?? store.newTab();
			// Asked for by name, so another page never replaces it as unused.
			patch(id, { place, used: true });
			store.activate(id);
			store.requestOpen();
		},
		/** The project's folder moved: its running shells stay, but none stands for the project any more. */
		projectMoved(project: string) {
			set({
				tabs: state.tabs.map((t) =>
					t.exitCode === undefined &&
					t.place &&
					"project" in t.place &&
					t.place.project === project
						? { ...t, place: { ...t.place, moved: true }, used: true }
						: t,
				),
			});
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
		activate(id: number, quiet = false) {
			set({ active: id, quiet: quiet ? id : null });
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
			if (!opts.fresh && state.tabs.length) store.follow();
			const current = state.tabs.find((t) => t.id === state.active);
			// A line already waiting in this shell is yours; a new command gets its own tab.
			// While the thread's folder is being made, only a tab waiting for it will do.
			const free =
				!opts.fresh &&
				current &&
				(!isSoon(state.place) ||
					(isSoon(current.place) && samePlace(current.place, state.place))) &&
				current.exitCode === undefined &&
				(!current.draft || current.draft === command);
			const id = free ? current.id : store.newTab();
			if (opts.onEnd) ends.set(id, opts.onEnd);
			set({ active: id, quiet: null });
			patch(id, { draft: command });
			openListeners.forEach((l) => {
				l();
			});
		},
		/** The tab a script still runs in. */
		scriptTab(key: string): TerminalTab | undefined {
			return state.tabs.find(
				(t) => t.script === key && t.exitCode === undefined,
			);
		},
		/** A person's press on a script: runs it in a tab of its own, or shows the one it already runs in. */
		runScript(key: string, name: string, command: string, id?: string) {
			if (!runnableCommand(command)) return;
			const running = store.scriptTab(key);
			if (running) store.activate(running.id);
			else
				patch(store.newTab(), {
					title: name,
					script: key,
					...(id ? { scriptId: id } : {}),
					starting: command,
					used: true,
				});
			store.requestOpen();
		},
		/** The tab's socket answers: a script waiting for it starts, once. */
		connected(id: number) {
			const line = state.tabs.find((t) => t.id === id)?.starting;
			if (line && senders.get(id)?.({ t: "run", d: line }))
				patch(id, { starting: undefined });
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
			if (send({ t: "run", d: tab.draft }))
				patch(id, { draft: "", used: true });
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

/** The terminal shows a shell in this thread's folder, or this project's, while the page shows. */
export function useTerminalPlace(at: {
	thread?: string;
	folder?: string;
	soon?: boolean;
	project?: string;
}) {
	const { thread, folder, soon, project } = at;
	useEffect(() => {
		if (project) return terminalStore.setPlace({ project }, thread);
		if (thread)
			return terminalStore.setPlace({
				thread,
				...(folder ? { folder } : {}),
				...(soon ? { soon } : {}),
			});
	}, [thread, folder, soon, project]);
}
