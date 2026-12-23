// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type HarnessStatus,
	titleModelOf,
} from "@prismalens/contracts";
import { type ComponentType, type ReactNode, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import {
	defaultAccessOf,
	EffortChip,
	ModeChip,
	ModelChip,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { Help } from "@/components/kit/Help";
import { allSettings } from "@/components/kit/registry";
import { Confirm } from "@/components/shared/Confirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
	agentNote,
	asksLine,
	inForceLine,
	permissionLine,
} from "@/lib/access-levels";
import { useEditors } from "@/lib/api/hooks/use-app-settings-orpc";
import { cn } from "@/lib/utils";
import { CONTROL } from "./control-column";
import type { ControlProps } from "./SettingField";
import { holdsValue, type SettingEntry, useSetting } from "./setting-form";
import { useTyped } from "./use-typed";

type Dict = Readonly<Record<string, unknown>>;
const dict = (v: unknown): Dict =>
	typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Dict) : {};

const entry = (id: string): SettingEntry => {
	const s = allSettings()
		.filter(holdsValue)
		.find((e) => e.id === id);
	if (!s) throw new Error(`No setting "${id}"`);
	return s;
};

// ----------------------------------------------------------------- general

/** The system's default app, or an editor found on this computer. */
function Editor({ state, aria, disabled }: ControlProps) {
	const editors = useEditors().data?.editors ?? [];
	const value = String(state.value);
	// A saved editor that is no longer found stays listed, so the choice never vanishes.
	const missing = value !== "system" && !editors.some((e) => e.id === value);
	return (
		<Select value={value} onValueChange={state.save} disabled={disabled}>
			<SelectTrigger {...aria} data-testid="general-editor">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="system">System default</SelectItem>
				{editors.map((e) => (
					<SelectItem key={e.id} value={e.id}>
						{e.label}
					</SelectItem>
				))}
				{missing && (
					<SelectItem value={value}>{`${value} (not found)`}</SelectItem>
				)}
			</SelectContent>
		</Select>
	);
}

// ------------------------------------------------------------------ models

/** The agent a thread you start takes, and the model that agent starts on. */
function NewThread({ state, disabled }: ControlProps) {
	const { effective, model } = useAgentChoice();
	const models = useSetting(entry("models.model"));
	return (
		<ModelChip
			harness={effective}
			model={model}
			known="default"
			side="bottom"
			disabled={disabled}
			onPick={(h, picked) => {
				state.save(h.id);
				models.save({ ...dict(models.value), [h.id]: picked || null });
			}}
		/>
	);
}

function DelegateModel({ state, disabled }: ControlProps) {
	const { harnesses, effective } = useAgentChoice();
	const set = dict(state.value);
	const picked = harnesses.find((h) => h.id === set.harness);
	return (
		<ModelChip
			harness={picked ?? effective}
			model={typeof set.model === "string" ? set.model : ""}
			side="bottom"
			disabled={disabled}
			onPick={(h, model) =>
				state.save({ harness: h.id, ...(model ? { model } : {}) })
			}
		/>
	);
}

function Effort({ state, disabled }: ControlProps) {
	const { effective, model } = useAgentChoice();
	const models = useSetting(entry("models.model"));
	if (!effective) return null;
	const efforts = dict(state.value);
	const effort = efforts[effective.id];
	return (
		<>
			<AgentMark id={effective.id} className="size-4" />
			<EffortChip
				harness={effective}
				model={model}
				effort={typeof effort === "string" ? effort : null}
				side="bottom"
				disabled={disabled}
				onEffort={(id) => state.save({ ...efforts, [effective.id]: id })}
				onModel={(m) =>
					models.save({ ...dict(models.value), [effective.id]: m || null })
				}
			/>
		</>
	);
}

function TitleModel({ state, disabled }: ControlProps) {
	const { harnesses, effective } = useAgentChoice();
	const set = dict(state.value);
	const harness =
		harnesses.find((h) => h.id in set && h.id !== effective?.id) ?? effective;
	const model = harness ? set[harness.id] : undefined;
	return (
		<ModelChip
			harness={harness}
			model={typeof model === "string" ? model : ""}
			emptyName={harness && titleModelOf(harness.models) ? "Smallest" : "None"}
			side="bottom"
			disabled={disabled}
			onPick={(h, picked) => {
				const { [h.id]: _, ...rest } = set;
				state.save(picked ? { ...rest, [h.id]: picked } : rest);
			}}
		/>
	);
}

// -------------------------------------------------------- one row per agent

/** The agents a per-agent setting lists: those that can run. */
function AgentRows({
	children,
}: {
	children: (h: HarnessStatus) => {
		line?: ReactNode;
		/** What its ? says. */
		about?: string;
		control: ReactNode;
	};
}) {
	const { harnesses, isLoading } = useAgentChoice();
	const listed = harnesses.filter((h) => h.runnable);
	if (!listed.length)
		return (
			<p className="text-meta text-text-3">
				{isLoading ? "Reading your agents" : "No agent can run."}
			</p>
		);
	return (
		<ul className="grid">
			{listed.map((h) => {
				const { line, about, control } = children(h);
				return (
					<li
						key={h.id}
						className="relative flex min-h-[50px] min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-[7px] after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:h-px after:bg-hairline first:after:hidden"
						data-testid={`setting-agent-${h.id}`}
					>
						<AgentMark id={h.id} className="size-4" />
						<div className="min-w-0 flex-1 basis-48">
							<div className="flex items-center gap-0.5 text-body text-text-1">
								{h.label}
								{about && (
									<span className="-my-1 inline-flex">
										<Help about={h.label} text={about} />
									</span>
								)}
							</div>
							{line && <div className="text-meta text-text-3">{line}</div>}
						</div>
						<span className={cn(CONTROL, "max-sm:ml-auto")}>{control}</span>
					</li>
				);
			})}
		</ul>
	);
}

/** The level whose risk the row states, and which asks again before it saves. */
const DANGEROUS: AccessLevel = "full-access";

function PermissionPerAgent({ state, disabled }: ControlProps) {
	const { axes } = useAgentChoice();
	const [asking, setAsking] = useState<HarnessStatus | null>(null);
	const levels = dict(state.value);
	const save = (id: string, level: AccessLevel | null) =>
		state.save({ ...levels, [id]: level });
	return (
		<>
			<AgentRows>
				{(h) => {
					const set = levels[h.id] as AccessLevel | undefined;
					const { [h.id]: _, ...others } = levels;
					const own = defaultAccessOf(h, {
						...axes,
						accessLevels: others as typeof axes.accessLevels,
					}).level.level;
					const value = set ?? own;
					return {
						about: [
							permissionLine(h, undefined),
							agentNote(h),
							asksLine(h, value),
						]
							.filter(Boolean)
							.join(" "),
						line: (
							<>
								{set && set !== own
									? `Default ${ACCESS_LEVEL_LABEL[own]}`
									: "Default"}
								{inForceLine(h, value) && ` · ${inForceLine(h, value)}`}
								{value === DANGEROUS && (
									<>
										{" · "}
										<span className="text-warn">Can run anything as you</span>
									</>
								)}
							</>
						),
						control: (
							<>
								{set && set !== own && !disabled && (
									<Button
										variant="text"
										size="sm"
										onClick={() => save(h.id, null)}
										aria-label={`Reset to default: ${h.label}`}
									>
										Reset
									</Button>
								)}
								<ModeChip
									harness={h}
									level={value}
									levelsOnly
									disabled={disabled}
									side="bottom"
									onPick={({ accessLevel }) => {
										if (!accessLevel) return;
										if (accessLevel === DANGEROUS) setAsking(h);
										else save(h.id, accessLevel);
									}}
									testId={`permissions-agent-${h.id}-select`}
								/>
							</>
						),
					};
				}}
			</AgentRows>
			<Confirm
				open={!!asking}
				onOpenChange={(open) => !open && setAsking(null)}
				title={`Give ${asking?.label ?? "this agent"} full access?`}
				description="Every ask is approved without you. The agent can delete files, push and run any command your user can."
				confirmLabel="Give full access"
				onConfirm={async () => {
					if (asking) save(asking.id, DANGEROUS);
				}}
				testId="permissions-full-access-confirm"
			/>
		</>
	);
}

const RUN_CAP = { min: 1, max: 100 };

function RunsPerAgent({ state, disabled, refuse }: ControlProps) {
	const caps = dict(state.value);
	return (
		<AgentRows>
			{(h) => ({
				line: caps[h.id] == null ? "Default" : "Default no cap",
				control: (
					<CapInput
						label={`Runs at once for ${h.label}`}
						value={caps[h.id]}
						disabled={disabled}
						refuse={refuse}
						onSave={(n) => state.save({ ...caps, [h.id]: n })}
					/>
				),
			})}
		</AgentRows>
	);
}

function CapInput({
	label,
	value,
	disabled,
	refuse,
	onSave,
}: {
	label: string;
	value: unknown;
	disabled: boolean;
	refuse: ControlProps["refuse"];
	onSave: (n: number | null) => void;
}) {
	const saved = typeof value === "number" ? String(value) : "";
	const field = useTyped(saved, (typed) => {
		const n = Number(typed);
		const ok =
			typed === "" ||
			(Number.isInteger(n) && n >= RUN_CAP.min && n <= RUN_CAP.max);
		refuse(ok ? null : `Not saved. Use ${RUN_CAP.min} to ${RUN_CAP.max}`);
		if (ok && typed !== saved) onSave(typed === "" ? null : n);
		return ok;
	});
	return (
		<Input
			aria-label={label}
			inputMode="numeric"
			autoComplete="off"
			placeholder="No cap"
			value={field.value}
			disabled={disabled}
			onChange={(e) => field.change(e.target.value)}
			onBlur={field.settle}
			onKeyDown={(e) => e.key === "Enter" && field.settle()}
			className="w-20 text-right tabular-nums focus-visible:-outline-offset-2"
		/>
	);
}

// -------------------------------------------------------------- workspaces

const KEEP = [
	{ value: "keep-until-resolved", label: "Until you remove them" },
	{ value: "remove-unless-changed", label: "Only if something changed" },
	{ value: "always-remove", label: "Never" },
] as const;
const KEEP_DAYS = [1, 3, 7, 14, 30, 90];
const daysWord = (n: number) => (n === 1 ? "For 1 day" : `For ${n} days`);

function Retention({ state, aria, disabled }: ControlProps) {
	const value = String(state.value);
	const own = Number(/^keep-days-(\d+)$/.exec(value)?.[1]);
	const days = [...new Set(own ? [...KEEP_DAYS, own] : KEEP_DAYS)].sort(
		(a, b) => a - b,
	);
	return (
		<Select value={value} onValueChange={state.save} disabled={disabled}>
			<SelectTrigger {...aria}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{KEEP.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
				{days.map((n) => (
					<SelectItem key={n} value={`keep-days-${n}`}>
						{daysWord(n)}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** One command for each system, since a project may be opened on either. */
function Commands({ s, state, disabled }: ControlProps) {
	const value = dict(state.value);
	const set = (os: "posix" | "windows", typed: string) => {
		const { [os]: _, ...rest } = value;
		state.save(typed.trim() ? { ...rest, [os]: typed.trim() } : rest);
	};
	return (
		<div className="grid gap-1.5 sm:grid-cols-2">
			{(
				[
					["posix", "macOS and Linux"],
					["windows", "Windows"],
				] as const
			).map(([os, word]) => (
				<CommandInput
					key={os}
					word={word}
					label={`${s.label} on ${word}`}
					value={typeof value[os] === "string" ? value[os] : ""}
					disabled={disabled}
					onSave={(typed) => set(os, typed)}
				/>
			))}
		</div>
	);
}

function CommandInput({
	word,
	label,
	value,
	disabled,
	onSave,
}: {
	word: string;
	label: string;
	value: string;
	disabled: boolean;
	onSave: (typed: string) => void;
}) {
	const field = useTyped(value, (typed) => {
		if (typed !== value) onSave(typed);
		return true;
	});
	return (
		<label className="grid gap-1 text-meta text-text-3">
			{word}
			<Input
				aria-label={label}
				placeholder="None"
				spellCheck={false}
				autoComplete="off"
				value={field.value}
				disabled={disabled}
				onChange={(e) => field.change(e.target.value)}
				onBlur={field.settle}
				onKeyDown={(e) => e.key === "Enter" && field.settle()}
				className="font-mono md:text-mono"
			/>
		</label>
	);
}

const paths = (text: string) =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);

function CopyIn({ state, aria, disabled }: ControlProps) {
	const value = Array.isArray(state.value) ? state.value.join("\n") : "";
	const field = useTyped(value, (typed) => {
		if (paths(typed).join("\n") !== value) state.save(paths(typed));
		return true;
	});
	return (
		<Textarea
			{...aria}
			placeholder="One path a line, such as .env"
			spellCheck={false}
			value={field.value}
			disabled={disabled}
			onChange={(e) => field.change(e.target.value)}
			onBlur={field.settle}
			rows={Math.min(8, Math.max(2, field.value.split("\n").length))}
			className="min-h-0 font-mono md:text-mono"
		/>
	);
}

/** The controls no option list, number or text can draw, by setting id. */
export const OWN_CONTROLS: Readonly<
	Record<string, ComponentType<ControlProps>>
> = {
	"general.openFilesIn": Editor,
	"models.newThread": NewThread,
	"models.delegate": DelegateModel,
	"models.effort": Effort,
	"models.titlesModel": TitleModel,
	"permissions.defaultPermissionPerAgent": PermissionPerAgent,
	"agent.runsAtOncePerAgent": RunsPerAgent,
	"runs.workspaceRetention": Retention,
	"runs.workspaceSetup": Commands,
	"runs.workspaceTeardown": Commands,
	"runs.workspaceCopyIn": CopyIn,
};
