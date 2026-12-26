// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HarnessStatus,
	ThreadRoots,
	ThreadSession,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { PanelBottom, PanelRight } from "lucide-react";
import type { ReactNode } from "react";
import { InboundRowView } from "@/components/investigation/transcript/InboundRow";
import { ListGrid } from "@/components/kit/ListCard";
import { Mark } from "@/components/kit/Mark";
import { MARKS, type MarkId } from "@/components/kit/marks";
import { keyText } from "@/components/kit/menu-entries";
import { Picker } from "@/components/kit/Picker";
import { NotFound } from "@/components/shared/State";
import { FaultNotice } from "@/components/shell/Fault";
import { faultPlaces } from "@/components/shell/fault-places";
import { HeaderToggle } from "@/components/thread/HeaderToggle";
import { ParentLinkView } from "@/components/thread/ParentLink";
import { SettledLine } from "@/components/thread/SettledLine";
import { LimitDock } from "@/components/thread/session/LimitDock";
import {
	ConnectionDock,
	DiskDock,
	FailedDock,
	failedCause,
	GoneDock,
	InterruptedDock,
	PausedJobsDock,
	RepoFailedDock,
	ScheduledFailedDock,
} from "@/components/thread/session/StopDocks";
import { Button } from "@/components/ui/button";
import { ChunkUnavailable } from "@/lib/chunk-load";
import type { InboundRow } from "@/lib/inbound-rows";
import { RETRY_WORDS } from "@/lib/retry-words";
import { bindingOf } from "@/lib/shortcuts";
import { fixtureId, type GallerySection } from "./gallery";

const LEVEL_LIFTED =
	'OpenCode: your own OpenCode settings let tools run without asking ("*" in /home/dev/.config/opencode/opencode.json), so Ask always can\'t hold. Change that rule, or run this thread at Full access.';

const noop = () => undefined;

const goneRepo = {
	name: "api",
	path: "~/.prismalens/worktrees/3f2a/api",
	from: "branch" as const,
	branch: "prismalens/3f2a",
	head: "1a2b3c4d5e6f",
};
const goneDocks: [string, Pick<ThreadRoots, "gone" | "unreachable">][] = [
	["Its worktree was deleted", { gone: [goneRepo], unreachable: [] }],
	[
		"Deleted, with no branch or commit found",
		{
			gone: [{ ...goneRepo, from: "start", branch: null }],
			unreachable: [],
		},
	],
	[
		"Several deleted, one without its later commits",
		{
			gone: [
				goneRepo,
				{ ...goneRepo, name: "web" },
				{ ...goneRepo, name: "lib", from: "start", branch: null },
			],
			unreachable: [],
		},
	],
	[
		"Its worktree is on a drive that does not answer",
		{ gone: [], unreachable: ["D:/worktrees/3f2a/api"] },
	],
];
const NOW = Date.parse("2026-11-05T12:00:00Z");
const ago = (m: number) => new Date(NOW - m * 60_000).toISOString();

function Stage({
	id,
	caption,
	children,
}: {
	id: string;
	caption: string;
	children: ReactNode;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-2" data-kit-state={id}>
			<span className="text-meta text-text-3">{caption}</span>
			<div>{children}</div>
		</div>
	);
}

/** Each state a mark from `marks.ts` can take, with its word. */
function MarkRow({ id }: { id: MarkId }) {
	const tones = Object.keys(MARKS[id].tones);
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-text-2">
			<span className="w-20 text-text-3">{MARKS[id].label}</span>
			{tones.map((state) => (
				<span key={state} className="inline-flex items-center gap-1.5">
					<Mark id={id} state={state} word={state} />
					{state}
				</span>
			))}
		</div>
	);
}

type Stop = NonNullable<ThreadSession["limit"]>;

const STOP_NOW = Date.parse("2026-11-12T15:15:00Z");
const at = (min: number) => new Date(STOP_NOW + min * 60_000).toISOString();
const clock = (iso: string) => iso.slice(11, 16);
const switchChoices = {
	models: [
		{ id: "sonnet", label: "Sonnet 5.5" },
		{ id: "haiku", label: "Haiku 5.5" },
	],
	agents: [{ id: "codex", label: "Codex" }],
};

const base: Stop = {
	since: at(-5),
	autoResume: true,
	attempts: 1,
	agent: "Claude Code",
};

/** Each provider stop's dock (#1101 categories 17 and 23), one per mode and state. */
const STOPS: {
	name: string;
	limit: Stop;
	draft?: string;
	account?: { url: string; label: string };
}[] = [
	{
		name: "Usage limit, resumes at the reset, a queued message",
		limit: {
			...base,
			mode: "usage_limit",
			window: "session",
			resetsAt: at(30),
			nextAttemptAt: at(32),
			message: "Then check the cache hit rate.",
		},
	},
	{
		name: "Usage limit, reset unknown, try 2 of 7",
		limit: {
			...base,
			mode: "usage_limit",
			resetsAt: null,
			nextAttemptAt: at(30),
			maxAttempts: 6,
		},
		draft: "Also look at the slow query log.",
	},
	{
		name: "Rate limited, try 2 of 5",
		limit: {
			...base,
			mode: "rate_limited",
			resetsAt: null,
			nextAttemptAt: at(2),
			attempts: 2,
			maxAttempts: 5,
		},
	},
	{
		name: "Provider busy, try 3 of 5",
		limit: {
			...base,
			mode: "overloaded",
			resetsAt: null,
			nextAttemptAt: at(1),
			attempts: 3,
			maxAttempts: 5,
		},
	},
	{
		name: "Provider busy, five tries spent",
		limit: {
			...base,
			mode: "overloaded",
			resetsAt: null,
			attempts: 6,
			maxAttempts: 5,
			gaveUp: true,
		},
	},
	{
		name: "Blocked: out of credit",
		limit: { ...base, mode: "out_of_credit", resetsAt: null },
		account: {
			url: "https://platform.claude.com/settings/billing",
			label: "Open Anthropic billing",
		},
	},
	{
		name: "Blocked: API key rejected",
		limit: { ...base, mode: "key_rejected", resetsAt: null },
	},
	{
		name: "Blocked: spend cap",
		limit: { ...base, mode: "spend_cap", resetsAt: null },
		account: {
			url: "https://platform.claude.com/settings/limits",
			label: "Open Anthropic limits",
		},
	},
];

const LIMIT_FAILURE = { mode: "usage_limit", window: "session" } as const;
const inbound = (
	n: number,
	state: InboundRow["state"],
	text: string,
	extra: Partial<InboundRow> = {},
): InboundRow => ({
	messageId: `m${n}`,
	source: "child",
	state,
	arrivedAt: new Date(STOP_NOW - (5 - n) * 60_000).toISOString(),
	from: { name: `Check ${n}`, link: "#" },
	text,
	line: "Waiting: OpenCode reached its session limit",
	retries: [],
	...extra,
});
/** Three child reports under a usage limit: the reason is the stop line's, said once (sheet §10). */
const LIMIT_INBOUND: InboundRow[] = [
	inbound(
		1,
		"waiting",
		"[FROM checkout-tests #1] result: **2 tests** flake in `C:\\Users\\me\\ws\\worktrees\\pl-1\\test\\cart.spec.ts`",
		{ failure: LIMIT_FAILURE },
	),
	inbound(2, "waiting", "/threads/0b1 ## Done\n- no flake in payments", {
		failure: LIMIT_FAILURE,
	}),
	inbound(3, "delivered", "All three checks pass after the retry.", {
		line: "Delivered",
	}),
	inbound(4, "failed", "Report the flaky tests", {
		line: "Not delivered: the thread has ended",
	}),
];

/** An installed Claude Code whose last check failed on the ACP protocol: the adapter-refusal dock and Settings' agent. */
export const GALLERY_HARNESS: HarnessStatus = {
	id: "claude-code",
	label: "Claude Code",
	binary: "claude",
	installed: true,
	runnable: true,
	tested: { version: "0.8.0", date: "2026-11-01", companion: "4.0.0" },
	install: "",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "claude /login",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "claude",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: { source: "harness", asOf: "", entries: [] },
	checked: {
		at: "2026-11-12T15:00:00.000Z",
		outcome: "failed-to-start",
		detail: "failed to start: Unsupported ACP protocol version 2; expected 1",
		version: "0.9.1",
		companionVersion: "4.5.6",
		servedModel: null,
		effort: null,
		modes: null,
		efforts: null,
		images: false,
		sandbox: null,
	},
};

/** Stops not in the list above: auto-resume off and on, sign-in, an adapter's refusal, a schedule, the disk. */
const MORE_STOPS: { id: string; title: string; dock: ReactNode }[] = [
	{
		id: "stop-limit-resume-off",
		title: "Usage limit, auto-resume off: Resume at reset",
		dock: (
			<LimitDock
				limit={{
					...base,
					autoResume: false,
					mode: "usage_limit",
					window: "session",
					resetsAt: at(135),
				}}
				now={STOP_NOW}
				clock={clock}
				onDontResume={noop}
				onSendAtReset={noop}
				onResumeAtReset={noop}
				onRemoveQueued={noop}
				onSend={noop}
				onRetryNow={noop}
				onUpdateKey={noop}
			/>
		),
	},
	{
		id: "stop-limit-resume-on",
		title: "Usage limit, auto-resume on, nothing queued: Cancel auto-resume",
		dock: (
			<LimitDock
				limit={{
					...base,
					mode: "usage_limit",
					window: "weekly",
					resetsAt: at(135),
					nextAttemptAt: at(137),
				}}
				now={STOP_NOW}
				clock={clock}
				onDontResume={noop}
				onSendAtReset={noop}
				onResumeAtReset={noop}
				onRemoveQueued={noop}
				onSend={noop}
				onRetryNow={noop}
				onUpdateKey={noop}
			/>
		),
	},
	{
		id: "stop-failed-sign-in",
		title: "Failed turn: the agent is signed out, Sign in then Retry",
		dock: (
			<FailedDock
				cause="Claude Code is not signed in. Run claude /login, then Retry."
				signIn={{ agent: "claude-code", command: "claude /login" }}
				onRetry={noop}
			/>
		),
	},
	{
		id: "stop-failed-unread",
		title: "Failed turn, no sign the message was read: Retry sends it again",
		dock: (
			<FailedDock
				cause="The agent stopped without an answer"
				onRetry={noop}
				retryLabel={RETRY_WORDS.unread.label()}
				retryHint={RETRY_WORDS.unread.hint(0)}
			/>
		),
	},
	{
		id: "stop-failed-adapter",
		title: "Failed turn: an adapter on PATH speaks another ACP protocol",
		dock: (
			<FailedDock
				agent={GALLERY_HARNESS}
				error="Unsupported ACP protocol version 2; expected 1"
				cause="Unsupported ACP protocol version 2; expected 1"
				runVersion="0.9.1"
				adapterPath="/usr/local/bin/claude-code-acp"
				onRetry={noop}
			/>
		),
	},
	{
		id: "stop-failed-level",
		title: "Failed turn: the person's own settings lift the permission level",
		dock: (
			<FailedDock
				error={LEVEL_LIFTED}
				cause={failedCause("OpenCode", LEVEL_LIFTED, undefined) ?? undefined}
				onRetry={noop}
			/>
		),
	},
	{
		id: "stop-scheduled-failed",
		title: "A scheduled run failed and kept no workspace: Retry runs it again",
		dock: (
			<ScheduledFailedDock
				scheduleId="s1"
				cause="checkout-api answered 502 on every health probe"
			/>
		),
	},
	{
		id: "stop-disk",
		title: "Blocked: no disk space for the worktree",
		dock: <DiskDock onFreeSpace={noop} />,
	},
];

const panelKeys = () => keyText(bindingOf("app.rightPanel")).split("+");

/** UI 3's states in the gallery (#1024, #1101). Only UI 3 edits this file. */
export const appGallery: GallerySection[] = [
	{
		id: "app-faults",
		title: "A crash, worded for where it is caught",
		render: () => (
			<Stage
				id="app-faults"
				caption="Each fault place: a sentence and its next step, the exception behind Details"
			>
				<div className="flex flex-col gap-4">
					{faultPlaces.members.map((place) => (
						<div key={place} className="rounded-surface bg-surface-1">
							<FaultNotice
								place={place}
								error={
									new TypeError(
										"Failed to construct 'Highlight': parameter 1 is not of type 'AbstractRange'.",
									)
								}
								onRetry={noop}
								onHome={noop}
							/>
						</div>
					))}
					{/* A route's chunk that could not load across a restart: page-sized, in its place. */}
					<div className="rounded-surface bg-surface-1">
						<FaultNotice
							place="thread"
							error={
								new ChunkUnavailable(
									"PrismaLens could not be reached to load this part of the page.",
								)
							}
							onRetry={noop}
							onHome={noop}
						/>
					</div>
				</div>
			</Stage>
		),
	},
	{
		id: "app-marks",
		title: "Marks for lists",
		render: () => (
			<Stage id="app-marks" caption="Every state of the list marks">
				<div className="flex flex-col gap-2">
					{(["agentReady", "code", "reach", "repeats"] as const).map((id) => (
						<MarkRow key={id} id={id} />
					))}
				</div>
			</Stage>
		),
	},
	{
		id: "app-home-chips",
		title: "Home chips",
		render: () => (
			<Stage id="app-home-chips" caption="No code linked">
				<div className="flex flex-wrap items-center gap-0.5">
					<span className="inline-flex h-8 items-center px-2">
						<Mark id="code" state="missing" word="No code linked" />
					</span>
				</div>
			</Stage>
		),
	},
	{
		id: "provider-stops",
		title: "Provider stops: limits, API-key failures, restart and connection",
		render: () => (
			<div className="flex max-w-[760px] flex-col gap-4">
				{STOPS.map((s) => (
					<div key={s.name} className="flex flex-col gap-1">
						<span className="text-meta text-text-3">{s.name}</span>
						<LimitDock
							limit={s.limit}
							draft={s.draft}
							now={STOP_NOW}
							clock={clock}
							onDontResume={noop}
							onSendAtReset={noop}
							onResumeAtReset={noop}
							onRemoveQueued={noop}
							onSend={noop}
							onRetryNow={noop}
							onUpdateKey={noop}
							account={s.account}
							switchChoices={switchChoices}
						/>
					</div>
				))}
				{goneDocks.map(([name, roots]) => (
					<div key={name} className="flex flex-col gap-1">
						<span className="text-meta text-text-3">{name}</span>
						<GoneDock
							roots={roots}
							onContinue={noop}
							onStop={noop}
							onCheck={noop}
						/>
					</div>
				))}
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						A repository did not open
					</span>
					<RepoFailedDock
						roots={{
							canStartAgain: true,
							roots: [
								{
									memberId: "a",
									name: "api",
									path: "~/code/shop/api",
									skipped: null,
									failure: null,
									state: null,
								},
								{
									memberId: "b",
									name: "web",
									path: "~/code/shop/web",
									skipped: null,
									failure: "its setup command ended with exit code 1",
									state: null,
								},
							],
						}}
						onTryAgain={noop}
						onWithout={noop}
						onCheck={noop}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						No disk space for its worktrees
					</span>
					<DiskDock onFreeSpace={noop} onTryAgain={noop} />
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">Jobs paused by a stop</span>
					<PausedJobsDock count={3} onContinue={noop} />
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">Interrupted by restart</span>
					<InterruptedDock onResume={noop} />
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						Interrupted by its agent's exit, not resumed
					</span>
					<InterruptedDock
						cause="agent_exit"
						onResume={noop}
						notResumed="Claude Code exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying."
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						Interrupted by restart, not resumed
					</span>
					<InterruptedDock
						onResume={noop}
						notResumed="PrismaLens was off for 26 hours, and a run resumes on its own only within a day of stopping."
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						Interrupted: sign-in needed
					</span>
					<InterruptedDock
						cause="sign_in"
						onResume={noop}
						notResumed="Claude Code needs you to sign in again before it can reopen this thread's conversation."
						signIn={{ agent: "claude-code", command: "claude /login" }}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						Interrupted: the conversation didn't reopen
					</span>
					<InterruptedDock
						cause="reopen"
						onResume={noop}
						notResumed={`Claude Code could not reopen this thread's conversation ("Internal error"). Resume tries again.`}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						Interrupted: the provider refused the message
					</span>
					<InterruptedDock
						cause="provider"
						onResume={noop}
						onSkip={noop}
						notResumed={`Claude Code's model provider refused the message ("Provider refused request (400): bad message"). Resume sends it again, or carry on without it.`}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">Settled, still open</span>
					<SettledLine
						threadId="t-1"
						settled={{
							by: "quiet",
							days: 7,
							at: "2026-12-20T09:41:00.000Z",
							actionId: null,
							ends: {
								wakes: 1,
								watches: 2,
								crons: 1,
								doneAt: "2026-12-20T09:41:00.000Z",
							},
						}}
						onReopened={noop}
						onFocusLost={noop}
					/>
					<SettledLine
						threadId="t-1"
						settled={{
							by: "thread",
							at: "2026-12-20T09:41:00.000Z",
							actionId: null,
							thread: {
								id: fixtureId("t-2"),
								title:
									"Release notes draft for the next version, with every fix since the last one",
								gone: false,
							},
						}}
						onReopened={noop}
						onFocusLost={noop}
					/>
				</div>
				<div
					className="flex flex-col gap-1"
					data-testid="gallery-limit-inbound"
				>
					<span className="text-meta text-text-3">
						Incoming messages during a limit
					</span>
					<ul className="flex flex-col gap-1">
						{LIMIT_INBOUND.map((r) => (
							<InboundRowView key={r.messageId} row={r} />
						))}
					</ul>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">Connection lost</span>
					<ConnectionDock fixedAsOf={STOP_NOW} />
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">Failed turn</span>
					<FailedDock
						cause="checkout-api answered 502 on every health probe"
						onRetry={noop}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-meta text-text-3">
						Failed turn, its cause in the agent's last message
					</span>
					<FailedDock onRetry={noop} />
				</div>
			</div>
		),
	},
	{
		id: "provider-stops-more",
		title: "Provider stops: auto-resume, sign-in, adapter, schedule and disk",
		render: () => (
			<div className="flex max-w-[760px] flex-col gap-4">
				{MORE_STOPS.map((s) => (
					<Stage key={s.id} id={s.id} caption={s.title}>
						{s.dock}
					</Stage>
				))}
			</div>
		),
	},
	{
		id: "header-toggles",
		title: "Header layout toggles: pressed, not pressed, no panel here",
		render: () => (
			<div className="flex flex-wrap gap-6">
				<Stage id="header-toggle-open" caption="Panel open: pressed">
					<HeaderToggle
						label="Close the panel"
						keys={panelKeys()}
						pressed
						onToggle={noop}
						icon={<PanelRight className="size-4" aria-hidden />}
						testId="gallery-panel-toggle-open"
					/>
				</Stage>
				<Stage
					id="header-toggle-closed"
					caption="Panel closed, terminal hidden"
				>
					<div className="flex gap-1">
						<HeaderToggle
							label="Show the terminal"
							pressed={false}
							onToggle={noop}
							icon={<PanelBottom className="size-4" aria-hidden />}
							testId="gallery-terminal-toggle"
						/>
						<HeaderToggle
							label="Open the panel"
							keys={panelKeys()}
							pressed={false}
							onToggle={noop}
							icon={<PanelRight className="size-4" aria-hidden />}
							testId="gallery-panel-toggle-closed"
						/>
					</div>
				</Stage>
				<Stage
					id="header-toggle-disabled"
					caption="No panel on this page: inert, its hint says why"
				>
					<HeaderToggle
						label="No panel on this page"
						pressed={false}
						disabled
						onToggle={noop}
						icon={<PanelRight className="size-4" aria-hidden />}
						testId="gallery-panel-toggle-disabled"
					/>
				</Stage>
			</div>
		),
	},
	{
		id: "thread-not-found",
		title: "A thread that is not there",
		render: () => (
			<Stage
				id="thread-not-found"
				caption="Deleted or never existed: the way home"
			>
				<NotFound
					text="No thread here."
					back={
						<Button variant="text" size="sm" asChild>
							<Link to="/">Back home</Link>
						</Button>
					}
				/>
			</Stage>
		),
	},
	{
		id: "app-thread-parent",
		title: "A child thread's parent",
		render: () => (
			<Stage
				id="app-thread-parent"
				caption="Started by an agent, forked by you"
			>
				<div className="flex flex-col gap-2">
					<div className="flex min-w-0 items-center gap-2">
						<ParentLinkView id="p1" title="Checkout latency after the deploy" />
						<span className="min-w-0 truncate text-title">
							Read the pod logs
						</span>
					</div>
					<div className="flex min-w-0 items-center gap-2">
						<ParentLinkView id="p2" title="Raise the checkout timeout" fork />
						<span className="min-w-0 truncate text-title">
							Try 45 s instead
						</span>
					</div>
				</div>
			</Stage>
		),
	},
];
