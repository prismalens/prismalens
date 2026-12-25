// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HarnessStatus,
	InterruptCause,
	ThreadRoots,
} from "@prismalens/contracts";
import { interruptedAt, interruptedLabel } from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { actionById } from "@/components/kit/registry";
import { Status } from "@/components/kit/Status";
import { Strip, StripAction } from "@/components/kit/Strip";
import { useNow } from "@/hooks/use-now";
import { agentFacts } from "@/lib/agent-facts";
import { useRunScheduleNow } from "@/lib/api/hooks/use-schedules-orpc";
import {
	reconnectAsOf,
	reconnectNow,
	useStreamStatus,
} from "@/lib/api/live-refresh";
import { failureSentence } from "@/lib/failure-sentence";
import { failureWords, protocolRefusal } from "@/lib/failure-words";
import { formatClock } from "@/lib/format-time";
import { heldBecause, type LinePause } from "@/lib/paused-line";
import { stopCause } from "@/lib/stop-causes";
import type { ThreadLogin } from "@/lib/thread-login";
import { cn } from "@/lib/utils";
import { SignInButton } from "./SignInButton";

/**
 * A run PrismaLens's own stop cut off (#981, #1101 category 23), as the stop strip:
 * Interrupted, why it was not resumed when it was not, and Resume.
 */
export function InterruptedDock({
	cause = "restart",
	notResumed,
	onResume,
	pending = false,
	error,
	signIn,
	onSkip,
	onUndo,
	skipping = false,
}: {
	/** What cut the turn (#1334 L3). */
	cause?: InterruptCause;
	/** This thread's login; a sign-in cut offers it before Resume. */
	signIn?: ThreadLogin | null;
	/** Why the start did not resume it by itself. */
	notResumed?: string | null;
	onResume: () => void;
	/** A provider-refused turn only: set it aside and carry on without it (#1334 L3-03). */
	onSkip?: () => void;
	/** A skip waits out its Undo: a second one is not offered meanwhile. */
	skipping?: boolean;
	/** Cancels a skip inside its window; the dock keeps it whatever happens to the toast. */
	onUndo?: () => void;
	pending?: boolean;
	error?: string | null;
}) {
	const head = interruptedLabel(cause);
	return (
		<div className="contents" data-testid="interrupted-dock">
			<Strip
				status="interrupted"
				head={head}
				label={head}
				title={
					notResumed
						? `Not resumed: ${notResumed}`
						: `${interruptedAt(cause)} while this run worked. Resume picks up where it stopped.`
				}
				detail={
					error ? (
						<span className="text-danger" role="alert">
							{error}
						</span>
					) : (
						// The one restart notice on the page carries its why (#1101 cat 23).
						<span
							className="[overflow-wrap:anywhere]"
							data-testid="interrupted-dock-next"
						>
							{notResumed
								? `Not resumed: ${notResumed}`
								: "Its last command may or may not have finished."}
						</span>
					)
				}
				actions={
					<>
						{cause === "sign_in" && signIn && (
							<SignInButton
								login={signIn}
								then="Resume"
								trigger={(onClick) => (
									<StripAction
										onClick={onClick}
										title={`Run ${signIn.command}, then Resume`}
										testId="interrupted-dock-sign-in"
									>
										Sign in
									</StripAction>
								)}
							/>
						)}
						<StripAction
							disabled={pending}
							onClick={onResume}
							testId="interrupted-dock-resume"
						>
							{pending ? "Resuming…" : "Resume"}
						</StripAction>
						{cause === "provider" && onSkip && (
							<StripAction
								disabled={pending || skipping}
								onClick={onSkip}
								title="Set the refused message aside and carry on without it. Undo for 5 seconds."
								testId="interrupted-dock-skip"
							>
								Carry on without it
							</StripAction>
						)}
						{cause === "provider" && skipping && onUndo && (
							<StripAction
								onClick={onUndo}
								title="Keep the refused message"
								testId="interrupted-dock-undo"
							>
								Undo
							</StripAction>
						)}
					</>
				}
			/>
		</div>
	);
}

/** What a Stop held on this thread: its schedules, wakes and pull request updates, until Continue (#1334 L13). */
export function PausedJobsDock({
	count,
	by = null,
	onContinue,
	pending = false,
	error,
}: {
	count: number;
	/** The hold they wait behind, for its reason. */
	by?: LinePause | null;
	onContinue: () => void;
	pending?: boolean;
	error?: string | null;
}) {
	const head = `${count} ${count === 1 ? "schedule waits" : "schedules wait"}, because ${heldBecause(by)}`;
	return (
		<div className="contents" data-testid="paused-jobs-dock">
			<Strip
				status="stopped"
				head={head}
				label={head}
				title="Stopping this thread held its scheduled prompts, wakes and pull request updates. A message doesn't bring them back; Continue does."
				detail={
					error ? (
						<span className="text-danger" role="alert">
							{error}
						</span>
					) : null
				}
				actions={
					<StripAction
						disabled={pending}
						onClick={onContinue}
						testId="paused-jobs-dock-continue"
					>
						{pending ? "Continuing…" : "Continue"}
					</StripAction>
				}
			/>
		</div>
	);
}

/**
 * No disk space for the thread's worktree (#1101 git.worktree-disk): Blocked, with the
 * cause's registered fix, Free space, which opens the workspaces and their sizes.
 */
export function DiskDock({
	onFreeSpace,
	onTryAgain,
	pending = false,
	error,
}: {
	onFreeSpace: () => void;
	/** Only where the first message can run again in this thread. */
	onTryAgain?: () => void;
	pending?: boolean;
	error?: string | null;
}) {
	const cause = stopCause("disk_full");
	// The cause's registered fix, so the dock and Home's card offer the same action.
	const fix = cause.fix ? actionById(cause.fix) : undefined;
	const label = typeof fix?.label === "string" ? fix.label : "Free space";
	const Icon =
		fix && typeof fix.icon !== "function" ? (fix.icon as LucideIcon) : null;
	return (
		<div className="contents" data-testid="disk-dock">
			<Strip
				status="blocked"
				head={cause.head}
				label={cause.name}
				title={cause.next}
				detail={
					error && (
						<span className="text-danger" role="alert">
							{error}
						</span>
					)
				}
				actions={
					<>
						<StripAction onClick={onFreeSpace} testId="disk-dock-free-space">
							{Icon && <Icon className="size-3" aria-hidden />}
							{label}
						</StripAction>
						{onTryAgain && (
							<StripAction
								disabled={pending}
								onClick={onTryAgain}
								testId="disk-dock-try-again"
							>
								Try again
							</StripAction>
						)}
					</>
				}
			/>
		</div>
	);
}

/**
 * The change stream is down (#1101 category 23): the quiet strip, never a modal.
 * The composer keeps its draft; Retry now tries the stream at once.
 */
export function ConnectionDock({ fixedAsOf }: { fixedAsOf?: number } = {}) {
	const status = useStreamStatus();
	const now = useNow(1_000);
	const asOf = fixedAsOf ?? (now === null ? null : reconnectAsOf(status, now));
	if (asOf === null) return null;
	return (
		<div className="contents" data-testid="connection-dock">
			<Strip
				status="waiting"
				// The connection is not the thread's status, so it keeps a mark of its own.
				glyph={
					<Status
						kind="waiting"
						showWord={false}
						fact={null}
						className="self-center"
					/>
				}
				head="Reconnecting"
				label="Connection lost"
				live
				title="Your draft is kept."
				detail={`As of ${formatClock(asOf)}`}
				actions={
					<StripAction onClick={reconnectNow} testId="connection-dock-retry">
						Retry now
					</StripAction>
				}
			/>
		</div>
	);
}

interface FailedRun {
	agent?: HarnessStatus;
	error?: string | null;
	failedAt?: string | null;
	runVersion?: string;
	adapterPath?: string;
	cause?: string | null;
}

export function FailedDock({
	agent,
	error,
	failedAt,
	runVersion,
	adapterPath,
	cause,
	onRetry,
	retryLabel = "Retry",
	retryHint,
	pending = false,
	signIn,
}: FailedRun & {
	onRetry?: () => void;
	/** Says so when Retry sends more than "Try that again.". */
	retryLabel?: string;
	retryHint?: string;
	pending?: boolean;
	/** A signed-out thread's login: Sign in stages its command in the terminal (#1101 cat 23). */
	signIn?: ThreadLogin | null;
}) {
	const refusal =
		agent && protocolRefusal(agent, error, runVersion, adapterPath);
	const recovered =
		failedAt &&
		agent?.checked?.outcome === "answers-acp" &&
		Date.parse(agent.checked.at) > Date.parse(failedAt);
	return (
		<div className="contents">
			<Strip
				testId="failed-dock"
				status="failed"
				head="Failed"
				label="Turn failed"
				title={refusal?.raw ?? cause ?? undefined}
				detail={
					refusal ? (
						<span className="[overflow-wrap:anywhere]">
							{recovered ? refusal.what : refusal.text}
						</span>
					) : cause ? (
						<span
							className={cn(
								"[overflow-wrap:anywhere]",
								!(error && failureWords(error).whole) && "line-clamp-1",
							)}
						>
							{cause}
						</span>
					) : null
				}
				actions={
					refusal && agent && !recovered ? (
						<Link
							to="/settings"
							search={{ tab: "agent", agent: agentFacts(agent.id)?.id }}
							className="inline-flex min-h-6 items-center font-medium text-text-1 hover:text-accent"
						>
							{refusal.action}
						</Link>
					) : (
						<>
							{signIn && (
								<SignInButton
									login={signIn}
									trigger={(onClick) => (
										<StripAction
											onClick={onClick}
											title={`Run ${signIn.command}, then Retry`}
											testId="failed-dock-sign-in"
										>
											Sign in
										</StripAction>
									)}
								/>
							)}
							{onRetry && (
								<StripAction
									disabled={pending}
									onClick={onRetry}
									title={retryHint}
									testId="failed-dock-retry"
								>
									{retryLabel}
								</StripAction>
							)}
						</>
					)
				}
			/>
		</div>
	);
}

/**
 * A failed scheduled run that kept no workspace: Retry runs its schedule again and
 * opens the new run. Its own component, so only such a run loads the schedule hooks.
 */
export function ScheduledFailedDock({
	scheduleId,
	...failure
}: FailedRun & {
	scheduleId: string;
}) {
	const navigate = useNavigate();
	const run = useRunScheduleNow();
	return (
		<FailedDock
			{...failure}
			retryHint="Run the schedule again"
			pending={run.isPending}
			onRetry={() =>
				run.mutate(
					{ id: scheduleId },
					{
						onSuccess: (tick) =>
							tick.run &&
							void navigate({
								to: "/schedules/$id/runs/$runId",
								params: { id: scheduleId, runId: tick.run.id },
							}),
					},
				)
			}
		/>
	);
}

/** The thread's login when signing in is what fixes this error; null otherwise. */
export function signInOf(
	error: string | null | undefined,
	login: ThreadLogin | null,
): ThreadLogin | null {
	return error && failureWords(error).signIn ? login : null;
}

/** The failed dock's one line, always: the strip carries the cause even when the transcript also says it (#1101). */
export function failedCause(
	agent: string,
	error: string | null | undefined,
	hint: string | undefined,
): string | null {
	const s = failureSentence(agent, error, hint);
	if (!s.words) return s.detail && s.next ? `${s.said} ${s.next}` : s.said;
	return s.words;
}

const shortHead = (head: string) => head.slice(0, 7);

/** Where a new worktree starts, in the person's words. */
const startsAt = (g: ThreadRoots["gone"][number]) =>
	g.from === "branch"
		? `${g.name} from ${g.branch} at ${shortHead(g.head)}`
		: g.from === "commit"
			? `${g.name} from commit ${shortHead(g.head)}`
			: `${g.name} from ${shortHead(g.head)}, where this thread started`;

/** This many are named at once; the rest wait behind a count. */
const NAMED_MAX = 2;

/** What a new worktree holds, saying first what it can't. */
function whatComesBack(gone: ThreadRoots["gone"]): string {
	const lost = gone.filter((g) => g.from === "start");
	const folders = gone.length > 1 ? "folders" : "folder";
	if (lost.length === gone.length)
		return `Later commits were not found. Uncommitted changes in the deleted ${folders} don't come back.`;
	const back = `committed work comes back. Uncommitted changes in the deleted ${folders} don't.`;
	return lost.length
		? `Later commits were not found in ${lost.map((g) => g.name).join(", ")}. Other ${back}`
		: `C${back.slice(1)}`;
}

function CheckAgain({
	dock,
	...rest
}: {
	dock: string;
	disabled: boolean;
	onClick: () => void;
}) {
	return (
		<StripAction {...rest} testId={`${dock}-check`}>
			Check again
		</StripAction>
	);
}

/**
 * The thread's worktree was deleted outside PrismaLens. A drive that does not answer offers no
 * new worktree: the work may still be there.
 */
export function GoneDock({
	roots,
	onContinue,
	onStop,
	onCheck,
	pending = false,
	error,
}: {
	/** Absent while it loads. */
	roots?: Pick<ThreadRoots, "gone" | "unreachable">;
	onContinue: () => void;
	onStop: () => void;
	onCheck: () => void;
	pending?: boolean;
	error?: string | null;
}) {
	const cause = stopCause("folder_gone");
	const away = !!roots?.unreachable.length;
	const back = !!roots && !away && !roots.gone.length;
	const [all, setAll] = useState(false);
	const gone = roots?.gone ?? [];
	const named = all ? gone : gone.slice(0, NAMED_MAX);
	const more = gone.length - named.length;
	return (
		<div className="contents" data-testid="gone-dock">
			<Strip
				status="blocked"
				head={away ? "Can't reach its folder" : cause.head}
				label={cause.name}
				title={
					away
						? roots.unreachable.join(", ")
						: roots?.gone.map((g) => g.path).join(", ") || cause.next
				}
				detail={
					error ? (
						<span className="text-danger" role="alert">
							{error}
						</span>
					) : !roots ? (
						"Checking…"
					) : away ? (
						"Reconnect the drive, then check again."
					) : back ? (
						"It is back. Continue to use it again."
					) : (
						<span className="[overflow-wrap:anywhere]">
							{whatComesBack(gone)} New worktree{gone.length > 1 && "s"}:{" "}
							{named.map(startsAt).join("; ")}
							{more ? (
								<>
									{"; "}
									<button
										type="button"
										className="underline underline-offset-2 hover:text-text-1"
										onClick={() => setAll(true)}
										data-testid="gone-dock-more"
									>
										{more} more
									</button>
								</>
							) : (
								"."
							)}
						</span>
					)
				}
				actions={
					!roots ? (
						error && (
							<CheckAgain
								dock="gone-dock"
								disabled={pending}
								onClick={onCheck}
							/>
						)
					) : (
						<>
							{away ? (
								<CheckAgain
									dock="gone-dock"
									disabled={pending}
									onClick={onCheck}
								/>
							) : (
								<StripAction
									disabled={pending}
									onClick={onContinue}
									testId="gone-dock-continue"
								>
									{back ? "Continue" : "Continue in a new worktree"}
								</StripAction>
							)}
							<StripAction
								disabled={pending}
								onClick={onStop}
								testId="gone-dock-stop"
							>
								Stop
							</StripAction>
						</>
					)
				}
			/>
		</div>
	);
}

/** One repository stopped the start. The saved first message runs again, with or without it. */
export function RepoFailedDock({
	roots,
	onTryAgain,
	onWithout,
	onCheck,
	pending = false,
	error,
}: {
	roots?: Pick<ThreadRoots, "roots" | "canStartAgain">;
	onTryAgain: () => void;
	onWithout: (memberId: string) => void;
	onCheck: () => void;
	pending?: boolean;
	error?: string | null;
}) {
	const cause = stopCause("repo_failed");
	const failed = roots?.roots.find((r) => r.failure);
	const others = roots?.roots.some((r) => r !== failed && !r.skipped);
	return (
		<div className="contents" data-testid="repo-failed-dock">
			<Strip
				status="blocked"
				head={failed ? `Couldn't open ${failed.name}` : cause.head}
				label={cause.name}
				title={failed?.path ?? cause.next}
				detail={
					error ? (
						<span className="text-danger" role="alert">
							{error}
						</span>
					) : (
						(failed?.failure && (
							<span className="line-clamp-2 [overflow-wrap:anywhere]">
								{failed.failure}
							</span>
						)) ||
						(!roots && "Checking…")
					)
				}
				actions={
					!roots
						? error && (
								<CheckAgain
									dock="repo-failed-dock"
									disabled={pending}
									onClick={onCheck}
								/>
							)
						: roots.canStartAgain && (
								<>
									<StripAction
										disabled={pending}
										onClick={onTryAgain}
										testId="repo-failed-dock-again"
									>
										Try again
									</StripAction>
									{failed && others && (
										<StripAction
											disabled={pending}
											onClick={() => onWithout(failed.memberId)}
											testId="repo-failed-dock-without"
											aria-label={`Start without it: ${failed.name}`}
										>
											Start without it
										</StripAction>
									)}
								</>
							)
				}
			/>
		</div>
	);
}
