// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What every place that shows a connected app draws of it. */
import type { ToolClient, ToolClientKind } from "@prismalens/contracts";
import { Plug } from "lucide-react";
import { AgentMark } from "@/components/agent/AgentMark";
import { Time } from "@/components/kit/Time";
import { cn } from "@/lib/utils";

export function AppMark({
	kind,
	className,
}: {
	kind: ToolClientKind;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"inline-flex size-8 shrink-0 items-center justify-center rounded-pool bg-surface-3",
				className,
			)}
		>
			{kind === "other" ? (
				<Plug aria-hidden className="size-[18px] text-text-2" />
			) : (
				<AgentMark id={kind} className="size-[18px]" />
			)}
		</span>
	);
}

/** What an app is doing: turns that run now, else when it last asked for something. */
export function AppUse({ app, now }: { app: ToolClient; now: number | null }) {
	if (app.running > 0)
		return (
			<span className="font-medium text-live tabular-nums">
				{app.running} running
			</span>
		);
	return app.lastUsedAt ? (
		<Time at={app.lastUsedAt} now={now} prefix="Used" past ago />
	) : (
		<>Not used yet</>
	);
}
