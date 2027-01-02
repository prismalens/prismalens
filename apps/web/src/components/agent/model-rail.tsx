// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import type { FavouriteModel, HarnessStatus } from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import { RefreshCw, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { PickerOption, PickerRail } from "@/components/kit/Picker";
import { entryOf } from "@/lib/actions/registry";
import {
	useCheckHarness,
	useHarnessSettings,
	useUpdateHarnessSettings,
} from "@/lib/api/hooks";
import { getErrorMessage } from "@/lib/get-error-message";
import { lazyPart } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import { AgentMark } from "./AgentMark";
import { AgentStateMark } from "./AgentStateMark";
import {
	defaultModel,
	knownChip,
	type LoginHarness,
	modelState,
	rememberChip,
	unreadyReason,
	useAgentChoice,
} from "./agent-choice";
import { agentNeeds } from "./agent-readiness";
import {
	filterModels,
	isFoldedId,
	needsModelList,
	starredOf,
} from "./model-list";
import { agentRows, type ModelRow, shownName, starredName } from "./model-rows";

/** Adding an agent loads its dialog's code on demand (#1101 category 12). */
const AddAgentDialog = lazyPart(() =>
	import("@/components/settings/AddAgentDialog").then((m) => m.AddAgentDialog),
);

const pickId = (h: HarnessStatus, model: string) => `${h.id}::${model}`;

const STARRED = "starred";
const NO_FAVOURITES: readonly FavouriteModel[] = [];

export interface ModelRailProps {
	harness: LoginHarness | undefined;
	model: string;
	/** Named while the agent list loads: a thread's recorded agent and model, or the default's last name. */
	known?: { agent: string; model?: string | null } | "default";
	/** What each agent last ran in this thread: its models open on that one. */
	usedBefore?: readonly {
		harness: string;
		agentInstance?: string | null;
		model: string | null;
	}[];
	onPick: (harness: HarnessStatus, model: string) => void;
	/** What the control reads while no model is picked, such as "None". No row is ticked then. */
	emptyName?: string;
}

/** The model an agent's own login last ran in this thread. */
const lastRan = (usedBefore: ModelRailProps["usedBefore"], id: string) =>
	usedBefore?.find((u) => u.harness === id && !u.agentInstance)?.model;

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
	usedBefore,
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
	const { onList, options, shownId, search } = useMemo(() => {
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
					// the list takes Enter for the highlighted row; on a focused star it stars (#1154).
					if (e.key !== "Enter" && e.key !== " ") return;
					e.preventDefault();
					e.stopPropagation();
					toggleStar(r);
				}}
				onClick={(e) => {
					// the list picks the row on click; the star must not.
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
			mark: <AgentMark id={r.harness.id} size="row" />,
			...(r.warn ? { warn: true, description: r.warn } : {}),
			...(r.legacy && !r.warn ? { description: "Legacy" } : {}),
			trailing: star(r),
			testId: "model-option",
		});
		const rowsFor = (h: HarnessStatus) =>
			agentRows(
				h,
				prefs,
				harness?.id === h.id
					? model
					: (lastRan(usedBefore, h.id) ?? models[h.id as HarnessId] ?? ""),
				favourites,
			);
		const search = () => {
			const rows = onList.flatMap((h) => {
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
			return h
				? [
						option(
							{
								harness: h,
								model: f.model,
								name: starredName(prefs, h, f.model),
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
		// A check that could not run, or an agent that answered it with no list.
		const listFailed = (h: LoginHarness): string | null => {
			const asked = check.variables;
			if (
				check.isError &&
				asked?.id === h.id &&
				(asked.agentInstance ?? undefined) === h.agentInstance
			)
				return getErrorMessage(check.error);
			return h.checked &&
				h.checked.outcome !== "answers-acp" &&
				h.models.entries.length === 0
				? unreadyReason(h)
				: null;
		};
		const options: PickerOption[] = !shown
			? starredRows
			: ((h: LoginHarness): PickerOption[] => {
					const state = modelState(h);
					const why = listFailed(h);
					if (
						why ||
						state === "pending" ||
						(state === "list" && needsModelList(h))
					)
						return [
							...(state === "list" ? rowsFor(h) : []).map((r) =>
								option(r, r.provider ?? h.label),
							),
							{
								id: `check::${h.id}`,
								name: check.isPending
									? "Checking"
									: why
										? "Last try failed. Retry"
										: "List its models",
								...(why && !check.isPending
									? { warn: true, description: why }
									: { icon: RefreshCw }),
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
								mark: <AgentMark id={h.id} size="row" />,
							},
						];
					// Under the shown agent, rows sit under who serves them (#673 w7).
					return rowsFor(h).map((r) =>
						option(r, r.favourite ? "Favourites" : (r.provider ?? h.label)),
					);
				})(shown);
		if (prefs.failed)
			options.unshift({
				id: "reload",
				name: `${prefs.failed} did not load. Retry`,
				icon: RefreshCw,
				run: () => void prefs.reload(),
				testId: "agents-reload",
			});
		return {
			onList,
			options,
			search,
			shownId: shown?.id ?? STARRED,
		};
	}, [
		prefs,
		harness,
		model,
		check.isPending,
		check.isError,
		check.error,
		check.variables,
		check.mutate,
		update.mutate,
		models,
		harnesses,
		tile,
		favourites,
		usedBefore,
	]);
	// With none picked, the row ticked is the one the chip names: what the agent runs, else its first (#907).
	const unset = !model && !!emptyName;
	const current =
		!unset &&
		harness &&
		(model && !isFoldedId(harness, model)
			? model
			: (defaultModel(harness, models[harness.id as HarnessId])?.id ?? model));
	const shown = unset
		? emptyName
		: shownName(prefs, harness, model, current || undefined);
	const early =
		(isLoading || (prefs.failed && !harness)) && !harness?.agentInstance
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
	const last = shownId !== harness?.id && lastRan(usedBefore, shownId);
	const rail: PickerRail = {
		label: "Agents",
		search,
		start: last ? `${shownId}::${last}` : undefined,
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
					mark: <AgentStateMark agent={h.id} state={needs?.state} />,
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
		emptyText: shownId === STARRED ? "No starred models" : "No match",
		value: harness && !unset ? pickId(harness, current || "") : "",
		pick: (id: string) => {
			const [hid, ...rest] = id.split("::");
			const h = onList.find((x) => x.id === hid);
			if (h) onPick(h, rest.join("::"));
		},
		name: isLoading ? (early?.name ?? "…") : (early?.name ?? shown),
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
