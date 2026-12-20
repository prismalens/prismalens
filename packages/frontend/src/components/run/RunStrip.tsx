// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunState } from "@prismalens/contracts";
import { LogIn, TriangleAlert } from "lucide-react";
import { RunDot } from "@/components/incidents/RunTree";
import { Status, type StatusKind, statusWord } from "@/components/kit/Status";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import { SignInButton } from "@/components/thread/session/SignInButton";
import { Button } from "@/components/ui/button";
import type { ThreadLogin } from "@/lib/thread-login";
import { cn } from "@/lib/utils";

export interface StripChip {
	text: string;
	title: string;
	warn?: boolean;
}

/**
 * The run's part of the one header (sheet §2): its state word with the detail
 * in a hint, one warning mark when something is off, and Resume or Retry; the
 * runs sit in the header's ⋯. Stop lives in the composer; the credential sits
 * in Run details. A phone keeps the mark; Retry stays in the dock.
 */
export function RunStrip({
	state,
	kind,
	waiting,
	label,
	detail,
	reason,
	model,
	tools,
	onResume,
	resuming,
	onRetry,
	retrying,
	signIn,
}: {
	state: RunState | null;
	/** The kit status the run reads as, so the header speaks the thread's closed set (#1101 cat 2). */
	kind?: StatusKind | null;
	/** The agent waits on your answer in the dock (#673 w5-14). */
	waiting?: boolean;
	label: string;
	detail: string;
	/** The full why behind a short state (#1010 N6). */
	reason?: string | null;
	model?: StripChip | null;
	/** Only when PrismaLens's tools did not reach the agent (#848). */
	tools?: StripChip | null;
	/** An interrupted run PrismaLens did not resume (#981). */
	onResume?: () => void;
	resuming?: boolean;
	/** A failed or stopped investigation: a new run, as the board's Retry run. */
	onRetry?: () => void;
	retrying?: boolean;
	/** A signed-out agent's own sign-in command, run in the terminal or on the host (#1101 cat 23). */
	signIn?: ThreadLogin | null;
}) {
	const warns = [model?.warn ? model : null, tools].filter(
		(c): c is StripChip => !!c,
	);
	return (
		<div
			className="flex min-w-0 shrink items-center gap-1.5 whitespace-nowrap"
			data-testid="run-strip"
		>
			<Hint
				label={
					kind
						? [label, reason ?? detail].filter(Boolean).join(". ")
						: (reason ?? detail)
				}
				when={!!(kind || reason || detail)}
			>
				<span
					className="inline-flex min-w-0 items-center gap-1.5 text-body"
					data-testid="run-strip-label"
					data-state={kind ?? undefined}
				>
					{kind ? (
						// The header is the status's one place (#1101): whole, its word only for screen readers on a phone.
						<Status
							kind={kind}
							word={statusWord(kind)}
							className="shrink-0 max-sm:[&>span:last-child]:sr-only"
						/>
					) : (state === "starting" || state === "working") && !waiting ? (
						<Ring className="text-accent" />
					) : state ? (
						<RunDot state={state} waiting={waiting} className="size-[7px]" />
					) : null}
					<span
						className={cn(
							"truncate font-medium text-text-2 max-md:sr-only",
							kind && "sr-only",
						)}
					>
						{label}
					</span>
					<span className="sr-only" data-testid="run-strip-detail">
						, {detail}
					</span>
				</span>
			</Hint>
			{warns.length > 0 && (
				<Hint label={warns.map((w) => w.title).join(". ")}>
					<span
						// biome-ignore lint/a11y/noNoninteractiveTabindex: the warning's words are in its hint, reached by focus.
						tabIndex={0}
						className="flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-control px-1 text-warn outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:hidden"
						data-testid="run-strip-tools"
					>
						<TriangleAlert className="size-3.5 shrink-0" aria-hidden />
						{/* The icon never stands alone beside a status: its first warning reads at a glance (#1101 cat 2). */}
						<span className="max-w-[220px] truncate text-meta max-xl:sr-only">
							{warns[0]?.text}
						</span>
						<span className="sr-only">
							{warns
								.slice(1)
								.map((w) => w.text)
								.join(", ")}
						</span>
					</span>
				</Hint>
			)}
			{signIn && (
				<SignInButton
					login={signIn}
					then={onResume ? "Resume" : "Retry"}
					trigger={(onClick) => (
						<Button
							variant="text"
							size="sm"
							className="shrink-0 max-md:hidden"
							onClick={onClick}
							title={`Run ${signIn.command}, then ${onResume ? "Resume" : "Retry"}`}
							data-testid="run-strip-sign-in"
						>
							<LogIn aria-hidden />
							Sign in
						</Button>
					)}
				/>
			)}
			{onResume && (
				<Button
					variant="text"
					size="sm"
					className="shrink-0 max-md:hidden"
					disabled={resuming}
					onClick={onResume}
					data-testid="run-strip-resume"
				>
					Resume
				</Button>
			)}
			{onRetry && (
				<Button
					variant="text"
					size="sm"
					className="shrink-0 max-md:hidden"
					disabled={retrying}
					onClick={onRetry}
					data-testid="run-strip-retry"
				>
					{retrying ? "Starting" : "Retry"}
				</Button>
			)}
		</div>
	);
}
