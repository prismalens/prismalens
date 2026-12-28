// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { StoppedBy } from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { usePreview } from "@/lib/api/hooks/use-previews-orpc";
import { cn } from "@/lib/utils";

export const AUTHOR_LINK =
	"text-text-2 underline decoration-hairline underline-offset-[3px] hover:text-text-1 hover:decoration-current focus-visible:outline-1 focus-visible:outline-accent";

/** The app's page is hidden while its preview is off, so its name is no link then. */
export function AppName({ id, name }: { id: string; name: string }) {
	if (!usePreview("connected-apps")) return name;
	return (
		<Link
			to="/settings"
			search={{ tab: "apps", app: id }}
			className={cn(AUTHOR_LINK, "[overflow-wrap:anywhere]")}
			data-testid="transcript-app"
		>
			{name}
		</Link>
	);
}

/** What follows "stopped by": the thread as a link while it is there, an app as `AppName` draws it. */
export function Stopper({ by }: { by: StoppedBy }) {
	if (by.by === "app")
		return by.gone ? by.name : <AppName id={by.id} name={by.name} />;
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
