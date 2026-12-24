// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	NO_CHECKS,
	type PullRequest,
	type RunningCommand,
	type SubagentSummary,
	type ThreadContext,
	type ThreadCron,
	type ThreadLinks,
	type UsageLimits,
} from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { DetailsDock } from "@/components/kit/DetailsDock";
import {
	DetailsBox,
	type DetailsBoxProps,
} from "@/components/thread/box/DetailsBox";
import { DetailsButton } from "@/components/thread/box/DetailsButton";
import { DetailsStarted } from "@/components/thread/panel/DetailsStarted";
import { useDetailsCard } from "@/components/thread/panel/use-details-card";
import { orpc } from "@/lib/api/orpc-client";
import { saveErrors } from "@/lib/save-errors";
import type { GallerySection } from "./gallery";
import { fixtureId } from "./gallery";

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
];
const STARTED = (
	[
		["Check the orders index", "failed", "codex", 0],
		["Bisect the deploy", "running", "claude-code", 2],
		["Read the pool settings", "queued", "claude-code", 0],
		["Read the migration", "answered", "opencode", 0],
	] as const
).map(([title, state, harness, unread], i) => ({
	id: `c${i + 1}`,
	title,
	link: `/threads/c${i + 1}`,
	state,
	harness,
	unread,
}));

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

const limits = (session: number, weekly: number): UsageLimits => ({
	agents: [
		{
			agent: "claude-code",
			windows: [
				{
					window: "session",
					type: "five_hour",
					usedPercent: session,
					resetsAt: LATER,
					status: "allowed",
					at: "2026-11-05T11:58:00Z",
				},
				{
					window: "weekly",
					type: "seven_day",
					usedPercent: weekly,
					resetsAt: LATER,
					status: "allowed",
					at: "2026-11-05T11:58:00Z",
				},
			],
		},
	],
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
	limits?: UsageLimits;
	cron?: ThreadCron;
	commands?: RunningCommand[];
	failed?: boolean;
	running?: boolean;
}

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

const FULL: BoxState = {
	id: "details-full",
	title: "Full: a failing check, sub-agents, a timer",
	context: inRepo([repo()], {
		usage,
		pullRequests: [FAILING, pr(398, { tone: "merged", state: "merged" })],
		ownPrIds: [FAILING.id],
	}),
	links: links({ subagents: SUBAGENTS, started: STARTED }),
	limits: limits(62, 31),
	cron: { jobs: [JOB] },
	commands: [
		{
			id: "c1",
			command: "pnpm --filter checkout test --watch --reporter=dot",
			reason: "Keep the checkout suite running while the fix lands",
			startedAt: `${HOUR}20:00Z`,
		},
	],
};
const QUIET: BoxState = {
	id: "details-quiet",
	title: "A new chat: every row in its place, dim",
	context: {
		...base,
		kind: "none",
		helperPlace: null,
		workspace: null,
	} as Omit<ThreadContext, "threadId">,
};

const STATES: BoxState[] = [
	FULL,
	QUIET,
	{
		id: "details-hot",
		title: "Every reading near or past its limit",
		context: inRepo([repo({ dirty: false, additions: 0, deletions: 0 })], {
			usage: {
				...usage,
				context: { used: 191_000, size: 200_000, at: `${HOUR}58:00Z` },
				costs: [
					{ amount: 128.4, currency: "USD" },
					{ amount: 11.05, currency: "EUR" },
				],
				unpricedTurns: 3,
			},
		}),
		limits: limits(100, 93),
	},
	{
		id: "details-long",
		title: "Long names cut, their hints whole",
		context: inRepo(
			[
				repo({
					branch: "feat/checkout-retries-with-exponential-backoff-and-jitter",
					additions: 12_408,
					deletions: 9_311,
					ahead: 128,
					behind: 64,
				}),
			],
			{
				project: {
					id: "p1",
					name: "acme-international/orders-and-fulfilment-service",
				},
				usage,
			} as Partial<ThreadContext>,
		),
		links: links({ subagents: SUBAGENTS }),
		limits: limits(12, 31),
	},
	{
		id: "details-gone",
		title: "Its folder was removed: nothing offers to act in it",
		context: inRepo([
			repo({ missing: true, additions: null, deletions: null, dirty: false }),
		]),
	},
	{
		id: "details-detached",
		title: "A run copy on no branch",
		context: inRepo([
			repo({ branch: null, detached: true, from: "main", pushable: true }),
		]),
	},
	{
		id: "details-away",
		title: "Read on another device: no Git step, no opener",
		context: {
			...inRepo([repo()]),
			machine: { ...base.machine, isHost: false, isOwner: false },
		} as Omit<ThreadContext, "threadId">,
	},
	{
		id: "details-running",
		title: "While the agent works, Git steps wait and say why",
		context: inRepo([repo({ dirty: false, additions: 0, deletions: 0 })]),
		running: true,
	},
	{ id: "details-loading", title: "Loading: each row's place held" },
	{ id: "details-failed", title: "Its read failed", failed: true },
];

/** The Git step each state of a worktree brings up. */
const STEPS: BoxState[] = [
	{
		id: "details-step-commit",
		title: "Commit",
		context: inRepo([repo({ ahead: 0, behind: 0 })]),
	},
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

/** The box on fixtures: every read it makes is answered from a cache no server fills. */
function BoxStage({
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
			orpc.usage.limits.queryKey({ input: {} }),
			state.limits ?? { agents: [] },
		);
		q.setQueryData(
			orpc.threads.cron.queryKey({ input: { id: threadId } }),
			state.cron ?? { jobs: [] },
		);
		q.setQueryData(
			orpc.threads.commands.queryKey({ input: { id: threadId } }),
			{ commands: state.commands ?? [] },
		);
		q.setQueryData(orpc.settings.editors.list.queryKey({ input: {} }), {
			editors: [{ id: "vscode", label: "VS Code", command: "code" }],
		});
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
	const context = state.context
		? ({ ...state.context, threadId } as ThreadContext)
		: undefined;
	const card = useDetailsCard({
		threadId,
		running: !!state.running,
		context,
		workspace: null,
		pulls: context && {
			pullRequests: context.pullRequests,
			statusEnabled: true,
		},
		terminal: true,
		openPr: noop,
		openTerminal: noop,
	});
	const props: DetailsBoxProps = {
		threadId,
		live: false,
		context,
		failed: !!state.failed,
		onRetry: noop,
		card,
		agent: context ? context.agent.harness : null,
		harness: undefined,
		usage: undefined,
		meter: false,
		access: null,
		onOpenDiff: noop,
		onOpenPr: noop,
		onOpenSubagent: noop,
		onOpenSubagents: noop,
	};
	return button ? (
		<DetailsButton box={props} phone={false} open={open} onOpenChange={setOpen}>
			<DetailsBox {...props} />
		</DetailsButton>
	) : (
		<DetailsBox {...props} className="rounded-pool bg-surface-1" />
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
		render: () => grid(STATES),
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
		id: "details-threads",
		title: "Threads and sub-agents started",
		render: () => (
			<Stage
				id="details-started"
				caption="Failed first, then running, finished folded"
			>
				<DetailsStarted
					started={STARTED.map((s) => ({ ...s, id: fixtureId(s.id) }))}
					subagents={SUBAGENTS}
					harness="claude-code"
					onOpenSubagent={noop}
				/>
			</Stage>
		),
	},
];
