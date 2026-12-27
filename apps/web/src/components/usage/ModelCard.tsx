// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageModel } from "@prismalens/wire";
import { useState } from "react";
import { type FactId, fact } from "@/components/kit/fact";
import { Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { PriceForm, SaveFailed, useAddPrice } from "./PriceOverrides";
import {
	type CostSource,
	CostSwatch,
	UsageChart,
	type UsageMeasure,
} from "./UsageChart";
import {
	agentName,
	cacheHitRate,
	costlessTurns,
	costPerMillion,
	costTotal,
	countOf,
	formatCost,
	formatEstimate,
	formatShare,
	formatTokens,
	modelName,
} from "./usage-math";

function Fact({
	label,
	value,
	id,
	of,
}: {
	label: string;
	value: string;
	id?: FactId;
	of?: CostSource;
}) {
	return (
		<div className="flex min-w-0 items-baseline justify-between gap-3 py-2 relative after:absolute after:inset-x-0 after:top-0 after:h-px after:bg-hairline first:after:hidden">
			<dt className="flex items-center gap-1.5 text-body text-text-2">
				{of && <CostSwatch of={of} />}
				{label}
			</dt>
			<dd
				className="text-body font-medium text-text-1 tabular-nums"
				{...fact(id)}
			>
				{value}
			</dd>
		</div>
	);
}

/** The card's contents, without the dialog, so the design gallery can show it in place. */
export function ModelCardBody({
	model,
	step,
	measure = "tokens",
}: {
	model: UsageModel;
	step: "hour" | "day";
	/** The tab it opened from; a model with no cost at all charts its tokens. */
	measure?: UsageMeasure;
}) {
	const { tokens, cost } = model;
	const hit = cacheHitRate(tokens);
	const costless = costlessTurns(cost);
	const charted = costTotal(cost) === null ? "tokens" : measure;
	const perMillion = costPerMillion(costTotal(cost), tokens.total);
	return (
		<div className="grid min-w-0 gap-4" data-testid="usage-model-card">
			<dl>
				{(cost.amount !== null || cost.estimate === null) && (
					<Fact
						id="cost"
						label={cost.amount === null ? "Cost" : "Reported cost"}
						of={cost.amount === null ? undefined : "reported"}
						value={formatCost(cost.amount, cost.currency)}
					/>
				)}
				{cost.estimate !== null && (
					<Fact
						id="cost"
						label="API estimate"
						of="estimated"
						value={formatEstimate(cost.estimate, cost.currency)}
					/>
				)}
				<Fact
					id="cost"
					label="Per million tokens"
					value={
						perMillion === null
							? "Unpriced"
							: cost.estimate === null
								? formatCost(perMillion, cost.currency)
								: formatEstimate(perMillion, cost.currency)
					}
				/>
				<Fact
					label="Cache hit rate"
					value={hit === null ? "No cache reads reported" : formatShare(hit)}
				/>
				<Fact label="Input" value={formatTokens(tokens.input)} />
				<Fact label="Output" value={formatTokens(tokens.output)} />
				<Fact label="Cache read" value={formatTokens(tokens.cacheRead)} />
				<Fact label="Cache write" value={formatTokens(tokens.cacheWrite)} />
				<Fact label="Total tokens" value={formatTokens(tokens.total)} />
			</dl>
			{costless > 0 && costTotal(cost) !== null && (
				<p className="text-meta text-text-3">
					{countOf(costless, "turn")} unpriced, left out of the cost.
				</p>
			)}
			{cost.unpricedTurns > 0 && model.agent && (
				<SetPrice
					agent={model.agent}
					model={model.model}
					offer={cost.estimatedTurns > 0 ? "Change price" : "Set a price"}
				/>
			)}
			<UsageChart
				days={model.days}
				step={step}
				measure={charted}
				height={120}
				label={`${charted === "cost" ? "Cost" : "Tokens"} over time for ${modelName(model.model)}`}
			/>
		</div>
	);
}

/** An unpriced model's offer of a price, prefilled with its agent and model (#1180). */
function SetPrice({
	agent,
	model,
	offer,
}: {
	agent: string;
	model: string;
	offer: string;
}) {
	const [open, setOpen] = useState(false);
	const { add, blocked, failed, saveError, retry } = useAddPrice();
	if (!open)
		return (
			<Button
				variant="secondary"
				className="justify-self-start"
				onClick={() => setOpen(true)}
				data-testid="price-offer"
			>
				{offer}
			</Button>
		);
	return (
		<div className="grid min-w-0">
			{failed && <Problem text="Your prices did not load." onRetry={retry} />}
			{saveError && <SaveFailed error={saveError} />}
			<PriceForm
				agents={[agent]}
				initial={{ agent, model: model === "unknown" ? "" : model }}
				saving={blocked}
				onSave={(p) => add(p, () => setOpen(false))}
				onCancel={() => setOpen(false)}
			/>
		</div>
	);
}

/** A model's card: cost, tokens by type, cache hit rate and its own chart. */
export function ModelCard({
	model,
	step,
	measure,
	onClose,
}: {
	model: UsageModel | null;
	step: "hour" | "day";
	measure: UsageMeasure;
	onClose: () => void;
}) {
	return (
		<Dialog open={model !== null} onOpenChange={(open) => !open && onClose()}>
			<DialogContent size="md">
				{model && (
					<>
						<DialogHeader>
							<DialogTitle className="break-all" {...fact("model")}>
								{modelName(model.model)}
							</DialogTitle>
							<DialogDescription>
								{model.agent ? (
									<>
										<span {...fact("agent")}>{agentName(model.agent)}</span>,{" "}
									</>
								) : (
									""
								)}
								{countOf(model.turns, "turn")}.
							</DialogDescription>
						</DialogHeader>
						<ModelCardBody model={model} step={step} measure={measure} />
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}
