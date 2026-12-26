// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAdmission } from "@/components/kit/admission";
import { runAction, surfaceEntries } from "@/components/kit/registry";
import { sendFeedbackTo } from "@/lib/feedback";
import { openRow, useKeptRow } from "@/lib/open-row";
import { waitForUi } from "@/test/wait-for-ui";
import { RowPin } from "./RowPin";
import {
	type MenuThread,
	ThreadContextMenu,
	ThreadMenu,
	useThreadCtx,
} from "./ThreadMenu";
import type { ThreadCtx } from "./thread.actions";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const settleCalls = vi.hoisted(() => [] as unknown[]);
const pending = vi.hoisted(() => ({ resolve: () => {} }));
const archives = vi.hoisted(() => ({
	calls: [] as boolean[],
	answer: (_on: boolean): Promise<unknown> => Promise.resolve({}),
}));
const pins = vi.hoisted(() => ({
	calls: [] as { id: string; on: boolean }[],
	answer: (): Promise<unknown> => Promise.resolve({}),
}));
interface Said {
	title: string;
	description?: string;
	gone: boolean;
	action?: ReactElement<{ onClick: () => void }>;
}
const said = vi.hoisted(() => [] as Said[]);
const say = vi.hoisted(() => (t: Omit<Said, "gone">) => {
	const one = { ...t, gone: false };
	said.push(one);
	return {
		dismiss: () => {
			one.gone = true;
		},
	};
});
vi.mock("@/hooks/use-toast", () => ({ toast: say }));
vi.mock("@/lib/api/hooks/use-threads-orpc", async (real) => ({
	...(await real<object>()),
	threadMenuMutations: {
		pin: () => ({
			mutate: (input: { id: string; on: boolean }) => {
				pins.calls.push(input);
				return pins.answer();
			},
		}),
		archive: () => ({
			mutate: ({ on }: { on: boolean }) => {
				archives.calls.push(on);
				return archives.answer(on);
			},
		}),
		settle: () => ({
			mutate: (input: unknown) => {
				settleCalls.push(input);
				return new Promise((done) => {
					pending.resolve = () => done({});
				});
			},
		}),
	},
}));
vi.mock("@tanstack/react-router", async (real) => ({
	...(await real<object>()),
	useNavigate: () => () => {},
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true, isPending: false }),
}));

const thread = (over: Partial<MenuThread> = {}): MenuThread => ({
	id: "t-1",
	title: "Thread",
	status: "completed",
	scheduleId: null,
	repositoryId: null,
	settledAt: null,
	pinnedAt: null,
	archivedAt: null,
	...over,
});

let container: HTMLDivElement;
let root: Root;
let ctx: ThreadCtx;
const unsettled: (null | undefined)[] = [];

function Probe({ t }: { t: MenuThread }) {
	ctx = useThreadCtx(t, {
		row: true,
		onSettle: () => {},
		onUnsettled: (at) => unsettled.push(at),
	}).ctx;
	return null;
}

const ids = async (t: MenuThread) => {
	await act(async () =>
		root.render(
			createElement(
				QueryClientProvider,
				{ client: new QueryClient() },
				createElement(Probe, { t }),
			),
		),
	);
	const out = surfaceEntries("thread.row", "context", ctx).flatMap((e) =>
		"separator" in e ? [] : [e.id],
	);
	return out;
};

/** The menu as a person opens it: from the row's ⋯, or by a right-click on the row. */
const shown = async (over: Partial<MenuThread>, how: "more" | "context") => {
	document.body.append(container);
	const props = { thread: thread(over), onSettle: () => {} };
	await act(async () =>
		root.render(
			createElement(
				QueryClientProvider,
				{ client: new QueryClient() },
				how === "more"
					? createElement(ThreadMenu, {
							...props,
							where: "row",
							defaultOpen: true,
						})
					: createElement(ThreadContextMenu, {
							...props,
							// biome-ignore lint/correctness/noChildrenProp: createElement types want it here
							children: createElement("button", { type: "button" }, "Row"),
						}),
			),
		),
	);
	if (how === "context")
		await act(async () =>
			container
				.querySelector("button")
				?.dispatchEvent(
					new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
				),
		);
	await waitForUi(() =>
		expect(document.querySelector("[role=menu]")).not.toBeNull(),
	);
};
const ALL = [
	"Rename",
	"Rename automatically",
	"Pin",
	"Fork here",
	"Side question",
	"Fork into a worktree",
	"Add scheduled task",
	"Copy link",
	"Copy transcript",
	"Settle",
	"Archive",
];

beforeEach(() => {
	container = document.createElement("div");
	root = createRoot(container);
	settleCalls.length = 0;
	unsettled.length = 0;
	archives.calls.length = 0;
	said.length = 0;
	sendFeedbackTo(say as Parameters<typeof sendFeedbackTo>[0]);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const forks = async (t: MenuThread) => {
	await ids(t);
	return surfaceEntries("thread.row", "context", ctx).flatMap((e) =>
		"separator" in e || !["fork", "aside"].includes(e.id)
			? []
			: [[e.id, e.disabled ?? false, e.why ?? null]],
	);
};

describe("a row's menu is the same on a schedule's thread", () => {
	it("offers Fork here and Side question on both", async () => {
		const on = [
			["fork", false, null],
			["aside", false, null],
		];
		expect(await forks(thread())).toEqual(on);
		expect(await forks(thread({ scheduleId: "s1" }))).toEqual(on);
	});

	it("lists the same actions in the same order", async () => {
		const own = await ids(thread({ repositoryId: "repo-1" }));
		expect(
			await ids(thread({ repositoryId: "repo-1", scheduleId: "s1" })),
		).toEqual(own);
	});
});

describe("a row's menu settles and unsettles as its row does", () => {
	it.each([
		["an idle row", {}, [null, null]],
		[
			"a row asking a question",
			{ state: { status: "question" } },
			["true", "Answer it first"],
		],
		[
			"a row asking for approval",
			{ state: { status: "approval" } },
			["true", "Answer it first"],
		],
		["a running row", { status: "running" }, ["true", "Stop the run first"]],
	])(
		"offers Settle on %s, dimmed with why when it can't yet",
		async (_, over, want) => {
			await shown(over as Partial<MenuThread>, "more");
			expect([
				document
					.querySelector("[data-testid=menu-settle]")
					?.getAttribute("aria-disabled"),
				document.querySelector("[data-testid=menu-settle-why]")?.textContent ??
					null,
			]).toEqual(want);
		},
	);

	it("offers Unsettle, not Settle, on a settled thread; Unsettle takes it back and echoes it at once", async () => {
		const list = await ids(thread({ settledAt: "2026-11-12T10:00:00.000Z" }));
		expect(list).toContain("unsettle");
		expect(list).not.toContain("settle");
		const entry = surfaceEntries("thread.row", "context", ctx).find(
			(e) => !("separator" in e) && e.id === "unsettle",
		);
		await act(async () => {
			if (entry && !("separator" in entry)) entry.onSelect();
		});
		expect(settleCalls).toEqual([{ id: "t-1", settled: false }]);
		expect(unsettled).toEqual([null]);
		await act(async () => pending.resolve());
		// Again once the server took it: the page follows the server from there.
		expect(unsettled).toEqual([null, null]);
	});

	it("offers Settle, not Unsettle, on a row whose newer activity brought it back to Threads", async () => {
		const back = thread({
			settledAt: "2026-11-12T10:00:00.000Z",
			section: "active",
		} as Partial<MenuThread>);
		const list = await ids(back);
		expect(list).toContain("settle");
		expect(list).not.toContain("unsettle");
	});

	it("keeps Settle hidden on a row still in Settled", async () => {
		const list = await ids(
			thread({
				settledAt: "2026-11-12T10:00:00.000Z",
				section: "settled",
			} as Partial<MenuThread>),
		);
		expect(list).toContain("unsettle");
		expect(list).not.toContain("settle");
	});
});

describe("a row's whole menu", () => {
	it.each(["more", "context"] as const)(
		"lists every thread action in order (%s)",
		async (how) => {
			await shown({}, how);
			expect(
				Array.from(
					document.querySelectorAll("[role=menuitem]"),
					(i) => i.querySelector("span:not([data-testid])")?.textContent,
				),
			).toEqual(ALL);
		},
	);
});

describe("archiving from a row's menu", () => {
	const undo = async () => {
		await ids(thread());
		await act(async () => ctx.toggleArchive());
		expect(said.map((s) => s.title)).toEqual(["Thread archived"]);
		await act(async () => said[0]?.action?.props.onClick());
	};

	it("says the thread is still archived when Undo fails, and tries again", async () => {
		let done = () => {};
		let refuse = true;
		archives.answer = (on) =>
			on
				? new Promise((r) => {
						done = () => r({});
					})
				: refuse
					? Promise.reject(new Error("No connection"))
					: Promise.resolve({});
		await undo();
		expect(archives.calls).toEqual([true]);
		await act(async () => done());
		expect(archives.calls).toEqual([true, false]);
		expect(said.map((s) => [s.title, s.description, s.gone])).toEqual([
			["Thread archived", undefined, true],
			["Still archived", "No connection", false],
		]);
		refuse = false;
		await act(async () => said[1]?.action?.props.onClick());
		expect(archives.calls).toEqual([true, false, false]);
		expect(said.map((s) => s.gone)).toEqual([true, true]);
	});

	it("the page's kept row goes with the thread once it is archived, and stays when that fails", async () => {
		let kept: string | undefined;
		const Kept = () => {
			kept = useKeptRow()?.id;
			return null;
		};
		const shownRow = () => {
			renderToStaticMarkup(createElement(Kept));
			return kept;
		};
		openRow.stands({ id: "t-1", section: "active" } as ThreadRow);
		openRow.settled("t-1");
		await ids(thread());
		archives.answer = () => Promise.reject(new Error("No connection"));
		await act(async () => ctx.toggleArchive());
		expect(archives.calls).toEqual([true]);
		expect(shownRow()).toBe("t-1");

		archives.answer = () => Promise.resolve({});
		await act(async () => ctx.toggleArchive());
		expect(archives.calls).toEqual([true, true]);
		expect(shownRow()).toBeUndefined();
	});

	it("says once that it was not archived when the archive itself fails after Undo", async () => {
		let fail = () => {};
		archives.answer = () =>
			new Promise((_, no) => {
				fail = () => no(new Error("No connection"));
			});
		await undo();
		await act(async () => fail());
		expect(archives.calls).toEqual([true]);
		expect(said.map((s) => s.title)).toEqual([
			"Thread archived",
			"Not archived",
		]);
	});
});

describe("pinning from the row's button, its menu and its shortcut", () => {
	const draw = async (t: MenuThread) => {
		document.body.append(container);
		await act(async () =>
			root.render(
				createElement(
					QueryClientProvider,
					{ client: new QueryClient() },
					createElement(Probe, { t }),
					createElement(RowPin, { thread: t as ThreadRow, className: "" }),
				),
			),
		);
		return container.querySelector<HTMLButtonElement>(
			'button[data-testid="row-pin"]',
		);
	};
	beforeEach(() => {
		resetAdmission();
		pins.calls.length = 0;
	});

	it.each(["button first", "shortcut first"])(
		"sends one request while the first is on its way, %s",
		async (order) => {
			let land = () => {};
			pins.answer = () =>
				new Promise((done) => {
					land = () => done({});
				});
			const button = await draw(thread());
			const press = async (first: boolean) =>
				act(async () => {
					if ((order === "button first") === first) button?.click();
					else runAction("thread.pin", ctx);
				});
			await press(true);
			await press(false);
			expect(pins.calls).toEqual([{ id: "t-1", on: true }]);
			await act(async () => land());
			pins.answer = () => Promise.resolve({});
			await press(false);
			expect(pins.calls).toHaveLength(2);
		},
	);

	it("says a refused pin, and Try again sends the same one", async () => {
		pins.answer = () => Promise.reject(new Error("The host is offline"));
		const button = await draw(thread());
		await act(async () => button?.click());
		expect(said).toMatchObject([
			{ title: "Not pinned", description: "The host is offline", gone: false },
		]);
		pins.answer = () => Promise.resolve({});
		await act(async () => said[0]?.action?.props.onClick());
		expect(said).toMatchObject([{ gone: true }]);
		expect(pins.calls).toEqual([
			{ id: "t-1", on: true },
			{ id: "t-1", on: true },
		]);
	});
});
