// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Pin } from "lucide-react";
import { runOnTarget } from "@/components/kit/registry";
import { Hint } from "@/components/shared/Hint";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { threadMenuMutations } from "@/lib/api/hooks/use-threads-orpc";
import { cn } from "@/lib/utils";

/** The row's pin where there is a mouse: it pins and unpins. A pinned one always shows. */
export function RowPin({
	thread,
	className,
}: {
	thread: ThreadRow;
	className: string;
}) {
	const queryClient = useQueryClient();
	const on = !!thread.pinnedAt;
	const label = on ? "Unpin" : "Pin";
	const toggle = () => {
		// The reader moved this row: the list applies it now, not after they leave.
		userMovedThreads([thread.id]);
		void runOnTarget("thread.pin", thread.id, () =>
			threadMenuMutations.pin(queryClient).mutate({ id: thread.id, on: !on }),
		);
	};
	return (
		<Hint label={label}>
			<button
				type="button"
				aria-label={label}
				onClick={toggle}
				className={cn(
					className,
					"z-10 rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:hidden touch:min-h-0! touch:min-w-0!",
					!on &&
						"opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100",
				)}
				data-testid="row-pin"
			>
				<Pin aria-hidden className="size-3" />
			</button>
		</Hint>
	);
}
