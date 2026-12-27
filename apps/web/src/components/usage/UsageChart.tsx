// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageDay } from "@prismalens/wire";
import { useId } from "react";
import {
	Bar,
	BarChart,
	BarStack,
	CartesianGrid,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { fact } from "@/components/kit/fact";
import { cn } from "@/lib/utils";
import {
	bucketLabel,
	formatCost,
	formatCostTotal,
	formatEstimate,
	formatTokens,
} from "./usage-math";

export type UsageMeasure = "tokens" | "cost";

interface Point {
	key: string;
	label: string;
	/** Tokens, or what the agents reported as cost. */
	value: number;
	estimate: number;
	/** The day's combined cost, where two sources make it up. */
	total?: string;
	lines: { text: string; of?: CostSource }[];
}

export type CostSource = "reported" | "estimated";

/** The key of a cost's two sources, filled as their bars are. */
export function CostSwatch({ of }: { of: CostSource }) {
	return (
		<span
			aria-hidden
			data-cost-source={of}
			className={cn(
				"size-2.5 shrink-0 self-center rounded-[2px]",
				of === "reported"
					? "bg-accent"
					: "bg-[repeating-linear-gradient(135deg,var(--accent)_0_1.25px,var(--accent-tint)_1.25px_3px)]",
			)}
		/>
	);
}

function costLines({ turns, cost }: UsageDay): Point["lines"] {
	if (turns === 0) return [{ text: "Nothing reported" }];
	const lines: Point["lines"] = [];
	if (cost.amount !== null)
		lines.push({
			text: `${formatCost(cost.amount, cost.currency)} reported`,
			of: "reported",
		});
	if (cost.estimate !== null)
		lines.push({
			text: `${formatEstimate(cost.estimate, cost.currency)} API estimate`,
			of: "estimated",
		});
	return lines.length > 0 ? lines : [{ text: formatCost(null) }];
}

const TICK = { fill: "var(--text-3)", fontSize: 12 };

/** Bars over the range's days (hours for 24h): tokens, or reported cost with the estimate stacked on it. */
export function UsageChart({
	days,
	step,
	measure,
	height = 160,
	label,
}: {
	days: UsageDay[];
	step: "hour" | "day";
	measure: UsageMeasure;
	height?: number;
	label: string;
}) {
	const hatch = useId();
	const points: Point[] = days.map((d) => ({
		key: d.day,
		label: bucketLabel(d.day, step),
		value: measure === "tokens" ? d.tokens.total : (d.cost.amount ?? 0),
		estimate: measure === "tokens" ? 0 : (d.cost.estimate ?? 0),
		lines:
			measure === "tokens"
				? [{ text: `${formatTokens(d.tokens.total)} tokens` }]
				: costLines(d),
		total:
			measure === "cost" && d.cost.amount !== null && d.cost.estimate !== null
				? formatCostTotal(d.cost)
				: undefined,
	}));
	const currency = days[0]?.cost.currency ?? "USD";
	return (
		<figure aria-label={label} className="min-w-0" style={{ height }}>
			<ResponsiveContainer width="100%" height="100%">
				<BarChart
					data={points}
					margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
					barCategoryGap={2}
				>
					<defs>
						<pattern
							id={hatch}
							width={5}
							height={5}
							patternUnits="userSpaceOnUse"
							patternTransform="rotate(45)"
						>
							<rect width={5} height={5} fill="var(--accent-tint)" />
							<rect width={2} height={5} fill="var(--accent)" />
						</pattern>
					</defs>
					<CartesianGrid vertical={false} stroke="var(--hairline)" />
					<XAxis
						dataKey="label"
						tick={TICK}
						tickLine={false}
						axisLine={false}
						interval="preserveStartEnd"
						minTickGap={16}
					/>
					<YAxis
						tick={TICK}
						tickLine={false}
						axisLine={false}
						width={48}
						allowDecimals={measure === "cost"}
						tickFormatter={(v: number) =>
							measure === "tokens" ? formatTokens(v) : formatCost(v, currency)
						}
					/>
					<Tooltip
						cursor={{ fill: "var(--surface-3)", stroke: "none" }}
						isAnimationActive={false}
						content={({ active, payload }) => {
							const p = payload?.[0]?.payload as Point | undefined;
							if (!active || !p) return null;
							return (
								<div className="floating rounded-control px-2.5 py-1.5 text-meta">
									<div className="flex justify-between gap-4 text-text-2">
										{p.label}
										{p.total && (
											<span
												className="font-medium text-text-1 tabular-nums"
												{...fact("cost")}
											>
												{p.total}
											</span>
										)}
									</div>
									{p.lines.map((l) => (
										<div
											key={l.text}
											className="flex items-center gap-1.5 font-medium text-text-1 tabular-nums"
											{...fact(measure === "cost" ? "cost" : "usage")}
										>
											{l.of && <CostSwatch of={l.of} />}
											{l.text}
										</div>
									))}
								</div>
							);
						}}
					/>
					<BarStack radius={[4, 4, 0, 0]}>
						<Bar
							dataKey="value"
							fill="var(--accent)"
							maxBarSize={24}
							isAnimationActive={false}
						/>
						<Bar
							dataKey="estimate"
							fill={`url(#${hatch})`}
							maxBarSize={24}
							isAnimationActive={false}
						/>
					</BarStack>
				</BarChart>
			</ResponsiveContainer>
		</figure>
	);
}
