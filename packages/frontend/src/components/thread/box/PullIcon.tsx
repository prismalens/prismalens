// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PullRequest } from "@prismalens/contracts";
import type { LucideIcon } from "lucide-react";
import { MARK_TONE_CLASS, MARKS } from "@/components/kit/marks";
import { Ring } from "@/components/shared/Ring";
import { Swap } from "@/components/shared/Stay";
import { cn } from "@/lib/utils";

type Shown = Pick<PullRequest, "tone" | "checks">;
export const checksRun = (pr: Shown) =>
	(pr.tone === "open" || pr.tone === "ready") && pr.checks.pending > 0;

/** The product's own mark for a pull request; checks still running turn as a ring. */
export function PullIcon({ pr }: { pr: Shown }) {
	if (checksRun(pr))
		return (
			<Swap is="running">
				<Ring className="size-3.5 text-accent" />
			</Swap>
		);
	const mark = MARKS.changeRequest;
	const Icon =
		(mark.icons as Partial<Record<PullRequest["tone"], LucideIcon>>)[pr.tone] ??
		mark.icon;
	return (
		<Swap is={pr.tone} pop>
			<Icon
				aria-hidden
				className={cn("size-3.5", MARK_TONE_CLASS[mark.tones[pr.tone]])}
			/>
		</Swap>
	);
}
