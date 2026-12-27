// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageBucket, UsageModel, UsageSummary } from "@prismalens/wire";
import { CircleSlash } from "lucide-react";
import { useState } from "react";
import { fact } from "@/components/kit/fact";
import { Hint } from "@/components/shared/Hint";
import { Segmented } from "@/components/shared/Segmented";
import { Empty } from "@/components/shared/State";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { formatDate } from "@/lib/format-time";
import { ModelCard } from "./ModelCard";
import { UsageChart, type UsageMeasure } from "./UsageChart";
import {
	agentName,
	bucketLabel,
	countOf,
	formatCost,
	formatShare,
	formatTokens,
	modelName,
	share,
} from "./usage-math";

type Breakdown = "model" | "day";
const rowKey = (m: UsageModel) => JSON.stringify([m.agent, m.model]);
const ESTIMATE = "Estimate, from what the agents reported";
const listPrices = (from: string | undefined) =>
	`Estimated at list prices${from ? ` from ${formatDate(from)}` : ""}, not a bill`;

function Headline({
	summary,
	measure,
}: {
	summary: UsageSummary;
	measure: UsageMeasure;
}) {
	const { totals } = summary;
	// With no reported cost the estimate is the figure, and its label stays beside it.
	const estimateOnly =
		totals.cost.amount === null && totals.cost.estimate !== null;
	const cost = estimateOnly ? totals.cost.estimate : totals.cost.amount;
	const value =
		measure === "tokens"
			? formatTokens(totals.tokens.total)
			: formatCost(cost, totals.cost.currency);
	const costHint = estimateOnly ? listPrices(summary.pricesFrom) : ESTIMATE;
	const unpriced = totals.cost.unpricedTurns;
	const estimate = measure === "cost" && totals.cost.estimate !== null && (
		<Hint label={listPrices(summary.pricesFrom)}>
			<span
				className="text-body text-text-2 tabular-nums"
				data-testid="usage-api-estimate"
				{...fact("cost")}
			>
				{estimateOnly
					? "API estimate"
					: `≈ ${formatCost(totals.cost.estimate, totals.cost.currency)} API estimate`}
			</span>
		</Hint>
	);
	return (
		<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
			<Hint label={measure === "cost" ? costHint : "Tokens in range"}>
				<span
					className="text-display text-text-1 tabular-nums"
					data-testid="usage-headline"
					{...fact(measure === "cost" ? "cost" : "usage")}
				>
					{measure === "cost" && cost !== null ? "≈ " : ""}
					{value}
				</span>
			</Hint>
			{estimateOnly && estimate}
			<span className="text-body text-text-2">
				{measure === "tokens" ? "tokens · " : ""}
				{countOf(summary.threads, "thread")}
			</span>
			{!estimateOnly && estimate}
			{measure === "cost" && unpriced > 0 && (
				<Hint
					label={
						totals.cost.amount === null
							? "No turn reported a cost"
							: "The total leaves these turns out"
					}
				>
					<span
						className="inline-flex items-center gap-1 text-meta text-text-2"
						data-testid="usage-unpriced"
					>
						<CircleSlash aria-hidden className="size-3.5 text-text-3" />
						{countOf(unpriced, "turn")} unpriced
					</span>
				</Hint>
			)}
		</div>
	);
}

function TokenCells({
	bucket,
	whole,
	measure,
	pricesFrom,
}: {
	bucket: UsageBucket;
	whole: UsageBucket;
	measure: UsageMeasure;
	pricesFrom: string | undefined;
}) {
	const part =
		measure === "tokens"
			? share(bucket.tokens.total, whole.tokens.total)
			: share(bucket.cost.amount ?? 0, whole.cost.amount ?? 0);
	const num = "text-right tabular-nums";
	return (
		<>
			{measure === "tokens" && (
				<>
					<TableCell className={num}>
						{formatTokens(bucket.tokens.input)}
					</TableCell>
					<TableCell className={num}>
						{formatTokens(bucket.tokens.output)}
					</TableCell>
					<TableCell className={num}>
						{formatTokens(bucket.tokens.cacheRead)}
					</TableCell>
					<TableCell className={num}>
						{formatTokens(bucket.tokens.cacheWrite)}
					</TableCell>
				</>
			)}
			<TableCell className={num}>{formatTokens(bucket.tokens.total)}</TableCell>
			<TableCell className={num}>{formatShare(part)}</TableCell>
			<TableCell className={num} {...fact("cost")}>
				{bucket.cost.amount === null && bucket.cost.estimate !== null ? (
					<Hint label={listPrices(pricesFrom)}>
						<span data-testid="usage-row-estimate">
							{`≈ ${formatCost(bucket.cost.estimate, bucket.cost.currency)}`}
						</span>
					</Hint>
				) : (
					formatCost(bucket.cost.amount, bucket.cost.currency)
				)}
			</TableCell>
		</>
	);
}

function BreakdownTable({
	summary,
	measure,
	by,
	onOpenModel,
}: {
	summary: UsageSummary;
	measure: UsageMeasure;
	by: Breakdown;
	onOpenModel: (model: UsageModel) => void;
}) {
	const head = "text-right";
	const days = summary.days.filter((d) => d.turns > 0).reverse();
	return (
		<Table data-testid={`usage-breakdown-${by}`}>
			<TableHeader>
				<TableRow>
					<TableHead>
						{by === "model"
							? "Model"
							: summary.step === "hour"
								? "Hour"
								: "Day"}
					</TableHead>
					{measure === "tokens" && (
						<>
							<TableHead className={head}>Input</TableHead>
							<TableHead className={head}>Output</TableHead>
							<TableHead className={head}>Cache read</TableHead>
							<TableHead className={head}>Cache write</TableHead>
						</>
					)}
					<TableHead className={head}>Tokens</TableHead>
					<TableHead className={head}>Share</TableHead>
					<TableHead className={head}>Cost, estimate</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{by === "model"
					? summary.models.map((m) => (
							<TableRow key={`${m.agent ?? ""}:${modelName(m.model)}`}>
								<TableCell>
									<button
										type="button"
										className="flex min-h-11 min-w-0 flex-col items-start justify-center text-left"
										onClick={() => onOpenModel(m)}
										data-testid="usage-model-row"
									>
										<span
											className="font-medium text-text-1 underline-offset-2 hover:underline"
											{...fact("model")}
										>
											{modelName(m.model)}
										</span>
										{m.agent && (
											<span
												className="text-meta text-text-3"
												{...fact("agent")}
											>
												{agentName(m.agent)}
											</span>
										)}
									</button>
								</TableCell>
								<TokenCells
									bucket={m}
									whole={summary.totals}
									measure={measure}
									pricesFrom={summary.pricesFrom}
								/>
							</TableRow>
						))
					: days.map((d) => (
							<TableRow key={d.day}>
								<TableCell className="h-11 whitespace-nowrap">
									{bucketLabel(d.day, summary.step)}
								</TableCell>
								<TokenCells
									bucket={d}
									whole={summary.totals}
									measure={measure}
									pricesFrom={summary.pricesFrom}
								/>
							</TableRow>
						))}
			</TableBody>
		</Table>
	);
}

/** The Tokens or Cost tab for one summary: headline, chart, breakdown and a model's card. */
export function UsageReport({
	summary,
	measure,
}: {
	summary: UsageSummary;
	measure: UsageMeasure;
}) {
	const [by, setBy] = useState<Breakdown>("model");
	// The row's key, so the card reads the newest summary's figures.
	const [openKey, setOpenKey] = useState<string | null>(null);
	const open = summary.models.find((m) => rowKey(m) === openKey) ?? null;
	if (summary.totals.turns === 0)
		return (
			<div className="grid gap-2" data-testid="usage-empty">
				<Empty text="No usage in this range." />
			</div>
		);
	return (
		<div className="grid min-w-0 gap-5" data-testid={`usage-${measure}`}>
			<Headline summary={summary} measure={measure} />
			<UsageChart
				days={summary.days}
				step={summary.step}
				measure={measure}
				label={
					measure === "tokens"
						? `Tokens per ${summary.step}`
						: `Estimated cost per ${summary.step}`
				}
			/>
			<section className="grid min-w-0 gap-2">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h3 className="text-body font-medium text-text-2">Breakdown</h3>
					<Segmented
						label="Break down by"
						value={by}
						onChange={setBy}
						options={[
							{ value: "model", label: "Model" },
							{ value: "day", label: summary.step === "hour" ? "Hour" : "Day" },
						]}
						className="max-sm:[&_button]:h-10"
						testId="usage-breakdown-by"
					/>
				</div>
				<BreakdownTable
					summary={summary}
					measure={measure}
					by={by}
					onOpenModel={(m) => setOpenKey(rowKey(m))}
				/>
			</section>
			<ModelCard
				model={open}
				step={summary.step}
				onClose={() => setOpenKey(null)}
			/>
		</div>
	);
}

export function UsageTokens({ summary }: { summary: UsageSummary }) {
	return <UsageReport summary={summary} measure="tokens" />;
}

export function UsageCost({ summary }: { summary: UsageSummary }) {
	return <UsageReport summary={summary} measure="cost" />;
}
