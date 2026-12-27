// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalStore, useTerminalPlace } from "@/lib/terminal/store";
import {
	type PlacedThread,
	useThreadTerminalPlace,
} from "@/lib/terminal/thread-place";
import { TerminalPanel } from "./TerminalPanel";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalCheck: () => ({
		availability: { available: true },
		failed: false,
		retry: () => {},
	}),
}));
vi.mock("@xterm/xterm", () => ({
	Terminal: class {
		cols = 80;
		rows = 24;
		unicode = { activeVersion: "" };
		options = {};
		line = document.createElement("textarea");
		loadAddon() {}
		open(el: HTMLElement) {
			el.append(this.line);
		}
		focus() {
			this.line.focus();
		}
		onData() {
			return { dispose() {} };
		}
		onResize() {
			return { dispose() {} };
		}
		write() {}
		dispose() {}
	},
}));
vi.mock("@xterm/addon-fit", () => ({
	FitAddon: class {
		fit() {}
	},
}));
vi.mock("@xterm/addon-unicode-graphemes", () => ({
	UnicodeGraphemesAddon: class {},
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({
	WebglAddon: class {
		onContextLoss() {}
	},
}));
vi.mock("@/lib/api/orpc-client", () => ({
	client: { terminal: { ticket: async () => ({ ticket: "t" }) } },
}));

/** Each shell the page asked the host for: where it starts, and whether it still runs. */
let shells: { at: string; open: boolean }[];
class Socket {
	static OPEN = 1;
	readyState = 1;
	shell: { at: string; open: boolean };
	constructor(url: string) {
		const q = new URL(url).searchParams;
		for (const known of ["ticket", "cols", "rows"]) q.delete(known);
		this.shell = { at: q.toString(), open: true };
		shells.push(this.shell);
	}
	send() {}
	close() {
		this.shell.open = false;
	}
}

const worktree: PlacedThread = {
	repositoryId: "shop",
	workspace: {
		layout: "single",
		cwd: "/worktrees/a",
		repos: [{ sourceKind: "folder" }],
	},
};
const inCheckout = (layout: "folder" | "in_place"): PlacedThread => ({
	repositoryId: "shop",
	workspace: {
		layout,
		cwd: "/code/shop",
		repos: layout === "folder" ? [] : [{ sourceKind: "folder" }],
	},
});

function ProjectPage() {
	useTerminalPlace({ project: "shop" });
	return <input aria-label="Message" />;
}
function Thread(props: {
	id: string;
	thread?: PlacedThread;
	loading?: boolean;
	live?: boolean;
}) {
	useThreadTerminalPlace(props.id, props.thread ?? null, {
		loading: !!props.loading,
		live: !!props.live,
	});
	return <input aria-label="Message" />;
}

let root: Root;
let container: HTMLElement;
beforeEach(() => {
	shells = [];
	vi.stubGlobal("WebSocket", Socket);
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	for (const tab of terminalStore.get().tabs) terminalStore.closeTab(tab.id);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

async function show(page: React.ReactNode, open = true) {
	await act(async () => {
		root.render(
			<>
				{page}
				<TerminalPanel open={open} />
			</>,
		);
	});
	// The shell waits on the font, then on its ticket.
	await act(async () => {
		await new Promise((r) => setTimeout(r, 30));
	});
}
const line = () =>
	container.querySelector("div:not([hidden]) > div > textarea");
const message = () =>
	container.querySelector<HTMLInputElement>("[aria-label=Message]");
const press = (init: KeyboardEventInit) =>
	act(async () => {
		line()?.dispatchEvent(
			new KeyboardEvent("keydown", { bubbles: true, ...init }),
		);
	});
const tabNames = () =>
	[...container.querySelectorAll("[role=tab]")].map((t) => [
		t.textContent,
		t.getAttribute("aria-selected"),
	]);

describe("the terminal shown is in the folder of the page shown", () => {
	it("starting a thread in a worktree moves an untouched terminal out of the project's checkout", async () => {
		await show(<ProjectPage key="p" />);
		expect(shells).toEqual([{ at: "project=shop", open: true }]);

		await show(<Thread key="t" id="a" thread={worktree} live />);
		expect(shells).toEqual([
			{ at: "project=shop", open: false },
			{ at: "thread=a", open: true },
		]);
		expect(tabNames()).toEqual([["Terminal", "true"]]);
	});

	it("waits until the thread's worktree exists before starting its shell", async () => {
		await show(<ProjectPage key="p" />);
		await show(<Thread key="t" id="a" loading />);
		await show(
			<Thread key="t" id="a" thread={{ ...worktree, workspace: null }} live />,
		);
		expect(shells).toEqual([{ at: "project=shop", open: true }]);

		await show(<Thread key="t" id="a" thread={worktree} live />);
		expect(shells).toEqual([
			{ at: "project=shop", open: false },
			{ at: "thread=a", open: true },
		]);
	});

	it("opened while the worktree is being made, says so and starts the shell once it is there", async () => {
		await show(
			<Thread key="t" id="a" thread={{ ...worktree, workspace: null }} live />,
		);
		expect(shells).toEqual([]);
		expect(
			container.querySelector("[data-testid=terminal-folder-soon]")
				?.textContent,
		).toBe("Waiting for this thread's folder");

		await show(<Thread key="t" id="a" thread={worktree} live />);
		expect(shells).toEqual([{ at: "thread=a", open: true }]);
		expect(
			container.querySelector("[data-testid=terminal-folder-soon]"),
		).toBeNull();
	});

	it("keeps a shell that was typed in as its own tab, and shows it again on its project", async () => {
		await show(<ProjectPage key="p" />);
		await press({ key: "l" });
		await show(<Thread key="t" id="a" thread={worktree} />);
		expect(shells).toEqual([
			{ at: "project=shop", open: true },
			{ at: "thread=a", open: true },
		]);
		expect(tabNames()).toEqual([
			["Terminal", "false"],
			["Terminal 2", "true"],
		]);

		await show(<ProjectPage key="p" />);
		expect(shells).toHaveLength(2);
		expect(tabNames()).toEqual([
			["Terminal", "true"],
			["Terminal 2", "false"],
		]);
	});

	it("a pasted line counts as typing; a shortcut or a lone modifier does not", async () => {
		await show(<ProjectPage key="p" />);
		await press({ key: "Control", ctrlKey: true });
		await press({ key: "`", ctrlKey: true });
		await show(<Thread key="t" id="a" thread={worktree} />);
		expect(shells.map((s) => s.open)).toEqual([false, true]);

		await act(async () => {
			line()?.dispatchEvent(new Event("paste", { bubbles: true }));
		});
		await show(<ProjectPage key="p" />);
		expect(shells).toEqual([
			{ at: "project=shop", open: false },
			{ at: "thread=a", open: true },
			{ at: "project=shop", open: true },
		]);
	});

	it.each(["folder", "in_place"] as const)(
		"a %s thread works in the checkout itself, so its shell stays",
		async (layout) => {
			await show(<ProjectPage key="p" />);
			await show(<Thread key="t" id="a" thread={inCheckout(layout)} />);
			expect(shells).toEqual([{ at: "project=shop", open: true }]);
		},
	);

	it("moving to a page with no folder of its own leaves the shell running", async () => {
		await show(<Thread key="t" id="a" thread={worktree} />);
		await show(<p key="settings">Settings</p>);
		expect(shells).toEqual([{ at: "thread=a", open: true }]);
	});

	it("a closed panel starts nothing until it opens, then in the page's folder", async () => {
		await show(<ProjectPage key="p" />);
		await show(<Thread key="t" id="a" thread={worktree} />, false);
		expect(shells).toEqual([{ at: "project=shop", open: true }]);
		await show(<Thread key="t" id="a" thread={worktree} />);
		expect(shells).toEqual([
			{ at: "project=shop", open: false },
			{ at: "thread=a", open: true },
		]);
	});

	it("leaves the message box its focus when the terminal moves, and keeps focus in a terminal that had it", async () => {
		await show(<ProjectPage key="p" />);
		message()?.focus();
		await show(<Thread key="p" id="a" thread={worktree} />);
		message()?.focus();
		await show(
			<Thread
				key="p"
				id="b"
				thread={{
					...worktree,
					workspace: { layout: "single", cwd: "/worktrees/b", repos: [] },
				}}
			/>,
		);
		expect(shells.at(-1)).toEqual({ at: "thread=b", open: true });
		expect(document.activeElement).toBe(message());

		(line() as HTMLTextAreaElement).focus();
		await show(<Thread key="p" id="a" thread={worktree} />);
		expect(shells.at(-1)).toEqual({ at: "thread=a", open: true });
		expect(document.activeElement).toBe(line());
	});

	it("a command staged on the thread waits in a shell in the thread's folder", async () => {
		await show(<ProjectPage key="p" />);
		await show(<Thread key="t" id="a" thread={worktree} />, false);
		await act(async () => terminalStore.stage("pnpm test"));
		await show(<Thread key="t" id="a" thread={worktree} />);
		expect(shells.filter((s) => s.open)).toEqual([
			{ at: "thread=a", open: true },
		]);
		expect(
			container.querySelector<HTMLInputElement>(
				"[data-testid=terminal-draft] input",
			)?.value,
		).toBe("pnpm test");
	});

	it("keeps a shell whose staged command was not run yet", async () => {
		await show(<ProjectPage key="p" />);
		await act(async () => terminalStore.stage("git status"));
		await show(<Thread key="t" id="a" thread={worktree} />);
		expect(terminalStore.get().tabs.map((t) => t.draft)).toEqual([
			"git status",
			"",
		]);
		expect(shells.map((s) => s.open)).toEqual([true, true]);
	});

	const making: PlacedThread = { ...worktree, workspace: null };
	const draftLine = () =>
		container.querySelector<HTMLInputElement>(
			"[data-testid=terminal-draft] input",
		);

	it("the first shell of a thread takes no focus from the message box when its folder arrives", async () => {
		await show(<Thread key="t" id="a" thread={making} live />);
		message()?.focus();
		await show(<Thread key="t" id="a" thread={worktree} live />);
		expect(shells).toEqual([{ at: "thread=a", open: true }]);
		expect(line()).not.toBeNull();
		expect(document.activeElement).toBe(message());
	});

	it("a staged command shown again by its page takes no focus from the message box, and staging one does", async () => {
		await show(<ProjectPage key="p" />);
		await act(async () => terminalStore.stage("git status"));
		expect(document.activeElement).toBe(draftLine());

		// The same message box stays while the page under it changes.
		function Moving({ project }: { project: boolean }) {
			useTerminalPlace(project ? { project: "shop" } : { thread: "a" });
			return <input aria-label="Message" />;
		}
		await show(<Moving key="m" project={false} />);
		expect(draftLine()).toBeNull();
		message()?.focus();
		await show(<Moving key="m" project />);
		expect(draftLine()?.value).toBe("git status");
		expect(document.activeElement).toBe(message());
	});

	it.each([
		["worktree", worktree, "thread=a"],
		["checkout", inCheckout("in_place"), "project=shop"],
	])(
		"New terminal while the folder is being made starts its shell only in the %s once it is there",
		async (_name, ready, at) => {
			await show(<Thread key="t" id="a" thread={making} live />);
			await act(async () =>
				container
					.querySelector<HTMLElement>("[aria-label='New terminal']")
					?.click(),
			);
			await show(<Thread key="t" id="a" thread={making} live />);
			expect(tabNames()).toEqual([["Terminal", "true"]]);
			expect(shells).toEqual([]);
			expect(
				container.querySelector("[data-testid=terminal-folder-soon]")
					?.textContent,
			).toBe("Waiting for this thread's folder");

			// Another page does not lend the waiting shell its folder.
			await show(<Thread key="u" id="b" thread={worktree} />, false);
			expect(shells).toEqual([]);

			await show(<Thread key="t" id="a" thread={ready} live />);
			expect(shells).toEqual([{ at, open: true }]);
			expect(tabNames()).toEqual([["Terminal", "true"]]);
		},
	);

	it("a tab opened before its page named a folder waits too when that folder is still being made", async () => {
		await act(async () => {
			terminalStore.newTab();
		});
		await show(<Thread key="t" id="a" thread={making} live />);
		expect(shells).toEqual([]);
		await show(<Thread key="t" id="a" thread={worktree} live />);
		expect(shells).toEqual([{ at: "thread=a", open: true }]);
	});

	it("a command staged while the folder is being made waits for the thread's shell, never the project's", async () => {
		await show(<ProjectPage key="p" />);
		await show(<Thread key="t" id="a" thread={making} live />);
		await act(async () => terminalStore.stage("pnpm test"));
		const [project, thread] = terminalStore.get().tabs;
		expect([project?.draft, thread?.draft]).toEqual(["", "pnpm test"]);
		expect(draftLine()?.value).toBe("pnpm test");
		await act(async () => terminalStore.runDraft(thread?.id ?? 0));
		expect(draftLine()?.value).toBe("pnpm test");
		expect(shells).toEqual([{ at: "project=shop", open: true }]);

		await show(<Thread key="t" id="a" thread={worktree} live />);
		expect(shells).toEqual([
			{ at: "project=shop", open: true },
			{ at: "thread=a", open: true },
		]);
		expect(draftLine()?.value).toBe("pnpm test");
	});

	it.each(["j", "m", "o"])(
		"Ctrl+%s runs the shell's line, so it counts as typing",
		async (key) => {
			await show(<ProjectPage key="p" />);
			await press({ key, ctrlKey: true });
			await show(<Thread key="t" id="a" thread={worktree} />);
			expect(shells.map((s) => s.open)).toEqual([true, true]);
		},
	);
});

describe("a terminal asked for in one repository of a project", () => {
	it("starts its shell in that repository", async () => {
		terminalStore.openProject("shop", "m2");
		await show(<input aria-label="Message" />);
		expect(shells).toEqual([{ at: "project=shop&member=m2", open: true }]);
	});
});
