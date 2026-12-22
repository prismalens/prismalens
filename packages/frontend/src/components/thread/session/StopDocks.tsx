// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus, InterruptCause } from "@prismalens/contracts";
import { interruptedAt, interruptedLabel } from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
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
import { stopCause } from "@/lib/stop-causes";
import type { ThreadLogin } from "@/lib/thread-login";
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

/** What a Stop paused on this thread: its cron jobs, wakes and pull request updates, until Resume (#1334 L13). */
export function PausedJobsDock({
	count,
	onResume,
	pending = false,
	error,
}: {
	count: number;
	onResume: () => void;
	pending?: boolean;
	error?: string | null;
}) {
	const head = `${count} ${count === 1 ? "job" : "jobs"} paused`;
	return (
		<div className="contents" data-testid="paused-jobs-dock">
			<Strip
				status="stopped"
				head={head}
				label={head}
				title="Stopping this thread paused its scheduled prompts, wakes and pull request updates. A message doesn't bring them back; Resume does."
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
						onClick={onResume}
						testId="paused-jobs-dock-resume"
					>
						{pending ? "Resuming…" : "Resume"}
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
export function DiskDock({ onFreeSpace }: { onFreeSpace: () => void }) {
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
				actions={
					<StripAction onClick={onFreeSpace} testId="disk-dock-free-space">
						{Icon && <Icon className="size-3" aria-hidden />}
						{label}
					</StripAction>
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
	retryHint,
	pending = false,
	signIn,
}: FailedRun & {
	onRetry?: () => void;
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
						<span className="line-clamp-1 [overflow-wrap:anywhere]">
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
									Retry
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
