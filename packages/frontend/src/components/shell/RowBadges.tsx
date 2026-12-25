// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { agentName, type ThreadRow } from "@prismalens/contracts";
import { AgentMark } from "@/components/agent/AgentMark";
import { fact } from "@/components/kit/fact";
import { markLook } from "@/components/kit/marks";
import { cn } from "@/lib/utils";

/** The PR badge's name, and how many more the thread has (#1020). */
export function prLabel(pr: NonNullable<ThreadRow["pr"]>): string {
	const word = markLook("changeRequest", pr.tone).word ?? pr.tone;
	const count = pr.count ?? 1;
	return count > 1
		? `Pull request #${pr.number}, ${word}, and ${count - 1} more`
		: `Pull request #${pr.number}, ${word}`;
}

/** A PR's mark and number together. */
export function PrChip({ pr }: { pr: NonNullable<ThreadRow["pr"]> }) {
	const look = markLook("changeRequest", pr.tone);
	return (
		<span
			role="img"
			aria-label={prLabel(pr)}
			className={cn(
				"flex shrink-0 items-center gap-0.5 text-meta tabular-nums",
				look.className,
				pr.tone !== "failing" &&
					pr.tone !== "attention" &&
					"calmer:group-data-read/row:text-text-3",
			)}
			data-testid="row-badge-pr"
			{...fact("pr")}
		>
			<look.icon aria-hidden className="size-3" />#{pr.number}
		</span>
	);
}

/** The row's end: a PR still open, then the agent, always last. A merged PR is in the card. */
export function RowBadges({ t }: { t: Pick<ThreadRow, "pr" | "harness"> }) {
	const pr =
		t.pr && t.pr.tone !== "merged" && t.pr.tone !== "closed" ? t.pr : null;
	return (
		<>
			{pr && <PrChip pr={pr} />}
			{t.harness && (
				<span
					role="img"
					aria-label={agentName(t.harness)}
					className="flex h-3.5 w-4 shrink-0 items-center justify-center opacity-80 calm:opacity-100 calmer:pointer-fine:group-data-read/row:opacity-0 calmer:group-hover/row:opacity-100! calmer:group-has-[:focus-visible]/row:opacity-100!"
					data-testid="row-badge-agent"
					{...fact("agent")}
				>
					{/* Never clipped or greyed: a brand's own minimum size (OpenCode's 16 by 20) may pass the slot. */}
					<AgentMark id={t.harness} className="size-3.5 calm:size-3" />
				</span>
			)}
		</>
	);
}
