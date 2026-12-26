// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalStore, scriptKey, type TerminalStore } from "./store";

let store: TerminalStore;
beforeEach(() => {
	store = createTerminalStore();
});

describe("terminal store", () => {
	it("has no panel until the layout mounts one", () => {
		expect(store.get().hosts).toBe(0);
		const release = store.registerHost();
		expect(store.get().hosts).toBe(1);
		release();
		expect(store.get().hosts).toBe(0);
	});

	it("names tabs after the shell and keeps one active", () => {
		const a = store.newTab();
		const b = store.newTab();
		expect(store.get().tabs.map((t) => t.title)).toEqual(["Terminal", "Terminal 2"]);
		expect(store.get().active).toBe(b);
		store.closeTab(b);
		expect(store.get().active).toBe(a);
	});

	it("stages a command in the active shell and asks the layout to open", () => {
		const open = vi.fn();
		store.onOpenRequest(open);
		const id = store.newTab();
		store.stage("pl doctor");
		expect(store.get().tabs.find((t) => t.id === id)?.draft).toBe("pl doctor");
		expect(open).toHaveBeenCalledTimes(1);
	});

	it("stages in a new shell when there is none, or the active one has exited", () => {
		store.stage("ls");
		expect(store.get().tabs).toHaveLength(1);
		const first = store.get().active as number;
		store.markExited(first, 0);
		store.stage("pwd");
		expect(store.get().tabs).toHaveLength(2);
		expect(store.get().tabs[1].draft).toBe("pwd");
	});

	it("keeps a line already waiting and stages the new command in its own shell", () => {
		const first = store.newTab();
		store.stage("kubectl get pods");
		store.stage("git log -5");
		expect(store.get().tabs.find((t) => t.id === first)?.draft).toBe(
			"kubectl get pods",
		);
		expect(store.get().tabs).toHaveLength(2);
		expect(store.get().tabs[1].draft).toBe("git log -5");
	});

	it("never stages text with control characters", () => {
		store.stage("ls\u000f");
		expect(store.get().tabs).toHaveLength(0);
	});

	it("sends a confirmed draft as a run frame and clears it", () => {
		const id = store.newTab();
		const send = vi.fn(() => true);
		store.attachSender(id, send);
		store.setDraft(id, "pl doctor");
		store.runDraft(id);
		expect(send).toHaveBeenCalledWith({ t: "run", d: "pl doctor" });
		expect(store.get().tabs[0].draft).toBe("");
	});

	it("keeps the draft when the shell's socket is not open yet", () => {
		const id = store.newTab();
		store.attachSender(id, () => false);
		store.setDraft(id, "pl doctor");
		store.runDraft(id);
		expect(store.get().tabs[0].draft).toBe("pl doctor");
	});

	it("keeps a draft that gained control characters while edited", () => {
		const id = store.newTab();
		const send = vi.fn(() => true);
		store.attachSender(id, send);
		store.setDraft(id, "ls\u001b[201~");
		store.runDraft(id);
		expect(send).not.toHaveBeenCalled();
	});

	it("stage fresh: true opens a new tab and fires onEnd once on markExited, not on close (#1171)", () => {
		const onEnd = vi.fn();
		const tab1 = store.newTab();
		store.stage("git status", { fresh: true, onEnd });
		expect(store.get().tabs).toHaveLength(2);
		const tab2 = store.get().active as number;
		expect(tab2).not.toBe(tab1);
		expect(store.get().tabs.find((t) => t.id === tab2)?.draft).toBe("git status");

		expect(onEnd).not.toHaveBeenCalled();
		store.markExited(tab2, 0);
		expect(onEnd).toHaveBeenCalledTimes(1);

		store.closeTab(tab2);
		expect(onEnd).toHaveBeenCalledTimes(1);
	});

	it("stage with onEnd fires once on closeTab of running tab, not again on later close (#1171)", () => {
		const onEnd = vi.fn();
		store.stage("git status", { fresh: true, onEnd });
		const tabId = store.get().active as number;
		expect(onEnd).not.toHaveBeenCalled();

		store.closeTab(tabId);
		expect(onEnd).toHaveBeenCalledTimes(1);

		store.closeTab(tabId);
		expect(onEnd).toHaveBeenCalledTimes(1);
	});

	it("records setPlace on new tabs until its leave function runs", () => {
		const leaveThread = store.setPlace({ thread: "th-1" });
		const threadTab = store.newTab();
		expect(store.get().tabs.find((t) => t.id === threadTab)?.place).toEqual({ thread: "th-1" });

		const leaveProject = store.setPlace({ project: "proj-1" });
		const projectTab = store.newTab();
		expect(store.get().tabs.find((t) => t.id === projectTab)?.place).toEqual({ project: "proj-1" });

		// Leaving the superseded thread place does not clear the newer project place.
		leaveThread();
		const stillProject = store.newTab();
		expect(store.get().tabs.find((t) => t.id === stillProject)?.place).toEqual({ project: "proj-1" });

		leaveProject();
		const plainTab = store.newTab();
		expect(store.get().tabs.find((t) => t.id === plainTab)?.place).toBeUndefined();
	});

	it("a tab opened before its page set a place starts its shell in the place set by the time it connects", () => {
		const early = store.newTab();
		const leave = store.setPlace({ project: "proj-1" });
		expect(store.placeFor(early)).toEqual({ project: "proj-1" });
		leave();
		expect(store.placeFor(early)).toEqual({ project: "proj-1" });
	});
});

describe("opening a project's terminal", () => {
	const places = () => store.get().tabs.map((t) => t.place);

	it("opens a tab in the project's folder, not the page's place, and asks to show it", () => {
		const open = vi.fn();
		store.onOpenRequest(open);
		store.setPlace({ thread: "th-1" });
		store.openProject("proj-1");
		expect(places()).toEqual([{ project: "proj-1" }]);
		expect(store.get().active).toBe(store.get().tabs[0].id);
		expect(open).toHaveBeenCalledTimes(1);
	});

	it("shows the running tab already in that folder instead of opening another", () => {
		store.openProject("proj-1");
		const mine = store.get().active;
		store.newTab();
		const open = vi.fn();
		store.onOpenRequest(open);
		store.openProject("proj-1");
		expect(store.get().tabs).toHaveLength(2);
		expect(store.get().active).toBe(mine);
		expect(open).toHaveBeenCalledTimes(1);
	});

	it("opens a new tab when that folder's shell has exited", () => {
		store.openProject("proj-1");
		const first = store.get().active as number;
		store.markExited(first, 0);
		store.openProject("proj-1");
		expect(places()).toEqual([{ project: "proj-1" }, { project: "proj-1" }]);
		expect(store.get().active).toBe(store.get().tabs[1].id);
	});

	it("keeps the shell it opened when another page's folder is brought up", () => {
		store.openProject("proj-1");
		store.setPlace({ thread: "th-1" });
		store.follow();
		expect(places()).toEqual([{ project: "proj-1" }, { thread: "th-1" }]);
	});

	it("opens a new shell once the project's folder has moved, and keeps the old one running", () => {
		store.openProject("proj-1");
		const old = store.get().active;
		store.projectMoved("proj-1");
		store.openProject("proj-1");
		expect(places()).toEqual([
			{ project: "proj-1", moved: true },
			{ project: "proj-1" },
		]);
		expect(store.get().active).not.toBe(old);
		expect(store.get().tabs[0].exitCode).toBeUndefined();
	});

	it("opens its own tab beside another project's", () => {
		store.openProject("proj-1");
		store.openProject("proj-2");
		expect(places()).toEqual([{ project: "proj-1" }, { project: "proj-2" }]);
		expect(store.get().active).toBe(store.get().tabs[1].id);
	});
});

describe("a person's press on a script", () => {
	const DEV = "t1:dev";
	const press = () => store.runScript(DEV, "Dev server", "pnpm dev");
	/** The tab's shell, open and taking lines. */
	const shell = (id: number) => {
		const send = vi.fn(() => true);
		store.attachSender(id, send);
		store.connected(id);
		return send;
	};

	it("runs it once its shell answers, in a tab of its own that ends with it", () => {
		const open = vi.fn();
		store.onOpenRequest(open);
		const other = store.newTab();
		press();
		const [, tab] = store.get().tabs;
		expect(store.get().tabs.map((t) => t.title)).toEqual([
			"Terminal",
			"Dev server",
		]);
		expect(store.get().active).toBe(tab.id);
		expect(tab.id).not.toBe(other);
		expect(open).toHaveBeenCalledTimes(1);
		const send = shell(tab.id);
		store.connected(tab.id);
		expect(send.mock.calls).toEqual([
			[{ t: "run", d: "pnpm dev" }],
		]);
	});

	it("keeps its line while the socket cannot take it", () => {
		press();
		const { id } = store.get().tabs[0];
		store.attachSender(id, () => false);
		store.connected(id);
		expect(shell(id)).toHaveBeenCalledTimes(1);
	});

	it("while it runs shows its terminal and starts no second copy", () => {
		press();
		const { id } = store.get().tabs[0];
		const send = shell(id);
		store.newTab();
		const open = vi.fn();
		store.onOpenRequest(open);
		press();
		expect(store.get().tabs.map((t) => t.title)).toEqual([
			"Dev server",
			"Terminal 2",
		]);
		expect(store.get().active).toBe(id);
		expect(open).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("runs it again once it ended or its tab was closed", () => {
		press();
		const first = store.get().tabs[0].id;
		store.markExited(first, 1);
		expect(store.scriptTab(DEV)).toBeUndefined();
		press();
		const second = store.scriptTab(DEV)?.id as number;
		expect(second).not.toBe(first);
		store.closeTab(second);
		expect(store.scriptTab(DEV)).toBeUndefined();
	});

	it("tells one thread's script from another's, and a stored one from a declared one of its name", () => {
		const keys = [
			scriptKey("t1", { id: "dev", name: "dev" }),
			scriptKey("t2", { id: "dev", name: "dev" }),
			scriptKey("t1", { runner: "pnpm", name: "dev" }),
			scriptKey("t1", { runner: "npm", name: "dev" }),
		];
		expect(new Set(keys).size).toBe(4);
	});

	it("never runs a line with control characters", () => {
		store.runScript(DEV, "Dev server", "ls\u000f");
		expect(store.get().tabs).toEqual([]);
	});
});

describe("opening a terminal in one repository of a project", () => {
	const places = () => store.get().tabs.map((t) => t.place);

	it("keeps a tab per repository, apart from the project's own folder", () => {
		store.openProject("proj-1");
		store.openProject("proj-1", "m1");
		store.openProject("proj-1", "m2");
		expect(places()).toEqual([
			{ project: "proj-1" },
			{ project: "proj-1", member: "m1" },
			{ project: "proj-1", member: "m2" },
		]);
		const [whole, first] = store.get().tabs.map((t) => t.id);

		store.openProject("proj-1", "m1");
		expect(store.get().active).toBe(first);
		store.openProject("proj-1");
		expect(store.get().active).toBe(whole);
		expect(store.get().tabs).toHaveLength(3);
	});
});
