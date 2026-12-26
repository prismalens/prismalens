// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	NO_CHECKS,
	type PlanEntry,
	PR_TONES,
	type PrTone,
	type ThreadContext,
	type ThreadLinks,
} from "@prismalens/contracts";
import { useState } from "react";
import { DetailsCard } from "@/components/kit/DetailsCard";
import {
	BOX_H,
	DETAILS_LAYOUT,
	detailsRows,
} from "@/components/kit/details-registry";
import { keyText } from "@/components/kit/menu-entries";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { Loading, Problem } from "@/components/shared/State";
import type { AppCtx } from "@/components/shell/app.actions";
import type {
	DiffFileCtx,
	DiffLineCtx,
} from "@/components/thread/diff/diff.actions";
import {
	DetailsActions,
	DetailsFolder,
} from "@/components/thread/panel/DetailsActions";
import type {
	DetailsCtx,
	EditorChoice,
} from "@/components/thread/panel/details.actions";
import { createDock } from "@/components/thread/panel/dock-store";
import type { OpenAsk } from "@/components/thread/panel/dock-tabs";
import { KindTab } from "@/components/thread/panel/KindTab";
import { useDock } from "@/components/thread/panel/PanelDock";
import { type OpenRow, PanelPlus } from "@/components/thread/panel/PanelOpen";
import { PrView } from "@/components/thread/panel/PrView";
import {
	type PrWatch,
	PullRequestList,
	type PullRequestView,
} from "@/components/thread/panel/PullRequests";
import type { PaneCtx } from "@/components/thread/panel/pane.actions";
import {
	EMPTY_LAYOUT,
	writeLayout,
} from "@/components/thread/panel/panel-layout";
import { searchOfTab } from "@/components/thread/panel/panel-places";
import { PANEL_TABS } from "@/components/thread/panel/panel-tabs";
import { ThreadPanel } from "@/components/thread/panel/ThreadPanel";
import {
	PlanSection,
	StartedSection,
	startedHeading,
} from "@/components/thread/panel/ThreadSections";
import { startedCount } from "@/components/thread/panel/thread-details";
import type { Panel } from "@/components/thread/panel/use-panel";
import type { PaneTool } from "@/components/thread/panel/use-thread-panes";
import { levelModeId } from "@/lib/access-levels";
import { bindingOf } from "@/lib/shortcuts";
import { TERMINAL_WHY } from "@/lib/terminal/why";
import type { GallerySection } from "./gallery";
import { fixtureId } from "./gallery";
import { GALLERY_HARNESS } from "./gallery.app";
import { browserGallery } from "./gallery.browser";

const TONE_STATE: Record<PrTone, PullRequestView["state"]> = {
	ready: "open",
	open: "open",
	draft: "draft",
	attention: "open",
	failing: "open",
	merged: "merged",
	closed: "closed",
	unknown: "unknown",
};

const pr = (
	n: number,
	tone: PrTone,
	p: Partial<PullRequestView> = {},
): PullRequestView => ({
	id: `pr-${n}`,
	url: `https://example.com/acme/shop/pull/${n}`,
	host: "github",
	repo: "acme/shop",
	number: n,
	title: `Pull request ${tone}`,
	state: TONE_STATE[tone],
	review: "none",
	checks: NO_CHECKS,
	conflicts: false,
	tone,
	source: "agent",
	fetchedAt: "2026-11-05T12:00:00Z",
	...p,
});

const TONES = PR_TONES.map((t, i) => pr(100 + i, t));

const CHECKS: PullRequestView[] = [
	pr(201, "failing", {
		title: "Two failing, one running",
		checks: { state: "failing", total: 9, failed: 2, pending: 1 },
		review: "changes_requested",
		conflicts: true,
		checkRuns: [
			{ name: "build", state: "passing", appName: "CI" },
			{ name: "unit tests", state: "failing", appName: "CI" },
			{ name: "lint", state: "pending", appName: "CI" },
		],
	}),
	pr(202, "ready", {
		title: "All passing",
		checks: { state: "passing", total: 4, failed: 0, pending: 0 },
		review: "approved",
	}),
];

const WATCHES: PrWatch[] = [
	{ state: "watching" },
	{ state: "waiting" },
	{ state: "disconnected" },
	{ state: "expired", reason: "thread idle 7 days" },
	{ state: "stopped", reason: "merged" },
];

const LINKS: ThreadLinks = {
	startedBy: {
		id: fixtureId("t0"),
		title: "Checkout 502s after deploy",
		link: "/threads/t0",
		state: "running",
		unread: 0,
		via: "agent",
	},
	started: (
		[
			["t2", "queued", 0, "tester"],
			["t3", "running", 2, "reviewer"],
			["t4", "answered", 0, "docs"],
			["t5", "failed", 1, "build"],
			["t6", "stopped", 0, "deep"],
			["t7", "running", 0, "load"],
			["t8", "answered", 0, "cache"],
		] as const
	).map(([id, state, unread, what], i) => ({
		id,
		title: `Check the ${what} path`,
		link: `/threads/${id}`,
		state,
		unread,
		harness: "claude-code",
		via: (["agent", "fork", "fix", "side"] as const)[i % 4],
		startedAt: `2026-11-05T11:0${i}:00Z`,
		endedAt:
			state === "answered" || state === "stopped" || state === "failed"
				? `2026-11-05T11:${i + 3}5:00Z`
				: null,
	})),
	subagents: [
		{
			sessionId: "s-run",
			parentSessionId: null,
			title: "Read the pool settings",
			state: "running",
			startedAt: "2026-11-05T11:00:30Z",
			endedAt: null,
		},
		{
			sessionId: "s-fail",
			parentSessionId: null,
			title: "Bisect the deploy",
			state: "failed",
			startedAt: "2026-11-05T11:01:00Z",
			endedAt: "2026-11-05T11:03:20Z",
		},
		{
			sessionId: "s-done",
			parentSessionId: null,
			title: "Readiness check",
			state: "completed",
			startedAt: "2026-11-05T11:02:00Z",
			endedAt: "2026-11-05T11:02:48Z",
		},
	],
	allowance: { grantedAt: "2026-11-05T11:00:00Z" },
	chainId: "t0",
	limits: {
		agentsStartThreads: "ask",
		perStarter: 4,
		total: 10,
		turnsPerDay: 200,
		pairPerDay: 20,
	},
};

const base = {
	threadId: "t1",
	title: "Fix the checkout timeout",
	machine: { hostName: "build-box", os: "linux" as const, isHost: true },
	agent: { harness: "claude-code", model: "opus", effort: "high" },
	workspace: null,
	lineage: [],
	plan: null,
	pullRequests: [],
};

const KINDS: ThreadContext[] = [
	{
		...base,
		kind: "schedule",
		schedule: {
			id: "s1",
			name: "Morning check",
			recurrence: { type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" },
			nextRunAt: "2026-11-06T09:00:00Z",
			lastRuns: [
				{ id: "r1", status: "completed", at: "2026-11-05T09:00:00Z" },
				{ id: "r2", status: "failed", at: "2026-11-04T09:00:00Z" },
			],
		},
	},
	{
		...base,
		kind: "project",
		project: { id: "p1", name: "acme/shop" },
		scripts: [{ runner: "pnpm", name: "test", command: "pnpm run test" }],
	},
];

const box = "flex flex-col gap-2 rounded-pool bg-surface-1 p-2";

const PROJECT = KINDS.find((k) => k.kind === "project") as Extract<
	ThreadContext,
	{ kind: "project" }
>;
/** The owner's Scripts: stored first with their menus, then what the folder declares; then none. */
const SCRIPT_KINDS: ThreadContext[] = [
	{
		...PROJECT,
		machine: { ...PROJECT.machine, isOwner: true },
		scripts: [
			{ runner: "custom", id: "s1", name: "seed", command: "pnpm db:seed" },
			...PROJECT.scripts,
		],
	},
	{ ...PROJECT, machine: { ...PROJECT.machine, isOwner: true }, scripts: [] },
];

const EDITOR_WORD: Record<EditorChoice, string> = {
	vscode: "VS Code",
	cursor: "Cursor",
	zed: "Zed",
	jetbrains: "JetBrains",
	sublime: "Sublime Text",
	system: "Files",
};
const openWithCtx = (
	owner: boolean,
	newBranch?: DetailsCtx["newBranch"],
): DetailsCtx => ({
	branch: null,
	host: "github",
	ask: noopFile,
	openPr: noopFile,
	openFolder: noopFile,
	openTerminal: noopFile,
	editor: { current: "vscode", label: (e) => EDITOR_WORD[e] },
	openIn: noopFile,
	...(newBranch ? { newBranch } : {}),
	facts: {
		is: {
			folder: true,
			terminal: true,
			notOwner: !owner,
			"has.vscode": true,
			"has.zed": true,
			...(newBranch ? { branchAndPush: true } : {}),
		},
	},
});
const detachedRows = (pushable: boolean) => {
	const ctx = openWithCtx(true, {
		name: "prismalens/acme-shop-1f2e",
		pushable,
	});
	return detailsRows({
		kind: "thread",
		machine: "build-box · Linux",
		place: { name: "acme/shop", path: "/work/pl-1f2e/repo" },
		detached: "9f3c2ab",
		changes: { added: 12, removed: 3 },
		folder: <DetailsFolder ctx={ctx} />,
		actions: <DetailsActions ctx={ctx} primary="branchAndPush" />,
	});
};

/** UI 2's states in the gallery (#1024). Only UI 2 edits this file. */
const noopFile = () => {};
/** A file that can revert, for the diff-file menu state. */
const DIFF_FILE_CTX: DiffFileCtx = {
	viewFile: noopFile,
	openEditor: noopFile,
	copyPath: noopFile,
	attach: noopFile,
	revert: noopFile,
	facts: { is: { revertable: true } },
};

const DIFF_TREE_CTX: DiffFileCtx = {
	...DIFF_FILE_CTX,
	openDiff: noopFile,
	facts: { is: { tree: true } },
};
const DIFF_LINE_CTX: DiffLineCtx = {
	comment: noopFile,
	quote: noopFile,
	copy: noopFile,
	openEditor: noopFile,
	viewFile: noopFile,
	facts: {},
};

const paneCtx: PaneCtx = {
	keep: noopFile,
	move: noopFile,
	split: noopFile,
	another: noopFile,
	link: "https://prismalens.local/threads/t1?panel=changes",
	close: noopFile,
	closeOthers: noopFile,
	closeRight: noopFile,
	closeAll: noopFile,
	reopen: noopFile,
	facts: { is: { temporary: true, others: true, reopens: true } },
};

/** The types a thread offers, one unavailable, for `+` and the empty panel. */
const PANE_TOOLS: PaneTool[] = PANEL_TABS.flatMap(
	({ id, pane, label, offer }) =>
		offer
			? {
					id: pane,
					label,
					action: offer.action,
					...(id === "terminal"
						? {
								unavailable: TERMINAL_WHY["not-host"],
							}
						: {}),
				}
			: [],
);

const PANEL_FACTS = {
	prs: [
		pr(331, "failing", { title: "Roll the connection pool back" }),
		pr(332, "ready", { title: "Limit the pool in every environment" }),
	],
	subagents: [
		{ sessionId: "s1", title: "Read the pool settings", state: "running" },
		{ sessionId: "s2", title: "Compare p99 by deploy", state: "completed" },
	] as const,
	subject: null,
};

/** The panel with these tabs, drawn as the thread page draws it. */
function PanelOf({
	id,
	tabs = [],
	split,
	loading = false,
	phone = false,
}: {
	id: string;
	tabs?: readonly OpenAsk[];
	/** The last tab sits in a group of its own under the rest. */
	split?: boolean;
	loading?: boolean;
	phone?: boolean;
}) {
	const [dock] = useState(() => {
		writeLayout(`gallery-${id}`, EMPTY_LAYOUT);
		const d = createDock({
			threadId: `gallery-${id}`,
			glances: () => true,
			title: (t) => t.type,
		});
		const ids = tabs.map((t) => d.open(t));
		const last = ids.at(-1);
		if (split && last) d.split(last);
		if (ids[0]) d.show(ids[0]);
		return d;
	});
	const view = useDock(dock);
	const panel: Panel = {
		dock,
		view,
		open: true,
		show: noopFile,
		moveTo: noopFile,
		placeOf: (t) => ({ search: searchOfTab(t) ?? {} }),
		close: noopFile,
		toggle: noopFile,
		reveal: noopFile,
		focus: null,
		leave: () => false,
	};
	return (
		<ThreadPanel
			panel={panel}
			facts={PANEL_FACTS}
			tools={PANE_TOOLS}
			onOpenTool={noopFile}
			body={(t) =>
				loading ? (
					<Loading rows={3} />
				) : (
					<p className="px-3 pt-3 text-meta text-text-2">{t.key ?? t.type}</p>
				)
			}
			phone={phone}
			linkOf={(t) => `https://prismalens.local/threads/t1?panel=${t.type}`}
			onLeave={noopFile}
		/>
	);
}

const OPEN_ROWS: OpenRow[] = PANE_TOOLS.map(({ label, ...t }) => ({
	...t,
	name: label,
	run: noopFile,
}));

const OPEN_CTX: AppCtx = {
	facts: {
		is: {
			paneBrowser: true,
			paneChanges: true,
			paneFiles: true,
			panePulls: true,
			paneSubagents: true,
		},
	},
};

const TAB_ROW: OpenAsk[] = [
	{ type: "changes", from: "plus" },
	{ type: "files", from: "plus" },
	{ type: "pull-request", key: "pr-331", from: "plus" },
	{ type: "sub-agent", key: "s1", from: "plus" },
	{ type: "file", key: "shop:src/pool.ts", from: "list" },
];

const PLAN: PlanEntry[] = [
	{ content: "Read the pool settings in db.ts", status: "completed" },
	{ content: "Compare p99 before and after d37d888", status: "completed" },
	{
		content:
			"Restore the orders index the list query lost, with a migration that builds it concurrently so checkout keeps writing",
		status: "in_progress",
	},
	{ content: "Run the checkout e2e", status: "pending" },
	{ content: "Open a PR", status: "pending" },
];

const panelStates: GallerySection[] = [
	{
		id: "pane-frames",
		title: "The panel's frame: one tab, two groups, loading",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				<div
					className="flex h-[240px] min-w-0 flex-col gap-2"
					data-kit-state="pane-one-tab"
				>
					<span className="text-meta text-text-3">One tab</span>
					<PanelOf id="one" tabs={[{ type: "changes", from: "plus" }]} />
				</div>
				<div
					className="flex h-[420px] min-w-0 flex-col gap-2"
					data-kit-state="pane-split"
				>
					<span className="text-meta text-text-3">
						Two groups, side by side
					</span>
					<PanelOf id="split" tabs={TAB_ROW.slice(0, 2)} split />
				</div>
				<div
					className="flex h-[240px] min-w-0 flex-col gap-2"
					data-kit-state="pane-loading"
				>
					<span className="text-meta text-text-3">A tab while it loads</span>
					<PanelOf id="loading" tabs={TAB_ROW.slice(0, 2)} loading />
				</div>
			</div>
		),
	},
	{
		id: "details-plan",
		title: "The agent's plan: two done, one under way, two to go",
		render: () => (
			<div className={box}>
				<PlanSection plan={PLAN} />
			</div>
		),
	},
];

export const panelGallery: GallerySection[] = [
	{
		id: "pane-tabs",
		title:
			"The panel's tabs: the shown one by name, a temporary one in italics",
		render: () => (
			<div className="flex h-[200px] w-full max-w-[640px] flex-col">
				<PanelOf id="tabs" tabs={TAB_ROW} />
			</div>
		),
	},
	{
		id: "pane-phone",
		title: "The panel on a phone: a list of the open tabs",
		render: () => (
			<div className="flex h-[240px] w-full max-w-[390px] flex-col">
				<PanelOf id="phone" tabs={TAB_ROW} phone />
			</div>
		),
	},
	{
		id: "pane-tab-menu",
		title: "A tab's menu: keep, split, move, link, close",
		render: () => (
			<div className="flex h-[440px] justify-start">
				<SurfaceMore id="pane.tab" ctx={paneCtx} open align="start" />
			</div>
		),
	},
	{
		id: "pane-menu",
		title: "What + opens: the types, with their keys",
		render: () => (
			<div className="flex h-[260px] justify-start">
				<PanelPlus
					ctx={OPEN_CTX}
					rows={OPEN_ROWS}
					open
					onOpenChange={noopFile}
				/>
			</div>
		),
	},
	{
		id: "pane-new-tab",
		title: "The empty panel: the rows of + as a list",
		render: () => (
			<div className="flex h-[560px] w-full max-w-[420px] flex-col">
				<PanelOf id="empty" />
			</div>
		),
	},
	{
		id: "diff-tree-menu",
		title: "A changed file's row in the tree: right-click or Shift+F10",
		render: () => (
			<div className="flex h-[260px] justify-start">
				<SurfaceMore id="diff.tree" ctx={DIFF_TREE_CTX} open align="start" />
			</div>
		),
	},
	{
		id: "diff-line-menu",
		title: "A line of the diff: right-click",
		render: () => (
			<div className="flex h-[220px] justify-start">
				<SurfaceMore id="diff.line" ctx={DIFF_LINE_CTX} open align="start" />
			</div>
		),
	},
	{
		id: "diff-file-menu",
		title: "The open file's actions: ⋯ and right-click",
		render: () => (
			<div className="flex h-[260px] justify-start">
				<SurfaceMore id="diff.file" ctx={DIFF_FILE_CTX} open align="start" />
			</div>
		),
	},
	{
		id: "pr-tones",
		title: "Pull requests: every tone, each with its word",
		render: () => (
			<div className={box}>
				<PullRequestList prs={TONES} onOpen={() => undefined} />
			</div>
		),
	},
	{
		id: "pr-checks",
		title: "Pull requests: checks, review and a merge conflict",
		render: () => (
			<div className={box}>
				<PullRequestList prs={CHECKS} onOpen={() => undefined} />
			</div>
		),
	},
	{
		id: "pr-watch",
		title: "Pull requests: the watch line in each state",
		render: () => (
			<div className={box}>
				{WATCHES.map((watch, i) => (
					<div key={watch.state} className="h-[150px] overflow-hidden">
						<PrView
							pr={pr(300 + i, "open", { title: `Watch ${watch.state}`, watch })}
							onWatch={() => undefined}
						/>
					</div>
				))}
			</div>
		),
	},
	{
		id: "thread-links",
		title: "Sub-agents tab: started by, then sub-agents and started threads",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				<div className={box}>
					<p className="px-2 text-meta text-text-2">
						{startedHeading(startedCount(LINKS).running)}
					</p>
					<StartedSection
						links={LINKS}
						isHost
						harness="claude-code"
						onRevoke={() => undefined}
						onOpenSubagent={() => undefined}
					/>
				</div>
				<div className={box}>
					<p className="px-2 text-meta text-text-2">{startedHeading(0)}</p>
					<StartedSection
						links={{
							...LINKS,
							started: LINKS.started.filter((l) => l.state === "answered"),
							subagents: LINKS.subagents?.filter(
								(s) => s.state === "completed",
							),
							allowance: null,
						}}
						isHost
						harness="claude-code"
					/>
				</div>
			</div>
		),
	},
	{
		id: "list-tabs-failed",
		title: "Pull requests and Sub-agents tabs: the read failed",
		render: () => (
			<div className={box}>
				<Problem text="Pull requests didn't load" onRetry={() => undefined} />
				<Problem text="Sub-agents didn't load" onRetry={() => undefined} />
			</div>
		),
	},
	{
		id: "kinds",
		title: "The panel's kind tab, per kind",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				{KINDS.map((c) => (
					<div key={c.kind} className={box}>
						<KindTab context={c} />
					</div>
				))}
			</div>
		),
	},
	{
		id: "kind-scripts",
		title:
			"Project scripts: stored ones the owner changes, then detected; then none",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				{SCRIPT_KINDS.map((c) => (
					<div
						key={c.kind + String(c.kind === "project" && c.scripts.length)}
						className={box}
					>
						<KindTab context={c} />
					</div>
				))}
			</div>
		),
	},
	{
		id: "details-open-with",
		title:
			"Open with: the default in words, the rest behind the chevron (owner, then another device)",
		render: () => (
			<div className="flex flex-col gap-3">
				{[true, false].map((owner) => (
					<Surface
						key={String(owner)}
						id="thread.details"
						ctx={openWithCtx(owner)}
					>
						<div className="flex items-center gap-2">
							<DetailsFolder ctx={openWithCtx(owner)} />
							<SurfaceMore id="thread.details" ctx={openWithCtx(owner)} />
						</div>
					</Surface>
				))}
			</div>
		),
	},
	{
		id: "details-detached",
		title:
			"A detached worktree: its tip, and a branch to make (pushable, then not)",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				{[true, false].map((pushable) => (
					// Wide enough that "Open with" never folds: at 280 px Linux fonts fold it and Windows' don't.
					<div key={String(pushable)} className="w-full max-w-[360px]">
						<DetailsCard
							rows={detachedRows(pushable)}
							layout={DETAILS_LAYOUT.thread}
							height={BOX_H}
						/>
					</div>
				))}
			</div>
		),
	},
	...panelStates,
	// The browser pane keeps its states in its own file (#1061).
	...browserGallery,
];
