// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectImportResult,
	ProjectImportScan,
} from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type ImportDone, ImportProjects } from "./ImportProjects";

type Opts<T> = { onSuccess?: (data: T) => void };
type Results = ProjectImportResult["results"];

const SCAN: ProjectImportScan = {
	candidates: [
		{
			path: "/home/u/old",
			shownPath: "~/old",
			name: "old",
			remote: null,
			plain: true,
			lastUsed: 1_000,
			agents: [{ agent: "codex", lastUsed: 1_000, sessions: 1 }],
			checked: true,
			alreadyAdded: false,
		},
		{
			path: "/home/u/mid",
			shownPath: "~/mid",
			name: "mid",
			remote: null,
			plain: false,
			lastUsed: 2_000,
			agents: [{ agent: "claude-code", lastUsed: 2_000, sessions: 3 }],
			checked: true,
			alreadyAdded: false,
		},
		{
			path: "/home/u/new",
			shownPath: "~/new",
			name: "new",
			remote: null,
			plain: false,
			lastUsed: 3_000,
			agents: [{ agent: "codex", lastUsed: 3_000, sessions: 2 }],
			checked: true,
			alreadyAdded: false,
		},
	],
	agents: [
		{
			agent: "codex",
			name: "Codex",
			state: "found",
			found: 2,
			cutShort: false,
		},
	],
	dropped: { otherDrives: 0, notInTime: 0, overLimit: 0 },
};

const scanState: {
	data: ProjectImportScan | undefined;
	isPending: boolean;
	isError: boolean;
	error: unknown;
} = { data: undefined, isPending: false, isError: false, error: null };
const commitCalls: string[][] = [];
/** True: a commit stays pending until `releaseCommit` runs, as a slow request does. */
let holdCommit = false;
let commitPending = false;
let releaseCommit: (() => void) | null = null;
let commitReply: (paths: string[]) => Results = () => [];
let holdScan: (() => void) | null = null;
let holding = false;

vi.mock("@/lib/api/hooks/use-project-import", () => ({
	useScanImport: () => ({
		...scanState,
		mutate: (_: unknown, o?: Opts<ProjectImportScan>) => {
			const finish = () => {
				scanState.isPending = false;
				scanState.data = SCAN;
				o?.onSuccess?.(SCAN);
			};
			if (holding) {
				scanState.isPending = true;
				holdScan = finish;
			} else finish();
		},
	}),
	useCommitImport: () => ({
		isPending: commitPending,
		isError: false,
		error: null,
		mutate: (
			{ paths }: { paths: string[] },
			o?: Opts<{ results: Results }>,
		) => {
			commitCalls.push(paths);
			const reply = () => {
				commitPending = false;
				o?.onSuccess?.({ results: commitReply(paths) });
			};
			if (holdCommit) {
				commitPending = true;
				releaseCommit = reply;
			} else reply();
		},
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let done: ImportDone[];
let chose: number;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	Object.assign(scanState, {
		data: undefined,
		isPending: false,
		isError: false,
		error: null,
	});
	commitCalls.length = 0;
	holdCommit = false;
	commitPending = false;
	releaseCommit = null;
	holding = false;
	holdScan = null;
	done = [];
	chose = 0;
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const render = (tick = 0) =>
	act(() =>
		root.render(
			<TooltipProvider>
				<ImportProjects
					key={0}
					autoStart
					onDone={(d) => done.push(d)}
					onChooseFolder={() => {
						chose += 1;
					}}
					head={() => <span data-tick={tick} />}
				/>
			</TooltipProvider>,
		),
	);

const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) => act(() => byId(id)?.click());
const outcomes = () =>
	[...container.querySelectorAll('[data-testid="import-result"]')].map(
		(e) => `${e.textContent}|${e.getAttribute("data-outcome")}`,
	);

const row = (
	path: string,
	outcome: Results[number]["outcome"],
	reason?: string,
) => ({
	path,
	outcome,
	repositoryId: outcome === "failed" ? null : `repo:${path}`,
	...(reason ? { reason } : {}),
});

describe("a row of Your agents", () => {
	const DAY = 24 * 3_600_000;
	const rowNamed = () =>
		container.querySelector<HTMLElement>(
			'[data-testid="import-row"]',
		) as HTMLElement;

	it("says which agents, how many conversations, when last and the repository", () => {
		const at = Date.now() - 3 * DAY - 60_000;
		const before = SCAN.candidates;
		SCAN.candidates = [
			{
				path: "/home/u/shop",
				shownPath: "~/shop",
				name: "shop",
				remote: "github.com/acme/storefront",
				plain: false,
				lastUsed: at,
				agents: [
					{ agent: "codex", lastUsed: at, sessions: 2 },
					{ agent: "claude-code", lastUsed: at, sessions: 3 },
				],
				checked: true,
				alreadyAdded: false,
			},
		];
		try {
			render();
			const row = rowNamed();
			expect(
				[...row.querySelectorAll('[role="img"]')].map((e) =>
					e.getAttribute("aria-label"),
				),
			).toEqual(["Codex", "claude-code"]);
			expect(
				row.querySelector('[data-testid="import-conversations"]')?.textContent,
			).toBe("5 conversations");
			expect(row.querySelector("time")?.textContent).toBe("3d");
			expect(row.textContent).toContain("acme/storefront");
		} finally {
			SCAN.candidates = before;
		}
	});

	it('says "1 conversation" for one', () => {
		render();
		expect(
			rowNamed().querySelector('[data-testid="import-conversations"]')
				?.textContent,
		).toBe("1 conversation");
	});
});

describe("ImportProjects commit (#1239 (e) Done when 4)", () => {
	it("fits the candidate name while retaining the checkbox label", () => {
		render();
		const candidate = container.querySelector<HTMLElement>(
			'[data-testid="import-row"]',
		);
		const checkbox = candidate?.querySelector('[role="checkbox"]');
		const nameId = checkbox?.getAttribute("aria-labelledby")?.split(" ")[0];
		const name = nameId ? document.getElementById(nameId) : null;
		expect(name?.textContent).toBe("old");
		expect(name?.getAttribute("data-behaviour")).toBe("text-fit");
	});
	it("shows the full candidate name in a hint when it overflows", async () => {
		render();
		const name = container.querySelector<HTMLElement>(
			'[data-testid="import-row"] [id$="-name"]',
		);
		if (!name) throw new Error("Candidate name is missing");
		Object.defineProperties(name, {
			scrollWidth: { value: 200 },
			clientWidth: { value: 20 },
		});
		await act(async () => {
			name.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 450));
		});
		expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("old");
	});
	it("lists every pre-checked row and labels the commit Add 3 projects", () => {
		render();
		expect(
			[...container.querySelectorAll('[data-testid="import-row"]')].map((e) =>
				e.getAttribute("data-checked"),
			),
		).toEqual(["true", "true", "true"]);
		expect(byId("import-add")?.textContent).toBe("Add 3 projects");
		expect(byId("import-notes")?.textContent).toBe("Codex: 2 found");
	});

	it("keeps mixed results on screen after a re-render, Retry resends only the failed row, and Continue opens the newest row that has a project", () => {
		commitReply = () => [
			row("/home/u/old", "added"),
			row("/home/u/mid", "already-added"),
			row("/home/u/new", "failed", "Not a folder any more"),
		];
		render();
		click("import-add");
		expect(commitCalls).toEqual([
			["/home/u/old", "/home/u/mid", "/home/u/new"],
		]);
		expect(done).toEqual([]);
		// The project list refreshing re-renders the screen; the results stay.
		render(1);
		expect(outcomes()).toEqual([
			"oldAdded|added",
			"midAlready added|already-added",
			"newNot a folder any more|failed",
		]);

		commitReply = () => [row("/home/u/new", "failed", "Still not")];
		click("import-retry");
		expect(commitCalls[1]).toEqual(["/home/u/new"]);

		click("import-continue");
		expect(done).toEqual([
			{
				repositoryId: "repo:/home/u/mid",
				agents: [{ agent: "claude-code", lastUsed: 2_000 }],
				added: 1,
			},
		]);
	});

	it("leaves a row that came back unchecked out of the paths Add sends", () => {
		const candidates = SCAN.candidates;
		SCAN.candidates = [
			...candidates,
			{
				path: "/home/u/skip",
				shownPath: "~/skip",
				name: "skip",
				remote: null,
				plain: false,
				lastUsed: 500,
				agents: [],
				checked: false,
				alreadyAdded: false,
			},
		];
		commitReply = (paths) => paths.map((p) => row(p, "added"));
		try {
			render();
		} finally {
			SCAN.candidates = candidates;
		}
		const checked = [
			...container.querySelectorAll('[data-testid="import-row"]'),
		].map((e) => [
			e.querySelector('[id$="-name"]')?.textContent,
			e.getAttribute("data-checked"),
		]);
		expect([checked, byId("import-add")?.textContent]).toEqual([
			[
				["old", "true"],
				["mid", "true"],
				["new", "true"],
				["skip", "false"],
			],
			"Add 3 projects",
		]);
		click("import-add");
		expect(commitCalls).toEqual([
			["/home/u/old", "/home/u/mid", "/home/u/new"],
		]);
	});

	it("opens the composer of the newest row directly when no row failed", () => {
		commitReply = (paths) => paths.map((p) => row(p, "added"));
		render();
		click("import-add");
		expect(done).toEqual([
			{
				repositoryId: "repo:/home/u/new",
				agents: [{ agent: "codex", lastUsed: 3_000 }],
				added: 3,
			},
		]);
	});

	it("opens no composer when every row failed, and offers Retry and Choose a folder without Continue", () => {
		commitReply = (paths) => paths.map((p) => row(p, "failed", "No access"));
		render();
		click("import-add");
		expect(done).toEqual([]);
		expect(byId("import-continue")).toBeNull();
		expect(byId("import-retry")?.textContent).toBe("Retry");
		expect(container.querySelector('[role="status"]')?.textContent).toBe(
			"No project could be added.",
		);
		click("import-choose-folder");
		expect(chose).toBe(1);
	});
});

describe("ImportProjects one completion (#1239 (e))", () => {
	const mixed = () => [
		row("/home/u/old", "added"),
		row("/home/u/mid", "already-added"),
		row("/home/u/new", "failed", "Not a folder any more"),
	];
	const retried = {
		repositoryId: "repo:/home/u/new",
		agents: [{ agent: "codex", lastUsed: 3_000 }],
		added: 2,
	};

	it("disables Continue while Retry is pending, so the retry's success is the only completion", () => {
		commitReply = mixed;
		render();
		click("import-add");
		holdCommit = true;
		commitReply = () => [row("/home/u/new", "added")];
		click("import-retry");
		render(1);
		const disabled = byId("import-continue")?.hasAttribute("disabled");
		click("import-continue");
		const beforeRelease = done.length;
		act(() => releaseCommit?.());
		expect([disabled, beforeRelease, done]).toEqual([true, 0, [retried]]);
	});

	it("sends no Retry once Continue has completed, and completes once", () => {
		commitReply = mixed;
		render();
		click("import-add");
		click("import-continue");
		click("import-retry");
		expect([commitCalls, done]).toEqual([
			[["/home/u/old", "/home/u/mid", "/home/u/new"]],
			[
				{
					repositoryId: "repo:/home/u/mid",
					agents: [{ agent: "claude-code", lastUsed: 2_000 }],
					added: 1,
				},
			],
		]);
	});
});

describe("ImportProjects focus (#1239 round 2)", () => {
	it("moves focus to the scanning line after Look for projects, then to the count when the list arrives", () => {
		holding = true;
		const draw = () =>
			act(() =>
				root.render(
					<TooltipProvider>
						<ImportProjects
							onDone={(d) => done.push(d)}
							onChooseFolder={() => undefined}
							head={(start) => (
								<button type="button" data-testid="look" onClick={start}>
									Look for projects
								</button>
							)}
						/>
					</TooltipProvider>,
				),
			);
		draw();
		click("look");
		// The real mutation re-renders on pending; the mock does not.
		draw();
		expect(document.activeElement?.getAttribute("data-testid")).toBe(
			"import-scanning",
		);
		act(() => holdScan?.());
		draw();
		expect(document.activeElement?.getAttribute("data-testid")).toBe(
			"import-count",
		);
	});
});

describe("ImportProjects onOpenRows (#1239 round 2)", () => {
	const drawWith = (rows: (number | null)[]) =>
		act(() =>
			root.render(
				<TooltipProvider>
					<ImportProjects
						autoStart
						onDone={(d) => done.push(d)}
						onChooseFolder={() => {}}
						onOpenRows={(n) => {
							rows.push(n);
						}}
						head={() => null}
					/>
				</TooltipProvider>,
			),
		);

	it("reports null while the scan runs, 2 not-yet-added rows of 3 in the list, then 0 in the results", () => {
		const first = SCAN.candidates[0];
		SCAN.candidates[0] = { ...first, alreadyAdded: true, checked: false };
		try {
			holding = true;
			const rows: (number | null)[] = [];
			drawWith(rows);
			expect(rows.at(-1)).toBe(null);
			act(() => holdScan?.());
			drawWith(rows);
			expect(rows.at(-1)).toBe(2);
			commitReply = (paths) => paths.map((p) => row(p, "failed", "No access"));
			click("import-add");
			expect(rows.at(-1)).toBe(0);
			expect([...new Set(rows)]).toEqual([null, 2, 0]);
		} finally {
			SCAN.candidates[0] = first;
		}
	});
});

describe("ImportProjects scan notes (#1239 round 2)", () => {
	// The drawn middots are read in e2e/journeys/import-list-look.spec.ts: jsdom has no ::after.
	it("gives every note the after: class that draws the middot and the last: class that removes it", () => {
		const agents = SCAN.agents;
		SCAN.agents = [
			...agents,
			{
				agent: "claude-code",
				name: "Claude Code",
				state: "found",
				found: 1,
				cutShort: false,
			},
		];
		try {
			render();
		} finally {
			SCAN.agents = agents;
		}
		const items = [...(byId("import-notes")?.querySelectorAll("li") ?? [])];
		const marked = (li: Element) =>
			["after:content-['·']", "last:after:content-none"].every((c) =>
				li.classList.contains(c),
			);
		expect(items.map((li) => [li.textContent, marked(li)])).toEqual([
			["Codex: 2 found", true],
			["Claude Code: 1 found", true],
		]);
	});
});

describe("where the list takes focus once the scan lands", () => {
	const scrolls = vi.fn();
	const renderIn = (actionsIn?: HTMLElement) =>
		act(() =>
			root.render(
				<TooltipProvider>
					<ImportProjects
						autoStart
						onDone={(d) => done.push(d)}
						onChooseFolder={() => {}}
						actionsIn={actionsIn}
					/>
				</TooltipProvider>,
			),
		);
	beforeEach(() => {
		scrolls.mockClear();
		// happy-dom cannot scroll; the real scroll is held by the design matrix's dialog-import-long shots.
		Object.assign(Element.prototype, { scrollIntoView: scrolls });
	});

	it("in a dialog, moves focus to the found count", () => {
		const footer = document.createElement("div");
		document.body.append(footer);
		renderIn(footer);
		expect(byId("import-count")?.textContent).toBe("3 projects found");
		expect(document.activeElement).toBe(byId("import-count"));
		footer.remove();
	});

	it("on Welcome's own screen, focuses the count and never scrolls", () => {
		renderIn();
		expect(byId("import-count")?.textContent).toBe("3 projects found");
		expect(document.activeElement).toBe(byId("import-count"));
		expect(scrolls).not.toHaveBeenCalled();
	});
});

describe("an import row's checkbox tap area", () => {
	const classes = () =>
		container
			.querySelector('[data-testid="import-row"] [role="checkbox"]')
			?.className.split(" ") ?? [];

	it("is 24 px with a fine pointer from 768 px up, and 48 px on touch or below 768 px", () => {
		render();
		expect(classes()).toEqual(
			expect.arrayContaining([
				"after:size-6",
				"pointer-coarse:after:size-12",
				"max-md:after:size-12",
			]),
		);
	});
});
