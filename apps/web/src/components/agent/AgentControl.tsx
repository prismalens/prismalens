// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVEL_LABEL } from "@prismalens/wire";
import {
	ACCESS_LEVELS,
	type AccessLevel,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { useNavigate } from "@tanstack/react-router";
import { Settings2, Zap } from "lucide-react";
import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { type FactId, fact as factAttr } from "@/components/kit/fact";
import { markLook } from "@/components/kit/marks";
import { OptionGroup } from "@/components/kit/OptionGroup";
import { type PickerOption, pickerList } from "@/components/kit/Picker";
import { KitPopover } from "@/components/kit/Popover";
import { Hint } from "@/components/shared/Hint";
import { Skeleton } from "@/components/ui/skeleton";
import { useMediaQuery } from "@/hooks/use-media-query";
import {
	heldLine,
	levelHeld,
	levelLine,
	levelsOffered,
} from "@/lib/access-levels";
import { cn } from "@/lib/utils";
import { AgentStateMark } from "./AgentStateMark";
import { type LoginHarness, shortModel } from "./agent-choice";
import { agentNeeds } from "./agent-readiness";
import { type ModelRailProps, useModelRail } from "./model-rail";
import {
	effortLabel,
	effortLevels,
	effortNow,
	speedLine,
	speedNow,
	speedOption,
} from "./run-choices";
import { useModelFacts } from "./use-model-facts";

type Section = "model" | "effort" | "speed" | "access";
const LABEL = "Agent, model, effort, speed and permission";
const TOLD_MS = 3000;
/** The rail and list's height: one for every agent, less only where the window is short; drawn before the list loads. */
const PANE =
	"h-[clamp(150px,calc(var(--radix-popper-available-height,560px)-196px),262px)] max-sm:h-[clamp(180px,calc(var(--radix-popper-available-height,560px)-250px),236px)]";

/** The levels in one word each; the full name is the option's own and in its tooltip. */
const LEVEL_WORD: Record<AccessLevel, string> = {
	supervised: "Ask",
	"auto-edits": "Edits",
	auto: "Auto",
	"full-access": "Full",
};
/** Only full access carries its mark's colour. */
const levelClass = (l: AccessLevel) =>
	l === "full-access" ? markLook("permission", l).className : undefined;

/**
 * The message box's one control: the agent and model, the effort as a word, a bolt while the
 * speed isn't the agent's first and the permission as an icon. Each opens the same panel on its own part, and the panel keeps
 * its rows and places for every agent. A pick applies at once and the panel stays open; Escape, a
 * press outside or the same button closes it.
 */
export function AgentControl({
	effort,
	onEffort,
	speed,
	onSpeed,
	level,
	onLevel,
	ownMode,
	lean,
	locked,
	permissionLocked,
	side = "top",
	...model
}: ModelRailProps & {
	effort: string | null;
	onEffort: (id: string) => void;
	/** The agent's own speed value as picked; null leaves it to the agent. */
	speed: string | null;
	onSpeed: (id: string) => void;
	/** Null while it is still being read. */
	level: AccessLevel | null;
	onLevel: (level: AccessLevel) => void;
	/** The agent's own mode the thread is in, where no level sets it, such as a plan mode. */
	ownMode?: string | null;
	/** The agent and model alone: an empty page's quick question. */
	lean?: boolean;
	/** Why nothing here can change now; the control still shows what is in force. */
	locked?: string | null;
	/** Why the permission alone can't change. */
	permissionLocked?: string;
	side?: "top" | "bottom";
}) {
	const { harness } = model;
	const list = useModelRail(model);
	const navigate = useNavigate();
	const group = useRef<HTMLFieldSetElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const buttons = useRef<Partial<Record<Section, HTMLButtonElement | null>>>(
		{},
	);
	const [open, setOpen] = useState(false);
	const [at, setAt] = useState<Section>("model");
	const leaving = useRef(false);
	const coarse = useMediaQuery("(pointer: coarse)");
	const isOpen = open && !locked;
	const List = pickerList.useLoaded(isOpen)?.PickerList;
	// A tap on a locked control says why, where a hover never comes.
	const [told, setTold] = useState(false);
	useEffect(() => {
		if (!told) return;
		const t = setTimeout(() => setTold(false), TOLD_MS);
		return () => clearTimeout(t);
	}, [told]);

	const needs = list.isLoading ? null : agentNeeds(harness, model.model);
	useModelFacts(harness, model.model, isOpen && !lean);
	const levels = effortLevels(harness, model.model);
	const effortAt = effortNow(harness, effort, model.model);
	// A model no check has read shows the agent's levels; the one in force can be missing from them.
	const missing = !!effortAt && !levels.some((l) => l.id === effortAt.id);
	const offeredEfforts = missing ? [...levels, effortAt] : levels;
	const effortName = effortLabel(harness);
	const speeds = speedOption(harness, model.model);
	const speedAt = speedNow(harness, speed, model.model);
	const speedShown = speedLine(harness, speed, model.model);
	const held = level && (levelHeld(harness, level)?.level ?? level);
	const lowered = level && heldLine(harness, level);
	const offered = levelsOffered(harness);
	const permission = held && markLook("permission", held);
	const accessLabel = `Permission: ${held ? ACCESS_LEVEL_LABEL[held] : "Loading"}${lowered ? ` · ${lowered}` : ""}${ownMode ? ` · ${ownMode}, the agent's own mode` : ""}`;

	const focusPart = (part: Section) => {
		const root = panel.current;
		if (!root) return;
		const target =
			part === "model"
				? // A phone's keyboard would cover the panel, so there the panel itself takes focus.
					coarse
					? root
					: root.querySelector<HTMLElement>("[cmdk-input]")
				: root.querySelector<HTMLElement>(
						`[data-option-group="${part}-menu"] [data-option][tabindex="0"]`,
					);
		(target ?? root).focus({ preventScroll: part === "model" });
	};
	/** The opener can be gone, as the speed's is once the first one is picked; the agent's never is. */
	const focusOpener = () =>
		(buttons.current[at] ?? buttons.current.model)?.focus({
			preventScroll: true,
		});
	const press = (part: Section) => {
		if (locked) return setTold(true);
		if (open && at === part) return setOpen(false);
		if (!open) list.reset();
		setAt(part);
		if (open) focusPart(part);
		else setOpen(true);
	};
	const button = (
		part: Section,
		o: {
			label: string;
			testId: string;
			fact: FactId;
			className?: string;
			body: ReactNode;
			state?: string;
		},
	) => (
		// `skip`, not `when`: opening or closing must not rebuild the button Tab moves on from.
		<Hint label={o.label} side={side} when={!locked} skip={() => isOpen}>
			<button
				ref={(el) => {
					buttons.current[part] = el;
				}}
				type="button"
				aria-label={o.label}
				aria-haspopup="dialog"
				aria-expanded={isOpen && at === part}
				aria-disabled={locked ? true : undefined}
				data-locked={
					locked || (part === "access" && permissionLocked) ? "" : undefined
				}
				data-mark-state={o.state}
				data-testid={o.testId}
				{...factAttr(o.fact)}
				onClick={() => press(part)}
				className={cn(
					"inline-flex h-7 shrink-0 items-center justify-center rounded-control px-1.5 text-body text-text-2 focus-visible:-outline-offset-2 max-sm:h-11",
					locked ? "cursor-default text-text-3" : "hover:text-text-1",
					o.className,
				)}
			>
				{o.body}
			</button>
		</Hint>
	);

	/** Tab from the first or last stop leaves as a popover does: closed, on from the opener. */
	const leaveByKey = (e: KeyboardEvent<HTMLElement>) => {
		// An option's open tip would take the first Escape for itself.
		if (
			e.key === "Escape" &&
			(e.target as HTMLElement).closest("[data-option-group]")
		)
			return setOpen(false);
		if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
		const stops = [
			...e.currentTarget.querySelectorAll<HTMLElement>("button, input"),
		].filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled);
		const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
		// On touch the panel itself holds focus, before the first stop.
		const first = e.shiftKey && document.activeElement === e.currentTarget;
		if (document.activeElement !== edge && !first) return;
		leaving.current = true;
		focusOpener();
		setOpen(false);
	};

	const pick = (o: PickerOption) => {
		if (o.run) return o.run();
		if (o.id !== list.value) list.pick(o.id);
	};
	// The way to the fix, as the line under the box names it.
	const actions: PickerOption[] =
		!list.isLoading && (!harness || needs)
			? [
					{
						id: "agent-settings",
						name: "Agent settings",
						icon: Settings2,
						run: () =>
							void navigate({
								to: "/settings",
								search: {
									tab: "agent",
									...(harness ? { agent: harness.id as HarnessId } : {}),
								},
							}),
					},
				]
			: [];
	const control = (
		<fieldset
			ref={group}
			aria-label={LABEL}
			data-testid="agent-control"
			data-open={isOpen || undefined}
			className={cn(
				"flex min-w-0 shrink! items-center rounded-control",
				!locked && "hover:bg-surface-3 data-[open]:bg-surface-3",
			)}
		>
			{button("model", {
				label: [
					`Model: ${list.name}${list.via ? ` · via ${list.via}` : ""}`,
					needs?.word,
				]
					.filter(Boolean)
					.join(". "),
				testId: "agent-picker",
				fact: "model",
				state: needs?.state,
				className: "min-w-0 shrink gap-1.5 px-2 font-medium",
				body: (
					<>
						<AgentStateMark agent={list.agent} state={needs?.state} />
						<span className="max-w-[180px] truncate max-sm:hidden">
							{list.name}
						</span>
						<span aria-hidden className="truncate sm:hidden">
							{shortModel(list.name)}
						</span>
					</>
				),
			})}
			{!lean &&
				effortAt &&
				button("effort", {
					label: `${effortName}: ${effortAt.name}`,
					testId: "effort-chip",
					fact: "effort",
					className: "whitespace-nowrap text-text-3",
					body: effortAt.name,
				})}
			{!lean &&
				speedShown &&
				button("speed", {
					label: speedShown,
					testId: "speed-chip",
					fact: "speed",
					className: "min-w-6 px-1 text-text-3 max-sm:min-w-11",
					body: <Zap aria-hidden className="size-3.5 stroke-[1.75]" />,
				})}
			{!lean &&
				button("access", {
					label: accessLabel,
					testId: "access-chip",
					fact: "access",
					className: "min-w-7 max-sm:min-w-11",
					body:
						held && permission ? (
							<permission.icon
								aria-hidden
								className={cn("size-3.5 stroke-[1.75]", levelClass(held))}
							/>
						) : (
							<Skeleton className="size-3.5" />
						),
				})}
		</fieldset>
	);

	return (
		<>
			{locked ? (
				<Hint
					label={ownMode ? `${accessLabel}. ${locked}` : locked}
					side={side}
					open={told}
				>
					{control}
				</Hint>
			) : (
				control
			)}
			<KitPopover
				anchorRef={group}
				family={lean ? "rail" : "panel"}
				side={side}
				label={lean ? "Agent and model" : LABEL}
				open={isOpen}
				onOpenChange={(next) => {
					// At once, not after the close animation: a quick Enter then opens it again.
					if (!next && panel.current?.contains(document.activeElement))
						focusOpener();
					setOpen(next);
				}}
				contentProps={{
					onOpenAutoFocus: (e) => {
						e.preventDefault();
						panel.current = e.currentTarget as HTMLDivElement;
						if (at !== "model" || coarse) focusPart(at);
					},
					onCloseAutoFocus: (e) => {
						e.preventDefault();
						if (leaving.current) {
							leaving.current = false;
							return;
						}
						// A press outside may have put focus in the box; only a lost one comes back.
						if (
							!document.activeElement ||
							document.activeElement === document.body
						)
							focusOpener();
					},
					onKeyDown: leaveByKey,
				}}
			>
				<div className="max-sm:[&_[cmdk-item]]:h-11">
					{List ? (
						<List
							label="Model"
							options={list.options}
							values={[list.value]}
							{...(actions.length ? { actions } : {})}
							emptyText={list.emptyText}
							searchPlaceholder="Search all models"
							listTestId="agent-picker-list"
							pick={pick}
							rail={list.rail}
							autoFocus={at === "model" && !coarse}
							{...(lean ? {} : { paneClass: PANE })}
						/>
					) : (
						!lean && <div className={PANE} />
					)}
				</div>
				{!lean && (
					<div className="relative -mx-1 mt-1 grid gap-2 p-2 before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-hairline">
						<OptionGroup
							label={effortName}
							options={offeredEfforts.map((l) => ({
								id: l.id,
								name: l.name,
								hint: l.name,
								testId: "effort-option",
							}))}
							value={effortAt?.id ?? ""}
							onChange={onEffort}
							instead={
								offeredEfforts.length
									? undefined
									: `Set by ${harness?.label ?? "the agent"}`
							}
							testId="effort-menu"
						/>
						<OptionGroup
							label={speeds?.name ?? "Speed"}
							options={(speeds?.choices ?? []).map((c, i) => ({
								id: c.id,
								name: c.name,
								icon: i ? Zap : undefined,
								hint: c.description ?? c.name,
								testId: `speed-${c.id}`,
							}))}
							value={speedAt?.id ?? ""}
							onChange={onSpeed}
							instead={
								speeds
									? undefined
									: speeds === null
										? `${list.name} has no speed choice`
										: `Set by ${harness?.label ?? "the agent"}`
							}
							testId="speed-menu"
						/>
						<OptionGroup
							label="Permission"
							options={ACCESS_LEVELS.map((l) => {
								const has = offered.includes(l);
								return {
									id: l,
									name: LEVEL_WORD[l],
									fullName: ACCESS_LEVEL_LABEL[l],
									icon: markLook("permission", l).icon,
									onClass: levelClass(l),
									unavailable: !has,
									hint: has
										? `${ACCESS_LEVEL_LABEL[l]}: ${levelLine(harness, l)}`
										: (heldLine(harness, l) ?? undefined),
									testId: `access-level-${l}`,
								};
							})}
							value={held ?? ""}
							onChange={(id) => onLevel(id as AccessLevel)}
							locked={permissionLocked}
							testId="access-menu"
						/>
					</div>
				)}
			</KitPopover>
			{list.dialog}
		</>
	);
}
