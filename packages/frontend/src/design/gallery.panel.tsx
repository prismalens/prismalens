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
import { DetailsCard } from "@/components/kit/DetailsCard";
import {
	BOX_H,
	DETAILS_LAYOUT,
	detailsRows,
} from "@/components/kit/details-registry";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import type { RunStep } from "@/components/run/run-steps";
import { Loading, Problem } from "@/components/shared/State";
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
import { KindTab } from "@/components/thread/panel/KindTab";
import { NewTabPage } from "@/components/thread/panel/PaneBodies";
import { PaneMenu, type PaneTool } from "@/components/thread/panel/PaneMenu";
import { PrView } from "@/components/thread/panel/PrView";
import {
	type PrWatch,
	PullRequestList,
	type PullRequestView,
} from "@/components/thread/panel/PullRequests";
import type { PaneCtx } from "@/components/thread/panel/pane.actions";
import { StepsList } from "@/components/thread/panel/ThreadFilesAndSteps";
import {
	PlanSection,
	SessionSection,
	StartedSection,
	startedHeading,
} from "@/components/thread/panel/ThreadSections";
import { ThreadSidePanel } from "@/components/thread/panel/ThreadSidePanel";
import { startedCount } from "@/components/thread/panel/thread-details";
import { levelModeId } from "@/lib/access-levels";
import type { GallerySection } from "./gallery";
import { fixtureId } from "./gallery";
import { GALLERY_HARNESS } from "./gallery.app";
import { browserGallery } from "./gallery.browser";
import { subagentStudy } from "./gallery.subagents";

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

const TOKENS = {
	input: 1800,
	output: 350,
	cacheRead: 0,
	cacheWrite: 0,
	total: 2150,
};
/** The Session section's usage in each state (#1176 D10). */
const USAGES: {
	caption: string;
	context: Parameters<typeof SessionSection>[0]["context"];
}[] = [
	{
		caption: "Usage, two currencies, a resumed session",
		context: {
			...base,
			usage: {
				context: { used: 48_000, size: 200_000, at: "2026-11-05T11:58:00Z" },
				turns: 3,
				tokens: TOKENS,
				costs: [
					{ amount: 0.15, currency: "USD" },
					{ amount: 1, currency: "EUR" },
				],
				unpricedTurns: 0,
			},
			session: {
				how: "resume",
				cause: "follow_up",
				harness: "claude-code",
				model: "opus",
			},
		},
	},
	{
		caption: "Context at 85% (warn), one turn unpriced, a new session",
		context: {
			...base,
			usage: {
				context: { used: 170_000, size: 200_000, at: "2026-11-05T11:58:00Z" },
				turns: 4,
				tokens: TOKENS,
				costs: [{ amount: 0.42, currency: "USD" }],
				unpricedTurns: 1,
			},
			session: {
				how: "new",
				cause: "follow_up",
				harness: "claude-code",
				model: "opus",
			},
		},
	},
	{
		caption: "Context at 95% (danger), no turn priced",
		context: {
			...base,
			usage: {
				context: { used: 190_000, size: 200_000, at: "2026-11-05T11:58:00Z" },
				turns: 2,
				tokens: TOKENS,
				costs: [],
				unpricedTurns: 2,
			},
			session: null,
		},
	},
	{
		caption: "Nothing reported, no session recorded",
		context: { ...base, session: null },
	},
];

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

const paneCtx = (shown: boolean): PaneCtx => ({
	show: noopFile,
	tile: noopFile,
	close: noopFile,
	closeTab: noopFile,
	closeOthers: noopFile,
	move: noopFile,
	widen: noopFile,
	link: "https://prismalens.local/threads/t1?panel=changes",
	facts: { is: { shown, tileable: !shown, widenable: true, others: true } },
});

/** The tools a thread offers, one unavailable, for the New tab page and the pane menu. */
const PANE_TOOLS: PaneTool[] = [
	{
		id: "thread",
		label: "Details",
		detail: "Pull requests, child threads, steps",
		keys: ["Alt", "1"],
	},
	{
		id: "changes",
		label: "Changes",
		detail: "The diff, by turn or against base",
		keys: ["Alt", "2"],
	},
	{
		id: "files",
		label: "Files",
		detail: "The worktree's files",
		keys: ["Alt", "3"],
	},
	{
		id: "browser",
		label: "Browser",
		detail: "A browser you and the agent share",
		keys: ["Alt", "4"],
	},
	{
		id: "terminal",
		label: "Terminal",
		detail: "A shell on the host, below the thread",
		keys: ["Ctrl", "`"],
		unavailable: {
			why: "The terminal opens only on the host.",
			next: "Open PrismaLens on that machine, or use Copy on any command.",
		},
	},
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

const STEP_AT = "2026-11-05T12:00:00Z";
const step = (n: number, p: Partial<RunStep>): RunStep => ({
	n,
	callId: `c${n}`,
	title: `rg -n "orders_created_at" services/api`,
	command: `rg -n "orders_created_at" services/api`,
	kind: "command",
	node: "command",
	verb: "Ran",
	ok: true,
	unfinished: false,
	output: "",
	at: STEP_AT,
	took: 0.4,
	input: null,
	...p,
});
const STEPS: RunStep[] = [
	step(1, {}),
	step(2, {
		title: "Read services/api/list.ts",
		command: "services/api/list.ts",
		kind: "file",
		node: "read",
		verb: "Read",
		at: "2026-11-05T12:00:04Z",
	}),
	step(3, {
		title: "pnpm test --filter api",
		command: "pnpm test --filter api",
		ok: false,
		at: "2026-11-05T12:00:31Z",
	}),
	step(4, {
		title: "git log -n 5 --oneline",
		command: "git log -n 5 --oneline",
		at: "2026-11-05T12:01:02Z",
	}),
];

/** Full access runs this agent unsandboxed, and its tools never connected: both rows read amber. */
const UNSANDBOXED = {
	...GALLERY_HARNESS,
	checked: GALLERY_HARNESS.checked && {
		...GALLERY_HARNESS.checked,
		outcome: "answers-acp" as const,
		sandbox: {
			[levelModeId(GALLERY_HARNESS, "full-access")]: {
				state: "none" as const,
				reason: "full access turns the sandbox off",
			},
		},
	},
};

const panelStates: GallerySection[] = [
	{
		id: "pane-frames",
		title: "The panel frame: one pane, a view in its place, two tiled, loading",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				<div
					className="flex h-[200px] min-w-0 flex-col gap-2"
					data-kit-state="pane-one-tab"
				>
					<span className="text-meta text-text-3">
						One pane: its name as the title, New tab beside Close
					</span>
					<ThreadSidePanel
						tabs={[{ id: "changes", label: "Changes" }]}
						tab="changes"
						onTab={noopFile}
						onClose={noopFile}
						onNewTab={noopFile}
						content={<p className="px-3 text-meta text-text-2">The diff</p>}
					/>
				</div>
				<div
					className="flex h-[200px] min-w-0 flex-col gap-2"
					data-kit-state="pane-override"
				>
					<span className="text-meta text-text-3">
						A sub-agent's view in place of the tabs
					</span>
					<ThreadSidePanel
						tabs={[
							{ id: "thread", label: "Details" },
							{ id: "changes", label: "Changes" },
						]}
						tab="thread"
						onTab={noopFile}
						onClose={noopFile}
						content={null}
						override={
							<p className="px-3 text-meta text-text-2">
								Read the pool settings: 14 steps
							</p>
						}
						overrideLabel="Sub-agent"
					/>
				</div>
				<div
					className="flex h-[280px] min-w-0 flex-col gap-2"
					data-kit-state="pane-split"
				>
					<span className="text-meta text-text-3">
						Two panes tiled, the lower one flagged
					</span>
					<ThreadSidePanel
						tabs={[
							{ id: "changes", label: "Changes" },
							{ id: "files", label: "Files", flagged: 2 },
						]}
						tab="changes"
						onTab={noopFile}
						onClose={noopFile}
						content={<p className="px-3 text-meta text-text-2">The diff</p>}
						split={{
							label: "Terminal",
							content: (
								<p className="px-3 font-mono text-meta text-text-2">
									$ pnpm test
								</p>
							),
							onClose: noopFile,
							ratio: 0.6,
							onRatio: noopFile,
						}}
						paneCtx={(id) => paneCtx(id === "changes")}
					/>
				</div>
				<div
					className="flex h-[200px] min-w-0 flex-col gap-2"
					data-kit-state="pane-loading"
				>
					<span className="text-meta text-text-3">A pane while it loads</span>
					<ThreadSidePanel
						tabs={[
							{ id: "thread", label: "Details" },
							{ id: "files", label: "Files" },
						]}
						tab="files"
						onTab={noopFile}
						onClose={noopFile}
						content={<Loading rows={3} />}
					/>
				</div>
			</div>
		),
	},
	{
		id: "details-plan-steps",
		title: "Details: the agent's plan, and the run's steps",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				<div className={box} data-kit-state="details-plan">
					<p className="px-2 text-meta text-text-3">
						Two done, one under way, two to go
					</p>
					<PlanSection plan={PLAN} />
				</div>
				<div className={box} data-kit-state="details-steps">
					<p className="px-2 text-meta text-text-3">
						Steps, one failed; a filter narrows them
					</p>
					<StepsList
						steps={STEPS}
						files={{ stepFile: () => null, onOpen: noopFile }}
						onJump={noopFile}
					/>
				</div>
			</div>
		),
	},
	{
		id: "session-warnings",
		title: "Session: no sandbox and no tools, in amber",
		render: () => (
			<div className={box} data-kit-state="session-warnings">
				<SessionSection
					context={base}
					access="full-access"
					harness={UNSANDBOXED}
					toolConnections={{ first: false }}
				/>
			</div>
		),
	},
];

export const panelGallery: GallerySection[] = [
	...subagentStudy,
	{
		id: "pane-tabs",
		title: "Pane tabs: right-click a tab to show, tile or link it",
		render: () => (
			<div className="h-[160px] w-full max-w-[360px]">
				<ThreadSidePanel
					tabs={[
						{ id: "thread", label: "Details" },
						{ id: "changes", label: "Changes" },
						{ id: "files", label: "Files" },
					]}
					tab="changes"
					onTab={noopFile}
					onClose={noopFile}
					content={null}
					paneCtx={(id) => paneCtx(id === "changes")}
				/>
			</div>
		),
	},
	{
		id: "pane-tab-menu",
		title: "A pane tab's menu: close, close others, move",
		render: () => (
			<div className="flex h-[340px] justify-start">
				<SurfaceMore id="pane.tab" ctx={paneCtx(true)} open align="start" />
			</div>
		),
	},
	{
		id: "pane-menu",
		title: "The pane menu: each tool that works here, by its key",
		render: () => (
			<div className="flex h-[340px] justify-start">
				<PaneMenu
					tools={PANE_TOOLS}
					open
					trigger={
						<button type="button" aria-label="Open a pane">
							Panes
						</button>
					}
				/>
			</div>
		),
	},
	{
		id: "pane-new-tab",
		title: "New tab: every tool with its key, Tile below, and a path to open",
		render: () => (
			<div className="flex h-[300px] w-full max-w-[420px] flex-col">
				<NewTabPage
					tools={PANE_TOOLS}
					onOpen={noopFile}
					onTile={noopFile}
					onOpenPath={noopFile}
				/>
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
		title: "Details: started by, then sub-agents and started threads",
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
		id: "details-failed",
		title: "Details: the context, threads and steps reads failed",
		render: () => (
			<div className={box}>
				<Problem text="Details didn't load" onRetry={() => undefined} />
				<Problem text="Threads didn't load" onRetry={() => undefined} />
				<Problem text="Steps didn't load" onRetry={() => undefined} />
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
		id: "session-usage",
		title: "Session: usage, context tone, cost and the session row",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				{USAGES.map((u) => (
					<div key={u.caption} className={box}>
						<p className="px-2 text-meta text-text-3">{u.caption}</p>
						<SessionSection context={u.context} />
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
	{
		id: "machine",
		title: "Session: on the host, then from another machine",
		render: () => (
			<div className="grid gap-4 md:grid-cols-2">
				<div className={box}>
					<SessionSection
						context={base}
						session={{
							lastActivityAt: "2026-11-05T11:58:00Z",
							cache: "warm",
							compaction: "none",
						}}
					/>
				</div>
				<div className={box}>
					<SessionSection
						context={{
							...base,
							machine: { ...base.machine, isHost: false },
						}}
						session={{
							lastActivityAt: "2026-11-05T09:00:00Z",
							cache: "unknown",
							compaction: "none",
							limit: {
								since: "2026-11-05T11:00:00Z",
								resetsAt: "2026-11-05T15:45:00Z",
								autoResume: true,
								attempts: 0,
							},
						}}
					/>
				</div>
			</div>
		),
	},
	...panelStates,
	// The browser pane keeps its states in its own file (#1061).
	...browserGallery,
];
