// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FileDiff, PanelRight } from "lucide-react";
import { type ReactNode, Suspense } from "react";
import { KitPopover } from "@/components/kit/Popover";
import { useNow } from "@/hooks/use-now";
import { useThreadLinks } from "@/lib/api/hooks/use-thread-tree-orpc";
import { useUsageLimits } from "@/lib/api/hooks/use-usage-orpc";
import { cn } from "@/lib/utils";
import { useBoxPrefs } from "./box-prefs";
import {
	contextTone,
	limitTone,
	liveWindows,
	prTone,
	warnings,
	worstTone,
} from "./box-readings";
import type { DetailsBoxProps } from "./DetailsBox";

/** The most pressing tone among the rows the box shows, while it waits behind its button. */
function useBoxTone(p: DetailsBoxProps) {
	const { shows } = useBoxPrefs();
	const links = useThreadLinks(p.threadId, p.live).data;
	const limits = useUsageLimits(!!p.agent && shows("limits")).data;
	const now = useNow(60_000) ?? Date.now();
	const { sandbox, tools } = warnings(p);
	return worstTone([
		p.failed && !p.context ? "danger" : undefined,
		...(shows("pr") ? (p.context?.pullRequests ?? []).map(prTone) : []),
		shows("context") && p.usage ? contextTone(p.usage, p.autoAt) : undefined,
		...(shows("limits")
			? liveWindows(limits, p.agent, now).map(limitTone)
			: []),
		shows("subagents") && links?.subagents?.some((s) => s.state === "failed")
			? "danger"
			: undefined,
		sandbox || tools ? "warn" : undefined,
	]);
}

const SAYS = {
	danger: "Details, something failed",
	warn: "Details, something needs attention",
} as const;

/** The box behind a header button, where it has no room beside the conversation. */
export function DetailsButton({
	box,
	phone,
	open,
	onOpenChange,
	children,
}: {
	box: DetailsBoxProps;
	phone: boolean;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The box itself. */
	children: ReactNode;
}) {
	const tone = useBoxTone(box);
	const label = tone ? SAYS[tone] : "Details";
	const repos = (box.context?.workspace?.repos ?? []).filter(
		(r) => r.additions !== null && r.deletions !== null,
	);
	const sum = (of: "additions" | "deletions") =>
		repos.reduce((n, r) => n + (r[of] ?? 0), 0);
	return (
		<KitPopover
			open={open}
			onOpenChange={onOpenChange}
			family={phone ? "panel" : "picker"}
			align="end"
			label="Details"
			hint={label}
			trigger={
				<button
					type="button"
					aria-label={label}
					className="relative flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-control px-1.5 font-mono text-mono text-text-2 tabular-nums outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-3 max-md:h-auto max-md:min-h-11"
					data-testid={phone ? "phone-facts" : "details-button"}
					data-tone={tone}
				>
					{phone ? (
						<FileDiff className="size-4 text-text-3" aria-hidden />
					) : (
						<PanelRight className="size-3.5" aria-hidden />
					)}
					{phone && repos.length > 0 && (
						<span className="max-[280px]:sr-only">
							<span className="text-ok">+{sum("additions")}</span>{" "}
							<span className="text-danger">−{sum("deletions")}</span>
						</span>
					)}
					{tone && (
						<span
							aria-hidden
							className={cn(
								"absolute top-1 right-0.5 size-1.5 rounded-full max-md:top-2",
								tone === "danger" ? "bg-danger" : "bg-warn",
							)}
						/>
					)}
				</button>
			}
		>
			<Suspense fallback={null}>{children}</Suspense>
		</KitPopover>
	);
}
