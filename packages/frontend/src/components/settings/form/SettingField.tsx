// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { Check, Lock } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Help } from "@/components/kit/Help";
import { Surface } from "@/components/kit/Surface";
import { Confirm } from "@/components/shared/Confirm";
import { Hint } from "@/components/shared/Hint";
import { Segmented } from "@/components/shared/Segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { SETTINGS_SECTIONS } from "../settings-sections";
import { CONTROL } from "./control-column";
import { Marked } from "./Marked";
import { OWN_CONTROLS } from "./own-controls";
import {
	anchorOf,
	type SettingEntry,
	type SettingState,
	useNeeds,
	useSetting,
} from "./setting-form";
import {
	agentsSet,
	defaultWord,
	invalidWhy,
	notSaved,
	reachWord,
	valueWord,
} from "./setting-words";
import { useTyped } from "./use-typed";

export interface ControlProps {
	s: SettingEntry;
	state: SettingState;
	/** The control's name for a screen reader, and the line that says its default and scope. */
	aria: { "aria-label": string; "aria-describedby": string };
	disabled: boolean;
	/** Says why what was typed was not taken; null once it holds. */
	refuse: (why: string | null) => void;
}

/**
 * One setting from its registry entry (design/SETTINGS.md): name and control on the first line,
 * default and scope under it, and one fixed place for Saving, Undo, Reset or Retry.
 */
export function SettingField({
	s,
	found,
	reach = true,
}: {
	s: SettingEntry;
	/** Says where it applies; false where the group's heading does. */
	reach?: boolean;
	/** The search that found it: its words are marked, and the row names its page. */
	found?: string;
}) {
	const state = useSetting(s);
	const needs = useNeeds(s);
	const [refused, refuse] = useState<string | null>(null);
	const lineId = useId();
	const anchor = anchorOf(s);
	const wide = s.control?.kind === "own" && s.control.wide;
	const ready = state.read === "ready";
	const disabled = !!state.locked || !!needs;
	const { change } = state;
	const problem =
		refused ??
		(change?.state === "failed"
			? notSaved(s, change.value, change.why)
			: null) ??
		(state.read === "failed" ? "Couldn't read this setting." : null);
	const { leave } = state;
	const left = useRef(leave);
	left.current = leave;
	useEffect(() => () => left.current(), []);
	// A credential never leaves as text, and a map or list has no one value.
	const copied =
		ready &&
		s.sensitivity !== "credential" &&
		state.value !== null &&
		typeof state.value !== "object"
			? valueWord(s, state.value)
			: undefined;
	const control = ready ? (
		<ControlOf
			s={s}
			state={state}
			disabled={disabled}
			refuse={refuse}
			aria={{ "aria-label": s.label, "aria-describedby": lineId }}
		/>
	) : state.read === "loading" ? (
		<Skeleton className="h-3 w-20" />
	) : null;
	return (
		<Surface
			id="settings.row"
			ctx={{
				link: linkTo(anchor),
				reset: state.reset,
				undo: state.undo,
				value: copied,
				facts: {
					is: {
						changed: ready && state.changed && !disabled,
						editable: ready && !disabled,
						undoable: change?.state === "saved",
						copyable: copied !== undefined,
						linkable: true,
					},
				},
			}}
		>
			<div
				id={anchor}
				tabIndex={-1}
				className="relative scroll-mt-24 py-[7px] outline-none data-landed:bg-surface-2 after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:h-px after:bg-hairline first:after:hidden"
				data-testid={anchor}
				data-setting={s.id}
				data-changed={ready && state.changed ? "" : undefined}
			>
				{ready && state.changed && (
					<span
						aria-hidden
						className="absolute top-[15px] -left-3 size-1 rounded-full bg-accent"
					/>
				)}
				<div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
					<div className="min-w-0 flex-1 basis-48">
						<Name s={s} found={found} />
						<p
							id={lineId}
							className={cn("text-meta text-text-3", problem && "text-danger")}
							role={problem ? "alert" : undefined}
							data-testid={`${anchor}-line`}
						>
							{problem ?? (
								<Line
									s={s}
									state={state}
									needs={needs}
									page={found !== undefined}
									reach={reach}
								/>
							)}
						</p>
					</div>
					<div className="flex min-w-0 items-center justify-end gap-2 max-sm:ml-auto">
						<Slot s={s} state={state} />
						{!wide && (
							<div className={CONTROL} data-control>
								{control}
							</div>
						)}
					</div>
				</div>
				{wide && (
					<div className="pt-1 pb-1.5" data-control>
						{control}
					</div>
				)}
			</div>
		</Surface>
	);
}

/** The name, with a ? that opens what the setting does, by mouse, key or touch. */
function Name({ s, found = "" }: { s: SettingEntry; found?: string }) {
	return (
		<div className="flex items-center gap-0.5 text-body font-medium text-text-1">
			<Hint label={s.description} side="top">
				<span data-testid="setting-about">
					<Marked text={s.label} query={found} />
				</span>
			</Hint>
			<span className="-my-1 inline-flex">
				<Help about={s.label} text={s.description} />
			</span>
		</div>
	);
}

function Line({
	s,
	state,
	needs,
	page,
	reach,
}: {
	s: SettingEntry;
	state: SettingState;
	needs: SettingEntry | null;
	page?: boolean;
	reach: boolean;
}) {
	const perAgent =
		s.scope === "agent" && s.control?.kind === "own" && !!s.control.wide;
	const parts: ReactNode[] = [
		page && (
			<Link
				to="/settings"
				search={{ tab: s.page }}
				hash={anchorOf(s)}
				className="text-text-2 hover:text-text-1 hover:underline"
				data-testid="setting-page"
			>
				{SETTINGS_SECTIONS.find((p) => p.tab === s.page)?.label}
			</Link>
		),
		// Its rows say their own default, one by one.
		!perAgent && (
			<span key="default" className={cn(state.changed && "text-text-2")}>
				{defaultWord(s, state.changed)}
			</span>
		),
		reach && reachWord(s),
		state.locked && (
			<span className="text-text-2" data-testid="host-only">
				{state.locked}
			</span>
		),
		needs && <span className="text-text-2">Needs {needs.label}</span>,
		s.risk && (
			<span className="text-warn" data-testid={`${anchorOf(s)}-risk`}>
				{s.risk}
			</span>
		),
	].filter(Boolean);
	return parts.map((part, i) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: a fixed order of parts.
		<span key={i}>
			{i > 0 && <span aria-hidden> · </span>}
			{part}
		</span>
	));
}

/** One place beside the control, always there, so nothing moves when it fills. */
function Slot({ s, state }: { s: SettingEntry; state: SettingState }) {
	const { change } = state;
	const id = anchorOf(s);
	const button = (word: string, run: () => void, name = word) => (
		<Button
			variant="text"
			size="sm"
			className="px-1.5"
			onClick={run}
			aria-label={`${name}: ${s.label}`}
			data-testid={`${id}-${word.toLowerCase()}`}
		>
			{word}
		</Button>
	);
	return (
		<span className="flex h-6 w-[4.75rem] shrink-0 items-center justify-end gap-0.5 text-meta text-text-3">
			<span role="status" className="contents">
				{change?.state === "saving" && <Saving />}
				{change?.state === "saved" && (
					<>
						<Check aria-hidden className="size-3.5" />
						<span className="sr-only">Saved</span>
					</>
				)}
			</span>
			{state.read === "failed"
				? button("Retry", state.reread)
				: change?.state === "failed"
					? button("Retry", state.retry)
					: change?.state === "saved"
						? button("Undo", state.undo)
						: state.locked
							? state.read === "ready" && (
									<Lock aria-hidden className="size-3.5" />
								)
							: !change &&
								state.read === "ready" &&
								state.changed &&
								s.control?.kind !== "agents" &&
								button("Reset", state.reset, "Reset to default")}
		</span>
	);
}

/** Said only when a save is slow, so a quick one does not flash. */
function Saving() {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		const t = window.setTimeout(() => setSlow(true), 300);
		return () => window.clearTimeout(t);
	}, []);
	return slow ? "Saving" : null;
}

/** What draws the value, from the entry's `control`, its options or its default. */
function ControlOf(props: ControlProps) {
	const { s, state } = props;
	const c = s.control;
	if (c?.kind === "own") {
		const Own = OWN_CONTROLS[s.id];
		if (!Own) throw new Error(`No control is drawn for ${s.id}`);
		return <Own {...props} />;
	}
	if (c?.kind === "number") return <NumberControl {...props} />;
	if (c?.kind === "text") return <TextControl {...props} />;
	if (c?.kind === "agents") return <AgentsControl {...props} />;
	if (c?.kind === "panel")
		return (
			<Link
				to="/settings"
				search={{ tab: s.page }}
				className="text-body text-accent"
			>
				Open
			</Link>
		);
	if (c?.kind === "gesture")
		return <span className="text-meta text-text-3">{c.where}</span>;
	if (s.options) return <ChoiceControl {...props} />;
	return <SwitchControl {...props} on={state.value === true} />;
}

function SwitchControl({
	s,
	state,
	aria,
	disabled,
	on,
}: ControlProps & { on: boolean }) {
	const [asking, setAsking] = useState(false);
	return (
		<>
			<Switch
				{...aria}
				checked={on}
				disabled={disabled}
				onCheckedChange={(next) =>
					next && s.risk ? setAsking(true) : state.save(next)
				}
				data-testid={`${anchorOf(s)}-control`}
			/>
			{s.risk && (
				<Confirm
					open={asking}
					onOpenChange={setAsking}
					title={`Turn on "${s.label}"?`}
					description={s.description}
					confirmLabel="Turn on"
					onConfirm={async () => state.save(true)}
					testId={`${anchorOf(s)}-confirm`}
				/>
			)}
		</>
	);
}

/** Two or three short words stand side by side; more go in a list. */
const SHORT = 24;

function ChoiceControl({ s, state, aria, disabled }: ControlProps) {
	const options = s.options ?? [];
	const testId = `${anchorOf(s)}-control`;
	const numeric = typeof options[0]?.value === "number";
	const pick = (v: string) => state.save(numeric ? Number(v) : v);
	const letters = options.reduce((n, o) => n + o.label.length, 0);
	if (options.length <= 3 && letters <= SHORT)
		return (
			<fieldset disabled={disabled} className="disabled:opacity-50">
				<Segmented
					label={s.label}
					value={String(state.value)}
					options={options.map((o) => ({
						value: String(o.value),
						label: o.label,
					}))}
					onChange={pick}
					testId={testId}
				/>
			</fieldset>
		);
	const known = options.some((o) => o.value === state.value);
	return (
		<Select
			value={String(state.value)}
			onValueChange={pick}
			disabled={disabled}
		>
			<SelectTrigger {...aria} data-testid={testId}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{options.map((o) => (
					<SelectItem key={o.value} value={String(o.value)}>
						{o.label}
					</SelectItem>
				))}
				{!known && (
					<SelectItem value={String(state.value)}>
						{valueWord(s, state.value)}
					</SelectItem>
				)}
			</SelectContent>
		</Select>
	);
}

function NumberControl({ s, state, aria, disabled, refuse }: ControlProps) {
	const c = s.control;
	const saved = typeof state.value === "number" ? String(state.value) : "";
	const [bad, setBad] = useState(false);
	const say = (why: string | null) => {
		setBad(!!why);
		refuse(why);
	};
	const field = useTyped(saved, (typed) => {
		const text = typed.replace(/[\s,]/g, "");
		const why = invalidWhy(s, text);
		say(why);
		if (why) return false;
		state.save(text === "" ? null : Number(text));
		return true;
	});
	if (c?.kind !== "number") return null;
	const unit = field.value === "" ? "" : (c.unit ?? "");
	const digits = Math.max(3, String(c.max).length);
	return (
		<span className="relative inline-flex">
			<Input
				{...aria}
				inputMode="numeric"
				autoComplete="off"
				value={field.value}
				disabled={disabled}
				aria-invalid={bad || undefined}
				placeholder={"follows" in s.default ? "Auto" : undefined}
				onChange={(e) => field.change(e.target.value)}
				onBlur={field.settle}
				onKeyDown={(e) => {
					if (e.key === "Enter") field.settle();
					if (e.key === "Escape" && field.value !== saved) {
						e.stopPropagation();
						field.revert();
						say(null);
					}
				}}
				style={{
					width: `calc(${digits + unit.length}ch + 1.75rem)`,
					paddingRight: unit ? `calc(${unit.length}ch + 0.75rem)` : undefined,
				}}
				className={cn(
					"text-right tabular-nums focus-visible:-outline-offset-2",
					bad && "ring-1 ring-danger ring-inset",
				)}
				data-testid={`${anchorOf(s)}-control`}
			/>
			{unit && (
				<span
					aria-hidden
					className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-body text-text-3"
				>
					{unit}
				</span>
			)}
		</span>
	);
}

function TextControl({ s, state, aria, disabled }: ControlProps) {
	const saved = typeof state.value === "string" ? state.value : "";
	const field = useTyped(saved, (typed) => {
		state.save(typed.trim() || null);
		return true;
	});
	const c = s.control;
	if (c?.kind !== "text") return null;
	return (
		<Input
			{...aria}
			autoComplete="off"
			spellCheck={false}
			value={field.value}
			disabled={disabled}
			maxLength={c.max}
			placeholder={c.placeholder}
			onChange={(e) => field.change(e.target.value)}
			onBlur={field.settle}
			onKeyDown={(e) => {
				if (e.key === "Enter") field.settle();
				if (e.key === "Escape" && field.value !== saved) {
					e.stopPropagation();
					field.revert();
				}
			}}
			className={cn("sm:w-56", c.mono && "font-mono md:text-mono")}
			data-testid={`${anchorOf(s)}-control`}
		/>
	);
}

/** A value kept per agent: the agents it is set for, each a link to that agent's page. */
function AgentsControl({ state }: ControlProps) {
	const set = agentsSet(state.value);
	return (
		<span className="flex flex-wrap items-center justify-end gap-x-3 text-body">
			{set.map((a) => (
				<Link
					key={a.id}
					to="/settings"
					search={{ tab: "agent", agent: a.id }}
					className="text-accent"
				>
					{a.label}
				</Link>
			))}
			{!set.length && (
				<Link
					to="/settings"
					search={{ tab: "agent" }}
					hash="harness-registry"
					className="text-text-3 hover:text-text-1"
				>
					Pick an agent
				</Link>
			)}
		</span>
	);
}

/** The page's own address with the row's anchor, which Settings scrolls to. */
const linkTo = (anchor: string) =>
	typeof window === "undefined"
		? `#${anchor}`
		: `${window.location.origin}${window.location.pathname}${window.location.search}#${anchor}`;
