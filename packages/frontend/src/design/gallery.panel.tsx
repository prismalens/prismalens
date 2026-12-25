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
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { Loading, Problem } from "@/components/shared/State";
import type { AppCtx } from "@/components/shell/app.actions";
import type {
	DiffFileCtx,
	DiffLineCtx,
} from "@/components/thread/diff/diff.actions";
import { DetailsFolder } from "@/components/thread/panel/DetailsActions";
import type {
	DetailsCtx,
	EditorChoice,
} from "@/components/thread/panel/details.actions";
import { createDock } from "@/components/thread/panel/dock-store";
import type { OpenAsk } from "@/components/thread/panel/dock-tabs";
import { KindTab } from "@/components/thread/panel/KindTab";
import {
	PullRequestsTab,
	SubagentsTab,
} from "@/components/thread/panel/ListTabs";
import { openStates } from "@/components/thread/panel/open-state";
import { searchOfTab } from "@/components/thread/panel/open-tab";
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
import { PANEL_TABS } from "@/components/thread/panel/panel-tabs";
import { ThreadPanel } from "@/components/thread/panel/ThreadPanel";
import { PlanSection } from "@/components/thread/panel/ThreadSections";
import type { Panel } from "@/components/thread/panel/use-panel";
import type { PaneTool } from "@/components/thread/panel/use-thread-panes";
import { levelModeId } from "@/lib/access-levels";
import { bindingOf } from "@/lib/shortcuts";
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

const box = "flex flex-col gap-2 rounded-pool bg-surface-1 p-2";

const PROJECT: Extract<ThreadContext, { kind: "project" }> = {
	...base,
	kind: "project",
	project: { id: "p1", name: "acme/shop" },
	scripts: [{ runner: "pnpm", name: "test", command: "pnpm run test" }],
};
/** The owner's Scripts: stored first with their menus, then what the folder declares; then none. */
const SCRIPT_KINDS: (typeof PROJECT)[] = [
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
const PANE_TOOLS: PaneTool[] = PANEL_TABS.flatMap(({ id, label, offer }) =>
	offer
		? {
				id,
				label,
				action: offer.action,
				...(id === "terminal"
					? {
							unavailable: {
								why: "The terminal opens only on the host.",
								next: "Open PrismaLens on that machine, or use Copy on any command.",
								short: "Only on the host",
							},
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
			totals={{ added: 120, removed: 14 }}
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

const OPEN_STATES = openStates({
	totals: { added: 120, removed: 14 },
	facts: PANEL_FACTS,
	shells: 2,
});
const OPEN_ROWS: OpenRow[] = PANE_TOOLS.map(({ label, ...t }) => ({
	...t,
	name: label,
	state: OPEN_STATES[t.id],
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
		id: "pane-lists",
		title: "Pull requests and Sub-agents: loading, none, not read",
		render: () => (
			<div className="grid gap-4 md:grid-cols-3">
				<div className={box} data-kit-state="list-loading">
					<PullRequestsTab
						prs={undefined}
						failed={false}
						onRetry={noopFile}
						onOpen={noopFile}
					/>
				</div>
				<div className={box} data-kit-state="list-empty">
					<PullRequestsTab
						prs={[]}
						failed={false}
						onRetry={noopFile}
						onOpen={noopFile}
					/>
					<SubagentsTab
						agents={[]}
						harness={null}
						failed={false}
						onRetry={noopFile}
						onOpen={noopFile}
					/>
				</div>
				<div className={box} data-kit-state="list-failed">
					<SubagentsTab
						agents={undefined}
						harness={null}
						failed
						onRetry={noopFile}
						onOpen={noopFile}
					/>
				</div>
			</div>
		),
	},
	{
		id: "details-plan-steps",
		title: "The agent's plan",
		render: () => (
			<div className={box} data-kit-state="details-plan">
				<p className="px-2 text-meta text-text-3">
					Two done, one under way, two to go
				</p>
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
		title: "What + opens: the types, with their live state",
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
		id: "kind-scripts",
		title:
			"Project scripts: stored ones the owner changes, then detected; then none",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				{SCRIPT_KINDS.map((c) => (
					<div key={c.scripts.length} className={box}>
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
	...panelStates,
	// The browser pane keeps its states in its own file (#1061).
	...browserGallery,
];
