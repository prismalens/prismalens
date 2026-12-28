// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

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
