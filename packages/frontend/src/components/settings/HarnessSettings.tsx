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
import {
	useAgentUpdates,
	useManagedJobs,
} from "@/lib/api/hooks/use-managed-agents";
import { AddAgentDialog } from "./AddAgentDialog";
import { agentState, testedHint, versionText } from "./AgentDetail";
import { UpdateAllButton, useAgentListCtx } from "./AgentLines";
import {
	CheckAllButton,
	CheckTimes,
	safeCheck,
	UNSAFE_CHECK_HINT,
} from "./agent-checks";
import { installText } from "./install-text";
import { SharedSetOffer } from "./SharedSetOffer";
import { SignInButton } from "./SignInButton";
import { accountLine, useForNewRuns } from "./use-for-new-runs";

export { testedHint, versionText };

const HOST_ONLY = "Only the computer running PrismaLens can change this.";

import { settingOf } from "@/components/kit/registry";
import { Surface } from "@/components/kit/Surface";
import { AdvancedFold } from "@/components/shared/AdvancedFold";
import { Confirm } from "@/components/shared/Confirm";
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
/** The agents on this computer, and Add agent. */
export function AgentList({ add }: { add?: boolean } = {}) {
	const jobs = useManagedJobs();
	const discovery = useAgentUpdates();
	const updates = discovery.data?.rows.filter((row) => row.update);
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
								hasUpdate={!!updates?.some((row) => row.agent === harness.id)}
								inUse={selection?.harness === harness.id}
							/>
						))}
					</Pool>
				)}
				{discovery.isError && (
					<p role="alert" data-testid="harness-updates-error">
						Couldn't check for agent updates.{" "}
						<Button
							variant="text"
							size="sm"
							onClick={() => void discovery.refetch()}
						>
							Retry
						</Button>
					</p>
				)}
			</SettingGroup>
		</div>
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

/**
 * One agent on this machine. One state word from the server's last check, its
 * account and version, and at most one note, like a source (#848); the whole
 * row opens the agent's page.
 */
function AgentRow({
	job,
	harness,
	hasUpdate,
	inUse,
}: {
	job?: ReturnType<typeof useManagedJobs>[number];
	harness: HarnessStatus;
	hasUpdate: boolean;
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
					hasUpdate ||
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
						{hasUpdate && (
							<span data-testid={`harness-update-${harness.id}`}>
								Update available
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

/** Which limits an agent applies through a documented key of its own (the registry's `subagentLimits`). */
export function subagentKeys(id: HarnessId): {
	depth: boolean;
	concurrency: boolean;
} {
	const keys = HARNESS_REGISTRY[id]?.subagentLimits;
	return { depth: !!keys?.depth, concurrency: !!keys?.concurrency };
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
