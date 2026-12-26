// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CanonicalEvent, scriptOutcome } from "@prismalens/contracts";
import { useFold } from "@/components/investigation/fold-state";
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
					<button
						type="button"
						onClick={toggle}
						aria-expanded={open}
						className="shrink-0 rounded-control text-text-2 outline-none hover:text-text-1 hover:underline focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11"
						data-testid="script-run-output"
					>
						Output
					</button>
				) : null}
			</div>
			{open && e.output.trim() ? (
				<pre className="m-0 mt-1.5 max-h-80 overflow-auto rounded-control bg-surface-1 px-3 py-2 font-mono text-mono whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]">
					{e.output}
				</pre>
			) : null}
		</div>
	);
}
