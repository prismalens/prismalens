// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { automaticRunNotice, type HarnessId } from "@prismalens/config/harness";
import {
	customModelsOf,
	type FavouriteModel,
	type HarnessStatus,
} from "@prismalens/contracts";
import { RefreshCw, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { PickerOption, PickerRail } from "@/components/kit/Picker";
import { entryOf } from "@/components/kit/registry";
import {
	useCheckHarness,
	useHarnessSettings,
	useUpdateHarnessSettings,
} from "@/lib/api/hooks";
import { lazyPart } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import { AgentMark } from "./AgentMark";
import { AgentStateMark } from "./AgentStateMark";
import {
	agentCurrentModel,
	chipModel,
	defaultModel,
	knownChip,
	type LoginHarness,
	modelName,
	modelState,
	rememberChip,
	useAgentChoice,
	withoutProvider,
} from "./agent-choice";
import { agentNeeds } from "./agent-readiness";
import {
	favouritesFirst,
	filterModels,
	isFoldedId,
	needsModelList,
	pickerModels,
	providerOf,
	starredOf,
} from "./model-list";

/** Adding an agent loads its dialog's code on demand (#1101 category 12). */
const AddAgentDialog = lazyPart(() =>
	import("@/components/settings/AddAgentDialog").then((m) => m.AddAgentDialog),
);

interface ModelRow {
	harness: HarnessStatus;
	model: string;
	name: string;
	warn?: string;
	legacy?: boolean;
	provider?: string;
	favourite?: boolean;
}

const pickId = (h: HarnessStatus, model: string) => `${h.id}::${model}`;

/** The name the person gave a custom model; undefined when they gave none. */
function customName(
	prefs: ReturnType<typeof useAgentChoice>,
	agentId: string,
	model: string,
): string | undefined {
	return customModelsOf(prefs.customModels[agentId as HarnessId]).find(
		(m) => m.id === model,
	)?.name;
}

/** Match the first listing used by the chip, including its training disclosure. */
function firstById<T extends { id: string }>(models: readonly T[]) {
	const first = new Map<string, T>();
	for (const model of models) {
		if (!first.has(model.id)) first.set(model.id, model);
	}
	return first;
}

/** One agent's models as its list orders them, with the stored and served ones it may not list. */
function agentRows(
	agent: HarnessStatus,
	prefs: ReturnType<typeof useAgentChoice>,
	chosen: string,
	favourites: readonly FavouriteModel[],
): ModelRow[] {
	const id = agent.id as HarnessId;
	const custom = customModelsOf(prefs.customModels[id]);
	const customById = firstById(custom);
	const entries = firstById(agent.models.entries);
	const row = (m: string, extra: Partial<ModelRow> = {}): ModelRow => {
		const entry = entries.get(m);
		return {
			harness: agent,
			model: m,
			name:
				customById.get(m)?.name ??
				(entry
					? withoutProvider(entry.name ?? m, m)
					: (modelName(agent, m) ?? m)),
			provider: providerOf(agent.id, m),
			...(entry?.status === "legacy" ? { legacy: true } : {}),
			// A free tier that trains on what it is sent says so on its row.
			...(entry?.training ? { warn: "Trains on your prompts" } : {}),
			...extra,
		};
	};
	const stored = prefs.models[id];
	// A starred id the agent doesn't list or can't take; unstarring it clears it (#907).
	const unknown =
		stored &&
		!entries.has(stored) &&
		!customById.has(stored) &&
		!isFoldedId(agent, stored)
			? [
					row(stored, {
						warn:
							agent.modelVia === "unsupported"
								? `${agent.label} picks its own model`
								: `Not confirmed for ${agent.label}`,
					}),
				]
			: [];
	if (modelState(agent) !== "list") return unknown;
	const ids = pickerModels(agent, {
		custom,
		order: prefs.modelOrder[id],
		hidden: prefs.hiddenModels[id],
		favourites: starredOf(prefs.harnesses, prefs.models),
		chosen,
	});
	const current = agentCurrentModel(agent);
	const runsNow =
		current?.id && !stored && !ids.includes(current.id)
			? [row(current.id)]
			: [];
	// The person's favourites lead the agent's rows, in a group of their own (#1180).
	const rows = favouritesFirst([...new Set(ids)], favourites, agent.id).map(
		(m) => row(m.id, m.favourite ? { favourite: true } : {}),
	);
	return [...unknown, ...runsNow, ...rows];
}

const STARRED = "starred";
const NO_FAVOURITES: readonly FavouriteModel[] = [];

export interface ModelRailProps {
	/** An agent that only answers a person lists no model here. */
	scheduled?: boolean;
	harness: LoginHarness | undefined;
	model: string;
	/** Named while the agent list loads: a thread's recorded agent and model, or the default's last name. */
	known?: { agent: string; model?: string | null } | "default";
	onPick: (harness: HarnessStatus, model: string) => void;
	/** What the control reads while no model is picked, such as "Smallest". */
	emptyName?: string;
}

/**
 * The agent and model list (#673 w7): a rail of Starred, each agent that can run and Add
 * agent; beside it the shown tile's models under their providers, a star on each row.
 */
export function useModelRail({
	harness,
	model,
	onPick,
	emptyName,
	known,
	scheduled,
}: ModelRailProps) {
	const prefs = useAgentChoice();
	const favourites = useHarnessSettings().data?.favourites ?? NO_FAVOURITES;
	const update = useUpdateHarnessSettings();
	const check = useCheckHarness();
	const [adding, setAdding] = useState(false);
	const addAgent = entryOf("app.add-agent", {
		facts: { is: { addAgent: true } },
		addAgent: () => setAdding(true),
	});
	const [tile, setTile] = useState<string>(harness?.id ?? STARRED);
	// Held while the list is open: a pick of another agent must not move the rail under the pointer.
	const { harnesses, models, isLoading } = prefs;
	// The rows rebuild only when what they show changes: every agent's models, with marks,
	// took over 100 ms on a slowed CPU at each data arrival (#1101 cat 1.8).
	const { onList, options, shownId, unavailable, search } = useMemo(() => {
		// Only agents that can run, plus the one this box is on, so a choice never vanishes (#907); never an Off one (#1171).
		// PRISMALENS_HARNESS decides the agent here; the server refuses any other.
		const pin =
			prefs.selection?.pinnedBy === "env" ? prefs.selection.harness : null;
		const onList = harnesses
			.map((h) => (harness?.agentInstance && h.id === harness.id ? harness : h))
			.filter((h) => (pin ? h.id === pin : true))
			.filter(
				(h) =>
					!h.replacementNotice &&
					(!h.off || h.id === pin) &&
					(h.runnable || h.id === harness?.id),
			);
		const isStarred = (h: HarnessStatus, id: string) =>
			models[h.id as HarnessId] === id;
		const toggleStar = (r: ModelRow) =>
			update.mutate({
				models: {
					[r.harness.id]: isStarred(r.harness, r.model) ? null : r.model,
				},
			});
		const star = (r: ModelRow) => (
			<button
				type="button"
				aria-label={
					isStarred(r.harness, r.model) ? `Unstar ${r.name}` : `Star ${r.name}`
				}
				aria-pressed={isStarred(r.harness, r.model)}
				onPointerDown={(e) => {
					e.preventDefault();
					e.stopPropagation();
					toggleStar(r);
				}}
				onKeyDown={(e) => {
					// cmdk takes Enter for the row it has selected; on a focused star it stars (#1154).
					if (e.key !== "Enter" && e.key !== " ") return;
					e.preventDefault();
					e.stopPropagation();
					toggleStar(r);
				}}
				onClick={(e) => {
					// cmdk selects the row on click; the star must not.
					e.preventDefault();
					e.stopPropagation();
				}}
				className="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 hover:bg-surface-4 hover:text-text-1"
				data-testid="model-star"
			>
				<Star
					className={cn(
						"size-3.5",
						isStarred(r.harness, r.model) && "fill-current text-text-1",
					)}
				/>
			</button>
		);
		const option = (r: ModelRow, group: string): PickerOption => ({
			id: pickId(r.harness, r.model),
			name: r.name,
			group,
			mark: <AgentMark id={r.harness.id} className="size-3.5" />,
			...(r.warn ? { warn: true, description: r.warn } : {}),
			...(r.legacy && !r.warn ? { description: "Legacy" } : {}),
			trailing: star(r),
			testId: "model-option",
		});
		const allowed = (h: HarnessStatus) =>
			!(scheduled && automaticRunNotice(h.id as HarnessId));
		const rowsFor = (h: HarnessStatus) =>
			agentRows(
				h,
				prefs,
				harness?.id === h.id ? model : (models[h.id as HarnessId] ?? ""),
				favourites,
			);
		const search = () => {
			const rows = onList.filter(allowed).flatMap((h) => {
				if (modelState(h) !== "list") return [];
				const hidden = new Set(prefs.hiddenModels[h.id as HarnessId]);
				return rowsFor(h)
					.filter((r) => !hidden.has(r.model))
					.map((row) => ({
						row,
						id: row.model,
						name: row.name,
						provider: row.provider ?? "",
						agent: h.label,
					}));
			});
			return (query: string) =>
				filterModels(rows, query).map(({ row, agent }) => option(row, agent));
		};
		const starredRows = starredOf(harnesses, models).flatMap((f) => {
			const h = onList.find((x) => x.id === f.harness);
			return h && allowed(h)
				? [
						option(
							{
								harness: h,
								model: f.model,
								name:
									customName(prefs, h.id, f.model) ??
									modelName(h, f.model) ??
									f.model,
							},
							"",
						),
					]
				: [];
		});
		// The box's agent may be off the rail (turned off, uninstalled): the first agent shows.
		const shown =
			tile === STARRED
				? undefined
				: (onList.find((h) => h.id === tile) ?? onList[0]);
		const unavailable =
			scheduled && shown
				? automaticRunNotice(shown.id as HarnessId)
				: undefined;
		const options: PickerOption[] = unavailable
			? []
			: !shown
				? starredRows
				: ((h: LoginHarness): PickerOption[] => {
						const state = modelState(h);
						if (state === "pending" || (state === "list" && needsModelList(h)))
							return [
								...(state === "list" ? rowsFor(h) : []).map((r) =>
									option(r, r.provider ?? h.label),
								),
								{
									id: `check::${h.id}`,
									name: check.isPending ? "Checking" : "List its models",
									icon: RefreshCw,
									run: () =>
										check.mutate({
											id: h.id as HarnessId,
											...(h.agentInstance
												? { agentInstance: h.agentInstance }
												: {}),
										}),
									testId: "model-pending",
								},
							];
						if (state === "own")
							return [
								{
									id: pickId(h, ""),
									name: "Its own model",
									mark: <AgentMark id={h.id} className="size-3.5" />,
								},
							];
						// Under the shown agent, rows sit under who serves them (#673 w7).
						return rowsFor(h).map((r) =>
							option(r, r.favourite ? "Favourites" : (r.provider ?? h.label)),
						);
					})(shown);
		return {
			onList,
			options,
			search,
			unavailable,
			shownId: shown?.id ?? STARRED,
		};
	}, [
		scheduled,
		prefs,
		harness,
		model,
		check.isPending,
		check.mutate,
		update.mutate,
		models,
		harnesses,
		tile,
		favourites,
	]);
	// With none picked, the row ticked is the one the chip names: what the agent runs, else its first (#907).
	const current =
		harness &&
		(model && !isFoldedId(harness, model)
			? model
			: (defaultModel(harness, models[harness.id as HarnessId])?.id ?? model));
	const own =
		harness && current && harness.modelVia !== "unsupported"
			? customName(prefs, harness.id, current)
			: undefined;
	const shown =
		!model && emptyName ? emptyName : (own ?? chipModel(harness, model));
	const early =
		isLoading && !harness?.agentInstance
			? knownChip(known === "default" ? null : known)
			: null;
	const asDefault = known === "default";
	const agentId = harness?.id;
	useEffect(() => {
		if (!isLoading && agentId && !emptyName && !harness?.agentInstance)
			rememberChip(agentId, model, shown, asDefault);
	}, [
		isLoading,
		agentId,
		model,
		shown,
		emptyName,
		asDefault,
		harness?.agentInstance,
	]);
	const markId = harness?.id ?? early?.agent;
	const rail: PickerRail = {
		label: "Agents",
		search,
		value: shownId,
		onChange: setTile,
		items: [
			{
				id: STARRED,
				name: "Starred",
				icon: Star,
				testId: "rail-starred",
			},
			...onList.map((h) => {
				const needs = agentNeeds(
					h,
					h.id === harness?.id ? model : models[h.id as HarnessId],
				);
				return {
					id: h.id,
					name: needs ? `${h.label}: ${needs.word}` : h.label,
					mark: (
						<AgentStateMark agent={h.id} state={needs?.state} size="rail" />
					),
					testId: `rail-${h.id}`,
				};
			}),
			...(addAgent
				? [
						{
							id: addAgent.id,
							name: addAgent.label,
							icon: addAgent.icon,
							run: addAgent.onSelect,
							testId: `rail-${addAgent.id}`,
						},
					]
				: []),
		],
	};
	return {
		options,
		rail,
		/** Back to the box's own agent; call as the list opens. The rail's order never changes. */
		reset: () => {
			setTile(harness?.id ?? STARRED);
		},
		emptyText: unavailable
			? "Interactive use only"
			: shownId === STARRED
				? "No starred models"
				: "No match",
		value: harness ? pickId(harness, current ?? "") : "",
		pick: (id: string) => {
			const [hid, ...rest] = id.split("::");
			const h = onList.find((x) => x.id === hid);
			if (h) onPick(h, rest.join("::"));
		},
		name: isLoading ? (early?.name ?? "…") : shown,
		agent: markId,
		/** The agent the model runs on, where the name alone doesn't say it. */
		via:
			harness && !isLoading && modelState(harness) !== "own"
				? harness.label
				: undefined,
		isLoading,
		dialog: adding && <AddAgentDialog open onOpenChange={setAdding} />,
	};
}
