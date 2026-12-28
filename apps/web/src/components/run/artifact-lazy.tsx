// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Artifact } from "@prismalens/wire";
import type { ReactNode } from "react";
import { Problem } from "@/components/shared/State";
import { formatClock } from "@/lib/format-time";
import { lazyPart } from "@/lib/lazy";

// Drawing a page brings its sanitiser, so the code loads with the first page shown (#1101
// category 12). Each stand-in is as tall as the page, so nothing below it moves.
const NOT_LOADED = "Could not load this page.";

/** The card's own frame, header and the room the page takes. */
function CardStandIn({
	artifact,
	children,
}: {
	artifact: Artifact;
	children?: ReactNode;
}) {
	return (
		<li
			className="rounded-pool bg-surface-2 px-3 pt-2.5 pb-3"
			data-testid="artifact-card-loading"
		>
			<div className="flex flex-col gap-1.5">
				<span className="flex min-w-0 flex-col">
					<span className="truncate font-semibold">{artifact.title}</span>
					<span className="text-meta text-text-3">
						Published at {formatClock(artifact.at)}.
					</span>
				</span>
				<div className="h-80 w-full">{children}</div>
			</div>
		</li>
	);
}

export const ArtifactCard = lazyPart<{
	artifact: Artifact;
	onOpenBeside?: (opener: HTMLElement) => void;
}>(
	() => import("./ArtifactCard").then((m) => m.ArtifactCard),
	(p) => <CardStandIn artifact={p.artifact} />,
	{
		failed: (retry, p) => (
			<CardStandIn artifact={p.artifact}>
				<Problem text={NOT_LOADED} onRetry={retry} />
			</CardStandIn>
		),
	},
);

/** A step's page, in its own frame. */
export const DrawnPage = lazyPart<{ html: string; title: string }>(
	() => import("./ArtifactCard").then((m) => m.DrawnPage),
	<div className="h-72 w-full rounded-control bg-surface-2" />,
	{
		failed: (retry) => (
			<div className="h-72 w-full">
				<Problem text={NOT_LOADED} onRetry={retry} />
			</div>
		),
	},
);
