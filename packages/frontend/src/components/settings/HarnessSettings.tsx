// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

import {
	ACCESS_LEVELS,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type HarnessStatus,
	UNATTENDED_TURN_DEFAULT_MINUTES,
	UNATTENDED_TURN_MINUTES,
	type UnattendedTurnMinutes,
} from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import {
	AgentModelPicker,
	EffortChip,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { useManagedJobs } from "@/lib/api/hooks/use-managed-agents";
import { AddAgentDialog } from "./AddAgentDialog";
import { agentState, testedHint, versionText } from "./AgentDetail";
import { UpdateAllButton, useAgentListCtx } from "./AgentLines";
import {
	CheckAllButton,
	CheckEveryRow,
	CheckTimes,
	safeCheck,
	UNSAFE_CHECK_HINT,
} from "./agent-checks";
import {
	ColdResumeRow,
	CompactIdleRow,
	ResumeAfterLimitRow,
} from "./ConversationSettings";
import { installText } from "./install-text";
import { RiskConfirm } from "./RiskConfirm";
import { SharedSetOffer } from "./SharedSetOffer";
import { SharedSetSettings } from "./SharedSetSettings";
import { SignInButton } from "./SignInButton";
import { accountLine, useForNewRuns } from "./use-for-new-runs";

export { testedHint, versionText };

const HOST_ONLY = "Only the computer running PrismaLens can change this.";

import { settingOf } from "@/components/kit/registry";
import { Surface } from "@/components/kit/Surface";
import { AdvancedFold } from "@/components/shared/AdvancedFold";
import { Hint } from "@/components/shared/Hint";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { agentFacts, hasSavedLegacySetup } from "@/lib/agent-facts";
import {
	useCheckHarness,
	useHarnesses,
	useHarnessSettings,
	useUpdateHarnessSettings,
} from "@/lib/api/hooks";
import { signInNext } from "@/lib/failure-words";
import { cn } from "@/lib/utils";
import { rewindSession, subagentsOnStop } from "./agent-threads.settings";
import { StatePill } from "./source-words";

function OpenAddAgent({ open }: { open: (value: boolean) => void }) {
	const navigate = useNavigate();
	useEffect(() => {
		open(true);
		void navigate({ to: "/settings", search: { tab: "agent" }, replace: true });
	}, [open, navigate]);
	return null;
}
export function HarnessSettings({ add }: { add?: boolean } = {}) {
	const jobs = useManagedJobs();
	const { data, isLoading, isError, refetch } = useHarnesses();
	const { data: settings, isLoading: settingsLoading } = useHarnessSettings();
	const setting = settings?.harness ?? "auto";

	const harnesses = data?.harnesses ?? [];
	const selection = data?.selection;
	// Every installed agent with its state, plus the ones the user chose, added or pointed at (#1171).
	const chosen = selection?.harness ?? (setting === "auto" ? null : setting);
	const listed = harnesses.filter(
		(h) =>
			h.installed ||
			jobs.some((j) => j.agent === h.id) ||
			h.id === chosen ||
			h.added ||
			hasSavedLegacySetup(h, settings?.models?.[h.id as HarnessId]) ||
			h.off ||
			!!settings?.binaryPaths?.[h.id as HarnessId] ||
			(!!agentFacts(h.id)?.commandSetByUser && !!settings?.localAgent),
	);
	const [adding, setAdding] = useState(false);
	const addAgent = (
		<Button
			variant="secondary"
			size="sm"
			onClick={() => setAdding(true)}
			data-testid="harness-add-agent"
		>
			Add agent
		</Button>
	);

	if (isLoading || settingsLoading) {
		return (
			<div data-testid="harness-settings">
				<Loading rows={5} />
			</div>
		);
	}

	return (
		<div data-testid="harness-settings">
			{isError && (
				<div className="mb-4" data-testid="harness-status-error">
					<Problem
						text="PrismaLens could not read the agent status on this machine."
						onRetry={() => refetch()}
					/>
				</div>
			)}
			{selection?.pinned && selection.pinnedBy === "env" && (
				<p
					className="mb-4 text-body text-warn"
					data-testid="harness-pinned-notice"
				>
					PRISMALENS_HARNESS decides which agent runs on this machine; unset it
					to let the choice here take effect.
				</p>
			)}

			<SharedSetOffer />
			<SettingGroup
				title={settingOf("agent.agents").label}
				count={listed.length || undefined}
				testId={settingOf("agent.agents").anchor}
				actions={
					<AgentListActions agents={listed}>
						<CheckAllButton agents={listed} />
						{addAgent}
					</AgentListActions>
				}
			>
				{add && <OpenAddAgent open={setAdding} />}
				{adding && <AddAgentDialog open onOpenChange={setAdding} />}
				{listed.length === 0 ? (
					<div className="flex flex-wrap items-center gap-3">
						<p
							className="text-body text-text-2"
							data-testid="harness-none-available"
						>
							No agent can run. Add one to start threads.
						</p>
						{addAgent}
					</div>
				) : (
					<Pool>
						{!listed.some((h) => h.runnable) && (
							<p
								className="text-body text-text-2"
								data-testid="harness-none-available"
							>
								No agent can run.
							</p>
						)}
						{listed.map((harness) => (
							<AgentRow
								job={jobs.find((j) => j.agent === harness.id)}
								key={harness.id}
								harness={harness}
								inUse={selection?.harness === harness.id}
							/>
						))}
					</Pool>
				)}
				<Pool>
					<CheckEveryRow />
				</Pool>
			</SettingGroup>

			<SharedSetSettings />

			<SubagentsGroup />

			<SettingGroup title="Long conversations" testId="harness-long">
				<Pool>
					<ResumeAfterLimitRow />
					<ResumeAfterRestartRow />
					<UnattendedTurnLimitRow />
				</Pool>
				<AdvancedFold testId="harness-long-advanced">
					<Pool>
						<ColdResumeRow />
						<CompactIdleRow />
					</Pool>
				</AdvancedFold>
			</SettingGroup>

			<SettingGroup title="Environment" testId="harness-environment">
				<Pool>
					<StrictEnvRow />
				</Pool>
			</SettingGroup>
		</div>
	);
}

/** Settings → Models → New thread: the agent and model a thread you start takes. */
export function NewThreadRow() {
	const { selection, setting } = useAgentChoice();
	const update = useUpdateHarnessSettings();
	const s = settingOf("models.newThread");
	return (
		<SettingRow
			label={s.label}
			description={
				selection?.runnable === false
					? (selection.blockedReason ?? "Would not start right now.")
					: s.sentence
			}
			testId={s.anchor}
			changed={setting !== "auto"}
			onReset={() => update.mutate({ harness: "auto" })}
		>
			<AgentModelPicker />
		</SettingRow>
	);
}

/** The effort and context window a run on the next agent starts with, saved per agent (#673 w52). */
export function EffortRow() {
	const { effective, model, efforts } = useAgentChoice();
	const update = useUpdateHarnessSettings();
	if (!effective) return null;
	const id = effective.id as HarnessId;
	const s = settingOf("models.effort");
	return (
		<SettingRow
			label={s.label}
			description={`For ${effective.label}; with the context window where it offers one`}
			testId={s.anchor}
			changed={efforts[id] != null}
			onReset={() => update.mutate({ efforts: { [id]: null } })}
		>
			<EffortChip
				harness={effective}
				model={model}
				effort={efforts[id] ?? null}
				side="bottom"
				onEffort={(effort) => update.mutate({ efforts: { [id]: effort } })}
				onModel={(m) => update.mutate({ models: { [id]: m || null } })}
			/>
		</SettingRow>
	);
}

/** Every option by its own name; the shown value is always a real level, never the word Default (#907). */
export function AxisSelect<V extends string>({
	value,
	options,
	onChange,
	label,
	testId,
	disabled,
}: {
	value: V;
	options: readonly { value: V; label: string }[];
	onChange: (value: V) => void;
	label: string;
	testId: string;
	disabled?: boolean;
}) {
	return (
		<Select
			value={value}
			onValueChange={(v) => onChange(v as V)}
			disabled={disabled}
		>
			<SelectTrigger aria-label={label} data-testid={`${testId}-select`}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

export const LEVEL_OPTIONS = ACCESS_LEVELS.map((l) => ({
	value: l,
	label: ACCESS_LEVEL_LABEL[l],
}));

/** Auto: the next run takes the first agent that can run instead of the one named above. */
export function AutoRow() {
	const { setting, effective } = useAgentChoice();
	const update = useUpdateHarnessSettings();
	const auto = setting === "auto";
	const s = settingOf("models.auto");
	return (
		<SettingRow
			label={<label htmlFor="harness-auto">{s.label}</label>}
			description={s.sentence}
			testId={s.anchor}
		>
			<Switch
				id="harness-auto"
				checked={auto}
				disabled={update.isPending || (auto && !effective)}
				onCheckedChange={(on) =>
					update.mutate({
						harness: on ? "auto" : ((effective?.id as HarnessId) ?? "auto"),
					})
				}
				data-testid="harness-auto"
			/>
		</SettingRow>
	);
}

/** Runs a restart cut off carry on when PrismaLens starts again (#981); absent is on, and only the host changes it. */
function ResumeAfterRestartRow() {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const hostOnly = settings?.canEditRuntime === false;
	const s = settingOf("agent.resumeAfterARestart");
	return (
		<SettingRow
			label={<label htmlFor="harness-resume-after-restart">{s.label}</label>}
			description={
				hostOnly
					? "Only the computer running PrismaLens can change this."
					: s.sentence
			}
			testId={s.anchor}
		>
			<Switch
				id="harness-resume-after-restart"
				checked={settings?.resumeAfterRestart !== false}
				disabled={update.isPending || hostOnly}
				onCheckedChange={(resumeAfterRestart) =>
					update.mutate({ resumeAfterRestart })
				}
				data-testid="harness-resume-after-restart"
			/>
		</SettingRow>
	);
}

/** How long an alert's or a schedule's turn may run (#1334); a person's thread has no limit. */
function UnattendedTurnLimitRow() {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const minutes =
		settings?.unattendedTurnMinutes ?? UNATTENDED_TURN_DEFAULT_MINUTES;
	// One save at a time, in click order: the server merges each save into what it last read.
	const saves = useRef<Promise<unknown>>(Promise.resolve());
	const save = (unattendedTurnMinutes: UnattendedTurnMinutes | null) => {
		saves.current = saves.current
			.then(() => update.mutateAsync({ unattendedTurnMinutes }))
			.catch(() => undefined);
	};
	const s = settingOf("agent.unattendedTurnLimit");
	return (
		<SettingRow
			label={<span id="harness-unattended-turn-limit-label">{s.label}</span>}
			description={s.sentence}
			testId={s.anchor}
			changed={minutes !== UNATTENDED_TURN_DEFAULT_MINUTES}
			onReset={() => save(null)}
			locked={settings?.canEditRuntime === false ? HOST_ONLY : undefined}
		>
			<Select
				value={String(minutes)}
				onValueChange={(v) => save(Number(v) as UnattendedTurnMinutes)}
				disabled={update.isPending || settings?.canEditRuntime === false}
			>
				<SelectTrigger
					aria-labelledby="harness-unattended-turn-limit-label"
					data-testid="harness-unattended-turn-limit"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{UNATTENDED_TURN_MINUTES.map((m) => (
						<SelectItem key={m} value={String(m)}>
							{m < 60
								? `${m} minutes`
								: `${m / 60} ${m === 60 ? "hour" : "hours"}`}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</SettingRow>
	);
}

/** When an alert-started run asks (#1020 R33): refuse at once, or wait in its thread and notify. */
export function AlertAsksRow() {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const s = settingOf("permissions.whenAnAlertRunAsks");
	return (
		<SettingRow
			label={<span id="harness-alert-asks-label">{s.label}</span>}
			description={s.sentence}
			testId={s.anchor}
			changed={settings?.alertAsks === "wait"}
			onReset={() => update.mutate({ alertAsks: "decide" })}
			locked={settings?.canEditRuntime === false ? HOST_ONLY : undefined}
		>
			<Select
				value={settings?.alertAsks ?? "decide"}
				onValueChange={(v) =>
					update.mutate({ alertAsks: v as "decide" | "wait" })
				}
				disabled={update.isPending || settings?.canEditRuntime === false}
			>
				<SelectTrigger
					aria-labelledby="harness-alert-asks-label"
					data-testid="harness-alert-asks"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="decide">Decide for me</SelectItem>
					<SelectItem value="wait">Wait for me</SelectItem>
				</SelectContent>
			</Select>
		</SettingRow>
	);
}

/** R41 (#1020): alert and schedule runs get no GitHub token unless the host turns this on. */
export function UnattendedGithubRow() {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const on = settings?.unattendedGithub === true;
	const [confirming, setConfirming] = useState(false);
	const s = settingOf("permissions.keepTheGithubToken");
	return (
		<SettingRow
			label={<label htmlFor="harness-unattended-github">{s.label}</label>}
			description={
				<>
					{on
						? "Alert and schedule runs keep it. "
						: "Only threads you start. "}
					<span
						className="text-warn"
						data-testid="harness-unattended-github-risk"
					>
						Risk: a run nobody watches can push and comment as you.
					</span>
				</>
			}
			testId={s.anchor}
			changed={on}
			onReset={() => update.mutate({ unattendedGithub: false })}
			locked={settings?.canEditRuntime === false ? HOST_ONLY : undefined}
		>
			<Switch
				id="harness-unattended-github"
				checked={on}
				disabled={update.isPending || settings?.canEditRuntime === false}
				onCheckedChange={(unattendedGithub) =>
					unattendedGithub
						? setConfirming(true)
						: update.mutate({ unattendedGithub })
				}
				data-testid="harness-unattended-github"
			/>
			<RiskConfirm
				open={confirming}
				onOpenChange={setConfirming}
				title="Let unattended runs keep the GitHub token?"
				risk="Alert and schedule runs could push branches, open pull requests and comment as you, with nobody watching."
				confirmLabel="Keep the token"
				onConfirm={() => update.mutate({ unattendedGithub: true })}
				testId="harness-unattended-github-confirm"
			/>
		</SettingRow>
	);
}

/** Strict mode (#817): agents get named variables only, not the user's environment. */
function StrictEnvRow() {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const on = settings?.strictEnv === true;
	const s = settingOf("agent.onlyPassNamedVariables");
	return (
		<SettingRow
			label={<label htmlFor="harness-strict-env">{s.label}</label>}
			description={
				on
					? "Agents get the basics (PATH, home, locale, proxy and certificates), their provider keys and the variables set on each agent"
					: "Threads you start get your environment, minus PrismaLens's own secrets. Alert and schedule runs always get named variables only"
			}
			testId={s.anchor}
		>
			<Switch
				id="harness-strict-env"
				checked={on}
				disabled={update.isPending || settings?.canEditRuntime === false}
				onCheckedChange={(strictEnv) => update.mutate({ strictEnv })}
				data-testid="harness-strict-env"
			/>
		</SettingRow>
	);
}

/**
 * One agent on this machine. One state word from the server's last check, its
 * account and version, and at most one note, like a source (#848); the whole
 * row opens the agent's page.
 */
function AgentRow({
	job,
	harness,
	inUse,
}: {
	job?: ReturnType<typeof useManagedJobs>[number];
	harness: HarnessStatus;
	inUse: boolean;
}) {
	const harnessId = harness.id as HarnessId;
	const checkHarness = useCheckHarness();
	const checking = checkHarness.isPending;
	const outcome = harness.checked?.outcome ?? null;
	const account = accountLine(harness);
	const forNewRuns = useForNewRuns(harness);
	const version = harness.installed ? versionText(harness) : null;

	// The sign-in step sits under its own line, so a narrow row keeps the name readable.
	const signIn = outcome === "sign-in-needed" && !harness.off;
	const note =
		harness.replacementNotice ??
		(harness.windowsOnlyPath
			? `Windows install at ${harness.windowsOnlyPath}; can't run in WSL`
			: signIn
				? signInNext(harness, "Check")
				: inUse
					? "Used by the next run"
					: null);

	return (
		<Row
			key={harness.id}
			className={cn("relative", harness.off && "opacity-60")}
			testId={`harness-row-${harness.id}`}
			lead={<AgentMark id={harness.id} className="size-5" />}
			label={
				<span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<Link
						to="/settings"
						search={{ tab: "agent", agent: harnessId }}
						className="after:absolute after:inset-0"
						data-testid={`harness-open-${harness.id}`}
					>
						{harness.label}
					</Link>
					<StatePill
						word={
							checking
								? { text: "Checking", tone: "neutral" }
								: agentState(harness)
						}
						testId={`harness-check-result-${harness.id}`}
					/>
				</span>
			}
			meta={
				(job ||
					note ||
					account ||
					version ||
					harness.checked ||
					checkHarness.error) && (
					<span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 whitespace-normal">
						{job && (
							<span role="status" data-testid="agent-install-status">
								{installText(job)}
							</span>
						)}
						{account && (
							<span data-testid={`harness-account-${harness.id}`}>
								{account.label}
							</span>
						)}
						{version && (
							<span
								className="font-mono text-text-3"
								data-testid={`harness-version-${harness.id}`}
							>
								{version}
							</span>
						)}
						{note && (
							<span data-testid={`harness-note-${harness.id}`}>{note}</span>
						)}
						<CheckTimes agent={harness} />
						{signIn && <SignInButton agent={harness} className="max-w-full" />}
						<MutationError error={checkHarness.error} />
					</span>
				)
			}
			trailing={
				<span className="flex items-center gap-1">
					{forNewRuns.canUse && (
						<Button
							variant="ghost"
							size="sm"
							className="relative z-10"
							onClick={forNewRuns.use}
							disabled={forNewRuns.pending}
							data-testid={`harness-use-${harness.id}`}
						>
							Use for new runs
						</Button>
					)}
					{harness.installed && (
						<Hint label={UNSAFE_CHECK_HINT} when={!safeCheck(harnessId)}>
							<Button
								variant="secondary"
								size="sm"
								className="relative z-10"
								onClick={() => checkHarness.mutate({ id: harnessId })}
								disabled={checking}
								data-testid={`harness-check-${harness.id}`}
							>
								{checking ? "Checking" : "Check"}
							</Button>
						</Hint>
					)}
					<ChevronRight className="size-4 text-text-3" aria-hidden />
				</span>
			}
		/>
	);
}

const LIMIT_OPTIONS = [
	{ value: "default", label: "Agent's default" },
	...Array.from({ length: 8 }, (_, i) => ({
		value: String(i + 1),
		label: String(i + 1),
	})),
];

/**
 * Settings → Agents → Sub-agents: the agent's own in-session helpers inside one turn,
 * never threads (#1101 cat 10). Their limits, and what a stopped turn does with them.
 */
export function SubagentsGroup() {
	return (
		<SettingGroup
			title={settingOf("agent.subAgentDepthAndConcurrency").label}
			testId={settingOf("agent.subAgentDepthAndConcurrency").anchor}
		>
			<Pool>
				<SubagentStopRow />
				<RewindSessionRow />
				<SubagentLimitRow
					field="subagentDepth"
					label="Sub-agent depth"
					description="How deep sub-agents may nest"
				/>
				<SubagentLimitRow
					field="subagentConcurrency"
					label="Concurrent sub-agents"
					description="How many run at once"
				/>
			</Pool>
		</SettingGroup>
	);
}

/** When you stop a turn: its running sub-agents stop too, or finish; each agent honours what it can. */
export function SubagentStopRow() {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const { effective } = useAgentChoice();
	const s = settingOf("agent.subagentsOnStop");
	// The entry itself keeps its option values typed; settingOf draws the row.
	const { options } = subagentsOnStop;
	const fallback = options[0].value;
	const value = settings?.subagentsOnStop ?? fallback;
	const facts = effective
		? HARNESS_REGISTRY[effective.id as HarnessId]?.facts?.subagentsOnStop?.value
		: undefined;
	const honoured = !facts || facts[value];
	return (
		<SettingRow
			label={<span id="harness-subagents-stop-label">{s.label}</span>}
			description={
				facts && effective
					? `For ${effective.label}. ${facts.note}`
					: s.sentence
			}
			testId={s.anchor}
			changed={value !== fallback}
			onReset={() => update.mutate({ subagentsOnStop: fallback })}
			locked={settings?.canEditRuntime === false ? HOST_ONLY : undefined}
		>
			<span className="flex items-center gap-2">
				{!honoured && (
					<span
						className="text-meta text-warn"
						data-testid="harness-subagents-stop-unhonoured"
					>
						Not on {effective?.label}
					</span>
				)}
				<Select
					value={value}
					onValueChange={(v) =>
						update.mutate({
							subagentsOnStop: v as (typeof options)[number]["value"],
						})
					}
					disabled={update.isPending || settings?.canEditRuntime === false}
				>
					<SelectTrigger
						aria-labelledby="harness-subagents-stop-label"
						data-testid="harness-subagents-stop"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{options.map((o) => (
							<SelectItem
								key={o.value}
								value={o.value}
								disabled={!!facts && !facts[o.value]}
							>
								{o.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</span>
		</SettingRow>
	);
}

/** When you edit a sent message: keep the agent's session up to it, or replay; the agent's fact says which it can (#1193). */
export function RewindSessionRow() {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const { effective } = useAgentChoice();
	const s = settingOf("agent.rewindSession");
	const { options } = rewindSession;
	const fallback = options[0].value;
	const value = settings?.rewindSession ?? fallback;
	const forks =
		effective &&
		HARNESS_REGISTRY[effective.id as HarnessId]?.facts?.rewindVia?.value ===
			"fork-at-message";
	return (
		<SettingRow
			label={<span id="harness-rewind-session-label">{s.label}</span>}
			description={
				effective && !forks
					? `For ${effective.label}: always a new session with the conversation so far; it can't cut its session at a message.`
					: s.sentence
			}
			testId={s.anchor}
			changed={value !== fallback}
			onReset={() => update.mutate({ rewindSession: fallback })}
		>
			<Select
				value={value}
				onValueChange={(v) =>
					update.mutate({
						rewindSession: v as (typeof options)[number]["value"],
					})
				}
				disabled={update.isPending}
			>
				<SelectTrigger
					aria-labelledby="harness-rewind-session-label"
					data-testid="harness-rewind-session"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map((o) => (
						<SelectItem key={o.value} value={o.value}>
							{o.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</SettingRow>
	);
}

/** Which limits an agent applies through a documented key of its own (the registry's `subagentLimits`). */
export function subagentKeys(id: HarnessId): {
	depth: boolean;
	concurrency: boolean;
} {
	const keys = HARNESS_REGISTRY[id]?.subagentLimits;
	return { depth: !!keys?.depth, concurrency: !!keys?.concurrency };
}

export function SubagentLimitRow({
	field,
	label,
	description,
}: {
	field: "subagentDepth" | "subagentConcurrency";
	label: string;
	description: string;
}) {
	const { data: settings } = useHarnessSettings();
	const update = useUpdateHarnessSettings();
	const { effective } = useAgentChoice();
	const id = `harness-${field}`;
	// The rows follow the next run's agent: one without a key would ignore the value.
	const keyed =
		!effective ||
		subagentKeys(effective.id as HarnessId)[
			field === "subagentDepth" ? "depth" : "concurrency"
		];
	return (
		<SettingRow
			label={<span id={`${id}-label`}>{label}</span>}
			description={
				effective ? `For ${effective.label}. ${description}` : description
			}
			testId={`${id}-row`}
			changed={settings?.[field] != null}
			onReset={() => update.mutate({ [field]: null })}
			locked={settings?.canEditRuntime === false ? HOST_ONLY : undefined}
		>
			{keyed ? (
				<LimitSelect
					id={id}
					value={settings?.[field]}
					disabled={update.isPending || settings?.canEditRuntime === false}
					onChange={(v) => update.mutate({ [field]: v })}
				/>
			) : (
				<span className="text-meta text-text-3" data-testid={`${id}-agent`}>
					Set by the agent
				</span>
			)}
		</SettingRow>
	);
}

function LimitSelect({
	id,
	value,
	disabled,
	onChange,
}: {
	id: string;
	value: number | undefined;
	disabled: boolean;
	onChange: (value: number | null) => void;
}) {
	return (
		<Select
			value={value ? String(value) : "default"}
			onValueChange={(v) => onChange(v === "default" ? null : Number(v))}
			disabled={disabled}
		>
			<SelectTrigger aria-labelledby={`${id}-label`} data-testid={id}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{LIMIT_OPTIONS.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** The Agents header as the `agent.list` surface: Update all once two or more agents show Update (#1180). */
function AgentListActions({
	agents,
	children,
}: {
	agents: HarnessStatus[];
	children: ReactNode;
}) {
	const ctx = useAgentListCtx(agents);
	return (
		<Surface id="agent.list" ctx={ctx}>
			<span className="flex flex-wrap items-center gap-2">
				<UpdateAllButton agents={agents} />
				{children}
			</span>
		</Surface>
	);
}
