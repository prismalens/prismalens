// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PullRequest, prHostTerms, prLabel } from "@prismalens/contracts";
import type { ReactElement } from "react";
import { Status } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import { f2Mode, PrMark, prTint } from "@/design/f2-live";
import { cn } from "@/lib/utils";
import {
	checksCount,
	checksParts,
	checksTitle,
	PR_STATUS,
	PR_TONE_WORD,
} from "./panel/PullRequests";
import type { PrCtx } from "./panel/pr.actions";
import { checksFixMessage } from "./panel/pr-fix";
import { useAgentRequest } from "./send-turn";

/** The PR the header shows: the newest one still open, else the newest. */
export function headerPr<T extends Pick<PullRequest, "state">>(
	prs: T[],
): T | undefined {
	const open = prs.filter((p) => p.state === "open" || p.state === "draft");
	return open.at(-1) ?? prs.at(-1);
}

type ChipPr = Pick<PullRequest, "id" | "number" | "tone" | "checks"> &
	Partial<
		Pick<PullRequest, "host" | "url" | "repo" | "headSha" | "reviewThreads">
	>;

export const prCtx = (
	ask: ReturnType<typeof useAgentRequest>,
	pr: ChipPr,
	onOpen: (prId: string) => void,
	onRefresh?: () => void,
	own?: boolean,
): PrCtx => ({
	url: pr.url ?? "",
	openPanel: () => onOpen(pr.id),
	refresh: () => onRefresh?.(),
	draftFix: (edit) => ask(checksFixMessage(pr), edit),
	// The PR view holds the fix dialog; the chip opens it there (#1176).
	fixChecks: () => onOpen(pr.id),
	fixComments: () => onOpen(pr.id),
	facts: {
		is: {
			hasUrl: !!pr.url,
			refreshable: !!onRefresh,
			failing: pr.checks?.state === "failing",
			own: !!own,
			comments: !!pr.reviewThreads?.some((t) => !t.resolved),
		},
	},
});

/** Any place that shows the thread's PR (the chip, the details row) offers the same menu. */
export function PrSurface({
	pr,
	onOpen,
	onRefresh,
	own,
	children,
}: {
	pr: ChipPr;
	onOpen: (prId: string) => void;
	onRefresh?: () => void;
	/** This thread is on the PR's branch (`context.ownPrIds`), so it may be asked to fix it (#1176 D5). */
	own?: boolean;
	children: ReactElement;
}) {
	return (
		<Surface
			id="pr.chip"
			ctx={prCtx(useAgentRequest(), pr, onOpen, onRefresh, own)}
		>
			{children}
		</Surface>
	);
}

const PART_TONE = {
	danger: "text-danger",
	running: "text-text-2",
	quiet: "text-text-3",
	ok: "text-text-2",
} as const;

/**
 * The thread's PR in its header (#1101 category 15 item 1): number and what is not
 * passing (`1 failing · 1 running`), every count in the hint. A click opens its checks.
 */
export function ThreadPrChip({
	pr,
	more,
	onOpen,
	onRefresh,
	own,
}: {
	pr: ChipPr;
	own?: boolean;
	/** Other PRs the thread has; the panel lists them. */
	more: number;
	onOpen: (prId: string) => void;
	/** Reads the change request from the host again. */
	onRefresh?: () => void;
}) {
	const terms = prHostTerms(pr.host);
	const title = checksTitle(pr.checks, terms);
	const parts = checksParts(pr.checks);
	const count = checksCount(pr.checks, terms);
	const word = PR_TONE_WORD[pr.tone];
	// "Failing" beside "1 failing" says it twice; the counts carry it.
	const quietWord = pr.tone === "failing" && !!parts;
	if (f2Mode())
		return (
			<PrSurface pr={pr} onOpen={onOpen} onRefresh={onRefresh} own={own}>
				<button
					type="button"
					onClick={() => onOpen(pr.id)}
					title={title ?? undefined}
					className={cn("inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-meta tabular-nums hover:bg-surface-3", prTint(pr.tone))}
					aria-label={`${prLabel(pr.host, pr.number)}, ${word}${title ? `, ${title}` : ""}. Open it`}
					data-testid="thread-pr-chip"
					data-tone={pr.tone}
				>
					<PrMark tone={pr.tone} />
					{terms.numberPrefix}
					{pr.number}
					{more > 0 && <span className="text-text-3">+{more}</span>}
				</button>
			</PrSurface>
		);
	return (
		<PrSurface pr={pr} onOpen={onOpen} onRefresh={onRefresh} own={own}>
			<button
				type="button"
				onClick={() => onOpen(pr.id)}
				className="inline-flex h-7 min-w-0 shrink items-center gap-1.5 rounded-control px-2 text-meta text-text-2 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1"
				aria-label={`${prLabel(pr.host, pr.number)}, ${word}${title ? `, ${title}` : ""}. Open it`}
				data-testid="thread-pr-chip"
				data-tone={pr.tone}
			>
				<Status
					kind={PR_STATUS[pr.tone]}
					fact="pr"
					vocab="pr"
					word={word}
					className={
						quietWord
							? "[&>span:last-child]:sr-only"
							: "max-sm:[&>span:last-child]:sr-only"
					}
				/>
				<span className="whitespace-nowrap tabular-nums text-text-1">
					{terms.numberPrefix}
					{pr.number}
				</span>
				{parts && (
					<Hint label={title ?? ""}>
						<span
							className="whitespace-nowrap tabular-nums max-md:hidden"
							data-testid="thread-pr-checks"
						>
							{/* The N/M count on screen, then what is not passing (#1101 bar 15.1). */}
							<span data-testid="thread-pr-count">{count}</span>
							{parts
								.filter((p) => p.tone !== "ok")
								.map((p) => (
									<span key={p.text}>
										<span className="text-text-3"> · </span>
										<span className={PART_TONE[p.tone]}>{p.text}</span>
									</span>
								))}
						</span>
					</Hint>
				)}
				{more > 0 && <span className="tabular-nums">+{more}</span>}
			</button>
		</PrSurface>
	);
}
