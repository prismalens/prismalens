// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PlanEntry } from "@prismalens/contracts";
import { Check, Circle, CircleDot } from "lucide-react";
import type { ReactNode } from "react";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { cn } from "@/lib/utils";

/** One titled section of a panel tab. */
export function PanelSection({
	id,
	title,
	aside,
	children,
}: {
	id: string;
	title: string;
	aside?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section
			id={`panel-section-${id}`}
			aria-label={title}
			className="flex flex-col gap-1.5"
			data-testid={`panel-section-${id}`}
		>
			<h3 className="flex items-baseline gap-2 px-2 text-meta font-medium text-text-2">
				<span className="flex-1" data-testid={`panel-section-${id}-title`}>
					{title}
				</span>
				{aside}
			</h3>
			{children}
		</section>
	);
}

const PLAN_ICON = {
	completed: Check,
	in_progress: CircleDot,
	pending: Circle,
} as const;

export function PlanSection({ plan }: { plan: PlanEntry[] }) {
	return (
		<ol
			className="m-0 flex list-none flex-col gap-0.5 p-0 px-2"
			data-testid="plan"
		>
			{plan.map((p, i) => {
				const Icon = PLAN_ICON[p.status];
				return (
					<li
						// Plan entries carry no id; their order is the agent's.
						// biome-ignore lint/suspicious/noArrayIndexKey: the agent's list order is the identity
						key={i}
						className="flex items-start gap-2"
						data-status={p.status}
					>
						<span className={cn(GLYPH_COL, "mt-0.5")}>
							<Icon
								className={cn(
									GLYPH,
									p.status === "completed" ? "text-ok" : "text-text-3",
								)}
								aria-hidden
							/>
						</span>
						<span
							className={cn(
								"min-w-0 flex-1",
								p.status === "completed" ? "text-text-3" : "text-text-1",
							)}
						>
							{p.content}
						</span>
					</li>
				);
			})}
		</ol>
	);
}
