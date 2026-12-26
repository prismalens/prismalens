// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	NO_CHECKS,
	type ProjectScript,
	type PullRequest,
	type SubagentSummary,
	type ThreadContext,
	type ThreadCron,
	type ThreadLinks,
} from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import type { CaseOf } from "@/components/kit/actions";
import { DetailsDock } from "@/components/kit/DetailsDock";
import {
	DetailsBox,
	type DetailsBoxProps,
} from "@/components/thread/box/DetailsBox";
import { DetailsButton } from "@/components/thread/box/DetailsButton";
import { threadDetails } from "@/components/thread/box/details.surface";
import { SubagentsTabList } from "@/components/thread/panel/SubagentsTabList";
import { useDetailsCard } from "@/components/thread/panel/use-details-card";
import { orpc } from "@/lib/api/orpc-client";
import { saveErrors } from "@/lib/save-errors";
import { createTerminalStore, scriptKey } from "@/lib/terminal/store";
import { partStates } from "@/registry/parts";
import type { GallerySection } from "./gallery";

const noop = () => undefined;
/** Far enough ahead that a reset or a next run never passes. */
const LATER = "2099-11-09T09:00:00Z";
const HOUR = "2026-11-05T11:";

const pr = (n: number, p: Partial<PullRequest> = {}): PullRequest => ({
	id: `box-pr-${n}`,
	url: `https://example.com/acme/orders/pull/${n}`,
	host: "github",
	repo: "acme/orders",
	number: n,
	title: "Fix the slow orders query",
	state: "open",
	review: "none",
	checks: NO_CHECKS,
	conflicts: false,
	tone: "open",
	source: "agent",
	fetchedAt: "2026-11-05T12:00:00Z",
	...p,
});
const FAILING = pr(412, {
	tone: "failing",
	headRef: "fix/orders-index",
	checks: { state: "failing", total: 9, failed: 2, pending: 0 },
	checkRuns: [
		{ name: "unit tests", state: "failing", appName: "CI" },
		{ name: "build", state: "passing", appName: "CI" },
	],
});

const agent = (
	n: number,
	title: string,
	state: SubagentSummary["state"],
): SubagentSummary => ({
	sessionId: `box-s${n}`,
	parentSessionId: null,
	title,
	state,
	startedAt: `${HOUR}0${n}:00Z`,
	endedAt: state === "running" ? null : `${HOUR}1${n}:10Z`,
});
const SUBAGENTS = [
	agent(1, "Read the pool settings", "failed"),
	agent(2, "Scan the slow log", "completed"),
	agent(3, "Compare the last two releases of the orders service", "running"),
	agent(4, "Try the index on a copy", "cancelled"),
];
const links = (p: Partial<ThreadLinks> = {}): ThreadLinks => ({
	startedBy: null,
	started: [],
	subagents: [],
	allowance: null,
	chainId: "box",
	limits: {
		agentsStartThreads: "ask",
		perStarter: 4,
		total: 10,
		turnsPerDay: 200,
		pairPerDay: 20,
	},
	...p,
});

type Repo = NonNullable<ThreadContext["workspace"]>["repos"][number];
const repo = (p: Partial<Repo> = {}): Repo => ({
	name: "repo",
	branch: "fix/orders-index",
	head: "9f3c2ab1",
	tip: "9f3c2ab1",
	additions: 49,
	deletions: 4,
	ahead: 2,
	behind: 1,
	dirty: true,
	gitHost: "github",
	gitRepo: "acme/orders",
	...p,
});

const base = {
	kind: "project" as const,
	title: "Fix the slow orders query",
	project: { id: "p1", name: "acme/orders" },
	scripts: [],
	machine: {
		hostName: "build-box",
		os: "linux" as const,
		isHost: true,
		isOwner: true,
	},
	agent: { harness: "claude-code", model: null, effort: null },
	lineage: [],
	plan: null,
	pullRequests: [],
};
const inRepo = (
	repos: Repo[],
	p: Partial<ThreadContext> = {},
): Omit<ThreadContext, "threadId"> =>
	({
		...base,
		workspace: {
			layout: repos.length > 1 ? "multi" : "single",
			cwd: "/work/pl-412/repo",
			kept: [],
			repos,
			suggestedBranch: "prismalens/acme-orders-1f2e",
		},
		...p,
	}) as Omit<ThreadContext, "threadId">;

const usage = {
	context: { used: 48_000, size: 200_000, at: `${HOUR}58:00Z` },
	turns: 14,
	tokens: {
		input: 412_000,
		output: 38_500,
		cacheRead: 1_900_000,
		cacheWrite: 96_000,
		total: 2_446_500,
	},
	costs: [{ amount: 3.42, currency: "USD" }],
	unpricedTurns: 0,
};

interface BoxState {
	id: string;
	title: string;
	context?: Omit<ThreadContext, "threadId">;
	links?: ThreadLinks;
	cron?: ThreadCron;
	/** The pull requests whose checks and reviews wake the thread. */
	watched?: string[];
	project?: DetailsBoxProps["project"];
	/** What the box is told directly rather than through a read. */
	props?: Partial<DetailsBoxProps>;
	failed?: boolean;
	running?: boolean;
	/** The first turn ran in front of the reader and ended. */
	ended?: boolean;
	/** The scripts that run, by id. */
	scriptsRunning?: string[];
	/** This device opens no terminal. */
	noTerminal?: boolean;
}

/** The project every case is in unless it says otherwise. */
const PROJECT = { id: "p1", name: "acme/orders" };

const JOB: ThreadCron["jobs"][number] = {
	id: "box-job",
	name: "Watch the error rate",
	schedule: "*/30 * * * *",
	prompt: "Read the error rate and say what changed",
	recurring: true,
	next: LATER,
	createdBy: "agent",
	skipIfBusy: false,
	paused: null,
	expires: null,
	pending: false,
	lastFiredAt: null,
	skipped: 0,
	createdAt: `${HOUR}00:00Z`,
};

const CLEAN = {
	dirty: false,
	additions: 0,
	deletions: 0,
	ahead: 0,
	behind: 0,
} as const;
const reading = (used: number) => ({
	...usage,
	context: { used, size: 200_000, at: `${HOUR}58:00Z` },
});
const SCRIPTS = [
	{ id: "dev", runner: "custom", name: "Dev server", command: "pnpm dev" },
	{ id: "test", runner: "custom", name: "Tests", command: "pnpm test" },
] satisfies ProjectScript[];
/** One repository for each pull request, so each state stands on a line of its own. */
const eachPull = (prs: [name: string, pr: PullRequest][]) =>
	inRepo(
		prs.map(([name], i) =>
			repo({
				name,
				branch: `fix/orders-${name}`,
				gitRepo: `acme/${name}`,
				additions: i ? 12 * i : 0,
			}),
		),
		{ usage, pullRequests: prs.map(([, p]) => p) },
	);
const inName = (n: number, name: string, p: Partial<PullRequest>) =>
	[name, pr(n, { repo: `acme/${name}`, ...p })] as [string, PullRequest];

/** Every case `details.surface.ts` names for a state of a part; one missing is a type error. */
const CASES = {
	"details-full": {
		id: "details-full",
		title: "A failing check, sub-agents, a timer",
		context: inRepo([repo()], {
			usage,
			pullRequests: [pr(398, { tone: "merged", state: "merged" }), FAILING],
			ownPrIds: [FAILING.id],
		}),
		links: links({ subagents: SUBAGENTS }),
		cron: { jobs: [JOB] },
	},
	"details-none": {
		id: "details-none",
		title: "A new chat with no project",
		project: null,
		context: {
			...base,
			kind: "none",
			helperPlace: null,
			workspace: null,
		} as Omit<ThreadContext, "threadId">,
	},
	"details-own-folder": {
		id: "details-own-folder",
		title: "In the person's own folder",
		context: inRepo([repo()], {
			usage,
			workspace: {
				layout: "in_place",
				cwd: "/home/ada/code/orders",
				kept: [],
				repos: [repo()],
			},
		} as Partial<ThreadContext>),
	},
	"details-clean": {
		id: "details-clean",
		title: "Nothing changed, no pull request",
		context: inRepo([repo(CLEAN)], { usage }),
	},
	"details-unread": {
		id: "details-unread",
		title: "Changes that could not be read",
		context: inRepo([repo({ additions: null, deletions: null })], { usage }),
	},
	"details-gone": {
		id: "details-gone",
		title: "Its folder was removed: nothing offers to act in it",
		context: inRepo([
			repo({ missing: true, additions: null, deletions: null, dirty: false }),
		]),
	},
	"details-detached": {
		id: "details-detached",
		title: "On no branch",
		context: inRepo([
			repo({ branch: null, detached: true, from: "main", pushable: true }),
		]),
	},
	"details-away": {
		id: "details-away",
		title: "On another computer: no Git step, no opener",
		context: {
			...inRepo([repo()]),
			machine: { ...base.machine, isHost: false, isOwner: false },
		} as Omit<ThreadContext, "threadId">,
	},
	"details-running": {
		id: "details-running",
		title: "While the agent works, Git steps wait in the menu, which says why",
		context: inRepo([repo()], { usage }),
		running: true,
	},
	"details-step-commit": {
		id: "details-step-commit",
		title: "Changes to commit",
		context: inRepo([repo({ ahead: 0, behind: 0 })]),
	},
	"details-pulls": {
		id: "details-pulls",
		title: "Several repositories, each with an open pull request",
		watched: ["box-pr-14", "box-pr-15"],
		context: eachPull([
			inName(11, "orders", { tone: "open" }),
			inName(12, "storefront", {
				tone: "open",
				checks: { state: "pending", total: 9, failed: 0, pending: 4 },
			}),
			inName(13, "payments", { tone: "ready" }),
			inName(14, "mailer", {
				tone: "failing",
				checks: { state: "failing", total: 9, failed: 2, pending: 0 },
			}),
			inName(15, "warehouse", { tone: "attention", conflicts: true }),
		]),
	},
	"details-pulls-ended": {
		id: "details-pulls-ended",
		title: "A draft, and pull requests that ended or could not be read",
		context: eachPull([
			inName(21, "orders", { tone: "draft", state: "draft" }),
			inName(22, "storefront", { tone: "merged", state: "merged" }),
			inName(23, "payments", { tone: "closed", state: "closed" }),
			inName(24, "mailer", { tone: "unknown" }),
		]),
	},
	"details-first": {
		id: "details-first",
		title: "The first message: the context's first number is on its way",
		context: inRepo([repo(CLEAN)]),
		running: true,
	},
	"details-making": {
		id: "details-making",
		title: "The first message: the worktree is still being made",
		context: { ...inRepo([]), workspace: null },
		running: true,
	},
	"details-unreported": {
		id: "details-unreported",
		title: "The first message ended and the agent never said how full it is",
		context: inRepo([repo(CLEAN)]),
		ended: true,
	},
	"details-near": {
		id: "details-near",
		title: "Near where the agent compacts by itself",
		context: inRepo([repo(CLEAN)], { usage: reading(150_000) }),
	},
	"details-hot": {
		id: "details-hot",
		title: "The context is full",
		context: inRepo([repo(CLEAN)], { usage: reading(191_000) }),
	},
	"details-paused": {
		id: "details-paused",
		title: "A timer the person paused",
		context: inRepo([repo(CLEAN)], { usage }),
		cron: { jobs: [{ ...JOB, paused: "paused", next: null }] },
	},
	"details-scripts": {
		id: "details-scripts",
		title: "The project's scripts, one of them running",
		context: inRepo([repo(CLEAN)], { usage, scripts: SCRIPTS }),
		scriptsRunning: ["dev"],
	},
	"details-scripts-read": {
		id: "details-scripts-read",
		title: "Scripts on a device that opens no terminal",
		context: {
			...inRepo([repo(CLEAN)], { scripts: SCRIPTS }),
			machine: { ...base.machine, isHost: false, isOwner: false },
		} as Omit<ThreadContext, "threadId">,
		noTerminal: true,
	},
	"details-loading": {
		id: "details-loading",
		title: "Loading: the project's name, and no more than it can keep",
	},
	"details-failed": {
		id: "details-failed",
		title: "Its read failed",
		failed: true,
	},
} satisfies Record<CaseOf<typeof threadDetails>, BoxState>;
const FULL: BoxState = CASES["details-full"];

/** The cases in the order the parts name them, each once. */
export const boxCases: BoxState[] = [
	...new Set(partStates(threadDetails).map(([, , id]) => id)),
].map((id) => CASES[id as keyof typeof CASES]);

/** What the widths and counts can do to the rows; no state of its own. */
const LONG: BoxState[] = [
	{
		id: "details-long-before",
		title: "Long names before anything changed: cut where they stay cut",
		project: {
			id: "p1",
			name: "acme-international/orders-and-fulfilment-service-platform",
		},
		context: inRepo(
			[
				repo({
					...CLEAN,
					branch: "feat/checkout-retries-with-exponential-backoff-and-jitter",
				}),
			],
			{ usage },
		),
	},
	{
		id: "details-long",
		title: "Long names cut, their hints whole",
		project: {
			id: "p1",
			name: "acme-international/orders-and-fulfilment-service-platform",
		},
		context: inRepo(
			[
				repo({
					branch: "feat/checkout-retries-with-exponential-backoff-and-jitter",
					additions: 12_408,
					deletions: 9_311,
				}),
			],
			{ usage, pullRequests: [FAILING] },
		),
		links: links({
			subagents: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
				agent(
					n,
					`Compare release ${n} of the orders service with the one before it`,
					n === 9 ? "failed" : "running",
				),
			),
		}),
	},
];

/** The Git step each state of a worktree brings up. */
const STEPS: BoxState[] = [
	{
		id: "details-step-push",
		title: "Push",
		context: inRepo([repo({ dirty: false, additions: 0, deletions: 0 })]),
	},
	{
		id: "details-step-publish",
		title: "Publish",
		context: inRepo([
			repo({
				dirty: false,
				additions: 0,
				deletions: 0,
				ahead: null,
				behind: null,
				gitHost: null,
			}),
		]),
	},
	{
		id: "details-step-pr",
		title: "Create PR",
		context: inRepo([
			repo({ dirty: false, additions: 0, deletions: 0, ahead: 0, behind: 0 }),
		]),
	},
	{
		id: "details-step-draft",
		title: "Mark ready",
		context: inRepo(
			[repo({ dirty: false, additions: 0, deletions: 0, ahead: 0, behind: 0 })],
			{
				pullRequests: [
					pr(412, {
						tone: "draft",
						state: "draft",
						headRef: "fix/orders-index",
					}),
				],
			},
		),
	},
	{
		id: "details-step-repos",
		title: "Several repositories",
		context: inRepo([
			repo({ name: "api" }),
			repo({ name: "web", branch: "fix/orders-list" }),
		]),
	},
];

const WATCH = {
	state: "watching",
	reason: null,
	since: `${HOUR}00:00Z`,
	until: null,
} as PullRequest["watch"];

/** The box on fixtures: every read it makes is answered from a cache no server fills. */
export function BoxStage({
	state,
	button = false,
}: {
	state: BoxState;
	/** Behind its header button, as where it has no room beside the conversation. */
	button?: boolean;
}) {
	const threadId = `box-${state.id}`;
	const [client] = useState(() => {
		const q = new QueryClient({
			mutationCache: saveErrors(),
			defaultOptions: {
				queries: {
					staleTime: Number.POSITIVE_INFINITY,
					refetchOnMount: false,
					refetchOnWindowFocus: false,
					refetchOnReconnect: false,
				},
			},
		});
		q.setQueryData(
			orpc.threadTree.links.queryKey({ input: { id: threadId } }),
			state.links ?? links(),
		);
		q.setQueryData(
			orpc.threads.cron.queryKey({ input: { id: threadId } }),
			state.cron ?? { jobs: [] },
		);
		q.setQueryData(orpc.settings.editors.list.queryKey({ input: {} }), {
			editors: [{ id: "vscode", label: "VS Code", command: "code" }],
		});
		q.setQueryData(orpc.settings.threadContext.get.queryKey({ input: {} }), {
			prStatus: true,
			editor: "vscode",
		} as never);
		q.setQueryData(orpc.sources.hostImages.queryKey({ input: {} }), {
			enabled: true,
		} as never);
		return q;
	});
	return (
		<QueryClientProvider client={client}>
			<Box threadId={threadId} state={state} button={button} />
		</QueryClientProvider>
	);
}

function Box({
	threadId,
	state,
	button,
}: {
	threadId: string;
	state: BoxState;
	button: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [live, setLive] = useState(!!(state.running || state.ended));
	useEffect(() => {
		if (state.ended) setLive(false);
	}, [state.ended]);
	const [terminal] = useState(() => {
		const store = createTerminalStore();
		for (const id of state.scriptsRunning ?? [])
			store.runScript(scriptKey(threadId, { id, name: id }), id, "pnpm dev");
		return store;
	});
	const context = state.context
		? ({ ...state.context, threadId } as ThreadContext)
		: undefined;
	const card = useDetailsCard({
		threadId,
		running: !!state.running,
		context,
		workspace: null,
		pulls: context && {
			pullRequests: context.pullRequests.map((p) => ({
				...p,
				watch: state.watched?.includes(p.id) ? WATCH : null,
			})),
			statusEnabled: true,
		},
		terminal: true,
		openPr: noop,
		openTerminal: noop,
	});
	const props: DetailsBoxProps = {
		threadId,
		live,
		context,
		project: state.project === undefined ? PROJECT : state.project,
		autoAt: 83,
		failed: !!state.failed,
		onRetry: noop,
		card,
		agent: context && state.project !== null ? context.agent.harness : null,
		usage: undefined,
		first: live && !context?.usage,
		terminal: state.noTerminal ? null : terminal,
		onOpenDiff: noop,
		onOpenPr: noop,
		onOpenSubagent: noop,
		onOpenSubagents: noop,
		...state.props,
	};
	return button ? (
		<DetailsButton box={props} phone={false} open={open} onOpenChange={setOpen}>
			<DetailsBox {...props} />
		</DetailsButton>
	) : (
		<DetailsBox {...props} className="outlined rounded-dialog" />
	);
}

function Stage({
	id,
	caption,
	className = "w-(--box-w) max-w-full",
	children,
}: {
	id: string;
	caption: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-2" data-kit-state={id}>
			<span className="text-meta text-text-3">{caption}</span>
			<div className={className}>{children}</div>
		</div>
	);
}

const grid = (states: BoxState[]) => (
	<div className="flex flex-wrap items-start gap-6">
		{states.map((s) => (
			<Stage key={s.id} id={s.id} caption={s.title}>
				<BoxStage state={s} />
			</Stage>
		))}
	</div>
);

export const boxGallery: GallerySection[] = [
	{
		id: "kit-details",
		title: "Details box: its states",
		render: () => grid([...boxCases, ...LONG]),
	},
	{
		id: "details-steps",
		title: "Details box: the Git step it offers",
		render: () => grid(STEPS),
	},
	{
		id: "details-dock",
		title: "Details box: beside the conversation, then behind its button",
		render: () => (
			<div className="flex flex-col gap-6">
				<Stage
					id="details-docked"
					caption="Docked beside a 900 px area"
					className="h-[480px] w-[900px] max-w-full overflow-hidden rounded-pool bg-canvas"
				>
					<DetailsDock docked card={<BoxStage state={FULL} />}>
						<div className="flex flex-col gap-3 px-2 pt-2 text-body text-text-1">
							<p>The orders list query lost its index in the last migration.</p>
							<p className="text-text-2">
								I restored it and opened #412; unit tests fail on one assertion.
							</p>
						</div>
					</DetailsDock>
				</Stage>
				<Stage
					id="details-narrow"
					caption="No room beside the conversation: a button, marked when a row inside fails"
					className="flex h-9 w-9 items-center"
				>
					<BoxStage state={FULL} button />
				</Stage>
			</div>
		),
	},
	{
		id: "details-subagents",
		title: "The Sub-agents tab's list",
		render: () => (
			<Stage
				id="details-subagent-list"
				caption="Failed first, then running, finished folded"
			>
				<SubagentsTabList
					subagents={SUBAGENTS}
					harness="claude-code"
					onOpenSubagent={noop}
				/>
			</Stage>
		),
	},
];
