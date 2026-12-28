// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { StoppedBy } from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";

export const AUTHOR_LINK =
	"text-text-2 underline decoration-hairline underline-offset-[3px] hover:text-text-1 hover:decoration-current focus-visible:outline-1 focus-visible:outline-accent";

/** What follows "stopped by": the thread as a link while it is there, an app by its name. */
export function Stopper({ by }: { by: StoppedBy }) {
	if (by.by === "app") return by.name;
	const title = by.title?.trim();
	const words = title || "another thread";
	const name = by.gone ? (
		words
	) : (
		<Link
			to="/threads/$id"
			params={{ id: by.id }}
			className={cn(AUTHOR_LINK, "[overflow-wrap:anywhere]")}
			data-testid="stopped-by-thread"
		>
			{words}
		</Link>
	);
	return title ? <>another thread, {name}</> : name;
}
