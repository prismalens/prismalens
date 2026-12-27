// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Press } from "@C:/Program Files/Git/components/kit/Menu";
import { type CanonicalEvent, scriptOutcome } from "@prismalens/wire";
import { OutputView } from "@/components/run/step-views";
import { useFold } from "@/components/thread/fold-state";
import { cn } from "@/lib/utils";
import type { TranscriptNodeProps } from "./types";

/** One script a moment ran and how it ended; its last lines open below. */
export function ScriptRunNode({ event }: TranscriptNodeProps) {
	const e = event as Extract<CanonicalEvent, { kind: "script_run" }>;
	const [open, toggle] = useFold(`script:${e.branchId}:${e.seq}`, false);
	return (
		<div className="py-1 text-meta text-text-3" data-testid="script-run">
			<div className="flex flex-wrap items-baseline gap-x-2">
				<span className="min-w-0 [overflow-wrap:anywhere]">
					<span className="text-text-2">{e.name}</span>
					{e.where ? ` in ${e.where}` : ""}{" "}
					<span className={cn(e.status !== "ok" && "text-danger")}>
						{scriptOutcome(e)}
					</span>
					{e.moment === "worktree-removed"
						? " before removing its worktree"
						: ""}
				</span>
				{e.output.trim() ? (
					<Press
						onClick={toggle}
						aria-expanded={open}
						className="shrink-0 rounded-control text-text-2 outline-none hover:text-text-1 hover:underline focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11"
						data-testid="script-run-output"
					>
						Output
					</Press>
				) : null}
			</div>
			{open && e.output.trim() ? (
				<div className="mt-1.5">
					<OutputView text={e.output} failed={e.status !== "ok"} />
				</div>
			) : null}
		</div>
	);
}
