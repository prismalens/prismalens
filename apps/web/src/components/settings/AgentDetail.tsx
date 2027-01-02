// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One agent's page under Settings → Agent (#907): its models (show, star,
 * order, add), what it runs (binary path, config folder) and the variables
 * passed only to it. Runtime fields are the host's alone (decision 11).
 */

import {
	type CustomModel,
	customModelsOf,
	type HarnessStatus,
	RUNTIME_HOST_ONLY,
} from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import { Link } from "@tanstack/react-router";
import {
	ArrowDown,
	ArrowLeft,
	ArrowUp,
	Heart,
	Pencil,
	Star,
	X,
} from "lucide-react";
import {
	type FormEvent,
	type ReactElement,
	type SyntheticEvent,
	useRef,
	useState,
} from "react";
import { parse } from "shell-quote";
import { AgentMark } from "@/components/agent/AgentMark";
import {
	agentCurrentModel,
	modelName,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { accountStop, providerState } from "@/components/agent/agent-choice";
import {
	agentModels,
	filterModels,
	isFavourite,
	isFoldedId,
	modelLabels,
	move,
	providerOf,
	toggleFavourite,
} from "@/components/agent/model-list";
import { fact } from "@/components/kit/fact";
import { Mark } from "@/components/kit/Mark";
import { settingOf } from "@/components/kit/registry";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { Confirm } from "@/components/shared/Confirm";
import { Hint } from "@/components/shared/Hint";
import { InlineCode } from "@/components/shared/InlineCode";
import { Mono } from "@/components/shared/Mono";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Loading } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AgentLimitsRow } from "@/components/usage/UsageLimitsPanel";
import { agentFacts, hasSavedLegacySetup } from "@/lib/agent-facts";
import {
	useCheckHarness,
	useHarnesses,
	useHarnessSettings,
	useUpdateHarnessSettings,
} from "@/lib/api/hooks";
import {
	failedCheckLabel,
	notSignedIn,
	protocolRefusal,
	signInNext,
} from "@/lib/failure-words";
import { stopCause } from "@/lib/stop-causes";
import { cn } from "@/lib/utils";
import { AgentInstances, instanceState } from "./AgentInstances";
import { AccountButtons, UpdateButton, useAgentCtx } from "./AgentLines";
import { AgentLoadout } from "./AgentLoadout";
import { AgentProgram } from "./AgentProgram";
import { CheckTimes, safeCheck, UNSAFE_CHECK_HINT } from "./agent-checks";
import { EnvVarNotes, envStateWord } from "./agent-env";
import { CustomModelDialog } from "./CustomModelDialog";
import { SignInButton } from "./SignInButton";
import { CredentialChip, StatePill, type Word } from "./source-words";
import { accountLine, useForNewRuns } from "./use-for-new-runs";

/**
 * The version the last check read beside the tested one, so neither reads as the
 * other (#818 w5-31). Behind a shipped adapter, the agent CLI's own version.
 */
export function versionText(h: HarnessStatus): string | null {
	const cli = h.checked?.companionVersion ?? null;
	const ran = cli ?? h.checked?.version ?? null;
	const tested = cli
		? (h.tested?.companion ?? null)
		: (h.tested?.version ?? null);
	if (ran && tested && h.versionVsTested === "older")
		return `${ran}, older than tested ${tested}`;
	if (ran && tested) return `${ran}, tested with ${tested}`;
	// No CLI version on record for the test run, so name the adapter's (#831 w6-3).
	if (cli && h.tested) return `${cli}, adapter tested with ${h.tested.version}`;
	if (ran) return ran;
	const t = h.tested;
	return t ? `tested with ${t.companion ?? t.version}` : null;
}

/** The version note's hover line; behind a shipped adapter it names both the CLI and the adapter. */
export function testedHint(h: HarnessStatus): string {
	const t = h.tested;
	if (!t) return "No compatibility run yet";
	if (t.companion)
		return `PrismaLens was tested with ${h.label} ${t.companion} through its adapter ${t.version}`;
	if (h.checked?.companionVersion)
		return `PrismaLens was tested with its adapter ${t.version}`;
	return `PrismaLens was tested with ${t.version}`;
}

/** An agent's one state word, from its install and the server's last check (#848's words for a source). */
export function agentState(h: HarnessStatus, model?: string | null): Word {
	const outcome = h.checked?.outcome ?? null;
	if (h.off) return { text: "Off", tone: "neutral" };
	if (h.windowsOnlyPath) return { text: "Can't run in WSL", tone: "warn" };
	const stop = outcome === "answers-acp" ? accountStop(h, model) : undefined;
	if (stop) return { text: stopCause(stop.mode).name, tone: "warn" };
	if (
		h.readiness &&
		(!model ||
			!["ready", "login-unread", "sign-in-needed", "account-stopped"].includes(
				h.readiness.state,
			))
	)
		return instanceState(h);
	if (!h.installed) return { text: "Not installed", tone: "warn" };
	if (outcome === "answers-acp") {
		const login = providerState(h, model);
		if (login === "signed-out") return { text: "Sign-in needed", tone: "warn" };
		if (login === "unchecked")
			return { text: "Sign-in not checked", tone: "neutral" };
		return { text: "Ready", tone: "ok" };
	}
	if (outcome === "sign-in-needed")
		return { text: "Sign-in needed", tone: "warn" };
	if (outcome) return { text: failedCheckLabel(h.checked), tone: "danger" };
	return { text: "Not checked yet", tone: "neutral" };
}

/** What the agent takes from PrismaLens, as the last check read it (r4 R4.1 rev, R4.2, R4.3). */
export function capabilities(h: HarnessStatus): string {
	const model =
		h.modelVia === "acp"
			? "Takes a model over ACP."
			: agentFacts(h.id)?.picksOwnModel
				? "Uses its own model."
				: "Model: pending a check.";
	const answered = h.checked?.outcome === "answers-acp" ? h.checked : null;
	const effort = answered?.effort
		? ` Effort over ACP: ${answered.effort.values.join(", ")}.`
		: "";
	const images = answered
		? ` Images: ${answered.images ? "yes" : "no"}.`
		: " Images: not checked yet.";
	return `${model}${effort}${images}`;
}

/** The server's refusal, as the words under the field. */
export function errorText(error: unknown): string | null {
	if (!error) return null;
	return error instanceof Error ? error.message : String(error);
}

/** Check; on an agent with no safe check its hint says the session may run the agent's own code (#1180 R1). */
function CheckButton({
	safe,
	pending,
	onCheck,
}: {
	safe: boolean;
	pending: boolean;
	onCheck: () => void;
}) {
	const button = (
		<Button
			variant="secondary"
			size="sm"
			disabled={pending}
			onClick={onCheck}
			data-testid="agent-detail-check"
		>
			{pending ? "Checking" : "Check"}
		</Button>
	);
	return safe ? button : <Hint label={UNSAFE_CHECK_HINT}>{button}</Hint>;
}

export function AgentDetail({ id }: { id: HarnessId }) {
	const { data, isLoading } = useHarnesses();
	const agent = data?.harnesses.find((h) => h.id === id);
	const check = useCheckHarness(id);
	const checking = check.isPending || !!agent?.checking;
	if (isLoading) return <Loading rows={5} />;
	const checked = agent?.checked;
	const refusal =
		agent && checked?.outcome === "failed-to-start"
			? protocolRefusal(
					agent,
					checked.detail,
					checked.version,
					checked.adapterPath,
				)
			: null;
	const rulesNote = agentFacts(id)?.permissionRulesNote;
	const successor = agentFacts(agentFacts(id)?.legacy?.successor);
	const account = agent ? accountLine(agent) : null;
	return (
		<div data-testid="agent-detail">
			<Link
				to="/settings"
				search={{ tab: "agent" }}
				className="mb-4 inline-flex items-center gap-1.5 text-body text-text-2 hover:text-text-1"
				data-testid="agent-detail-back"
			>
				<ArrowLeft className="size-4" aria-hidden />
				Agent
			</Link>
			{!agent ? (
				<p className="text-body text-text-2">This agent is not known here.</p>
			) : (
				<>
					<AgentSurface agent={agent}>
						<div className="mb-3 flex min-w-0 flex-wrap items-center gap-3">
							<AgentMark id={agent.id} size="title" />
							<h2
								className="text-title font-semibold text-text-1"
								data-testid="agent-detail-title"
							>
								{agent.label}
							</h2>
							<StatePill
								word={
									checking
										? { text: "Checking", tone: "neutral" }
										: agentState(agent)
								}
								testId="agent-detail-state"
							/>
							{agent.installed && versionText(agent) && (
								<Hint label={testedHint(agent)} meta={agent.tested?.date}>
									<span
										className="font-mono text-meta text-text-3"
										data-testid={`harness-tested-${agent.id}`}
									>
										{versionText(agent)}
									</span>
								</Hint>
							)}
							<span className="flex-1" />
							<SignInButton agent={agent} />
							<UpdateButton agent={agent} />
							{!agent.replacementNotice && (
								<CheckButton
									safe={safeCheck(id)}
									pending={checking}
									onCheck={() => check.mutate({ id })}
								/>
							)}
							<AgentMore agent={agent} />
						</div>
					</AgentSurface>
					<div className="mb-6 flex flex-col gap-1 text-body text-text-2">
						{checked && <CheckTimes agent={agent} />}
						{agent.readiness?.shared && (
							<p>
								Shared with your {agent.label} sign-in on this computer. Signing
								out here signs it out there too.
							</p>
						)}
						{refusal ? (
							<>
								<p data-testid="agent-detail-check-line">{refusal.text}</p>
								<p className="text-text-3">{refusal.raw}</p>
							</>
						) : (
							checked && (
								<p data-testid="agent-detail-check-line">
									{checked.outcome !== "sign-in-needed"
										? checked.detail
										: checked.signInMethods?.length
											? checked.signInMethods.join(", ")
											: `${notSignedIn(agent.label).what} ${signInNext(agent, "Check")}`}
								</p>
							)
						)}
						{account && (
							<div
								className="flex flex-wrap items-center gap-2"
								data-testid="agent-detail-account"
							>
								<span className="text-text-1">{account.label}</span>
								{account.email && (
									<span className="text-text-3">{account.email}</span>
								)}
								<AccountButtons agent={agent} />
							</div>
						)}
						{agent.installed && <AgentLimitsRow agent={agent.id} />}
						{checked?.lastTry && (
							// Shown in the line itself, so a keyboard reaches it with no hint to focus.
							<p className="text-warn" data-testid="agent-detail-last-try">
								Last check timed out
								<span className="ml-2 text-text-3">
									{checked.lastTry.detail} ·{" "}
									{new Date(checked.lastTry.at).toLocaleString()}
								</span>
							</p>
						)}
						{agent.installed ? (
							// app.css's `code` chip is unlayered, so it outranks a plain utility.
							<p
								className="[&_code]:bg-transparent! [&_code]:p-0!"
								data-testid="agent-detail-capabilities"
							>
								{capabilities(agent)} <InlineCode text={agent.loginHint} />
							</p>
						) : agent.replacementNotice && successor ? (
							<p>
								{agent.replacementNotice}{" "}
								<Link
									className="underline"
									to="/settings"
									search={{ tab: "agent", agent: successor.id }}
								>
									{successor.label} settings
								</Link>
							</p>
						) : (
							agent.install && <Mono>{agent.install}</Mono>
						)}
						{rulesNote && (
							<p
								className="text-meta text-text-3"
								data-testid={`harness-${agent.id}-asks`}
							>
								{rulesNote}
							</p>
						)}
					</div>
					{agentFacts(id)?.managed && (
						<AgentProgram key={id} id={id} agent={agent} />
					)}
					<UseGroup agent={agent} />
					{agent.installed && <AgentInstances agent={agent} />}
					{agent.installed && <AgentLoadout agent={agent} />}
					{agent.modelVia === "acp" && <ModelsSection agent={agent} />}
					<SettingGroup title="Runtime" testId="agent-runtime">
						<RuntimeFields id={id} />
					</SettingGroup>
					<SettingGroup title="Environment" testId="agent-environment">
						<EnvironmentRows id={id} />
					</SettingGroup>
				</>
			)}
		</div>
	);
}

/** The header as the `agent.detail` surface: right-click lists the agent's own lines (#1180). */
function AgentSurface({
	agent,
	children,
}: {
	agent: HarnessStatus;
	children: ReactElement;
}) {
	return (
		<Surface id="agent.detail" ctx={useAgentCtx(agent)}>
			{children}
		</Surface>
	);
}

/** The header's ⋯, shown only while the agent has a line to offer. */
function AgentMore({ agent }: { agent: HarnessStatus }) {
	const ctx = useAgentCtx(agent);
	if (!Object.values(ctx.facts.is ?? {}).some(Boolean)) return null;
	return <SurfaceMore id="agent.detail" ctx={ctx} />;
}

/**
 * On or off, and Remove from list for an agent listed only because Add agent saved it (#1171).
 * Off keeps every setting; auto and new runs skip it.
 */
/** Shown only where this agent's clean profile holds here (#1180 §3.4). */
function CleanProfileRow({
	on,
	pending,
	onChange,
}: {
	on: boolean;
	pending: boolean;
	onChange: (on: boolean) => void;
}) {
	const s = settingOf("agent.cleanProfile");
	const canEdit = useCanEditRuntime();
	return (
		<SettingRow
			label={<label htmlFor="agent-clean-profile">{s.label}</label>}
			description={s.sentence}
			testId={s.anchor}
			locked={canEdit ? undefined : RUNTIME_HOST_ONLY}
		>
			<Switch
				id="agent-clean-profile"
				checked={on}
				disabled={pending || !canEdit}
				onCheckedChange={onChange}
				data-testid="agent-clean-profile"
			/>
		</SettingRow>
	);
}

function UseGroup({ agent }: { agent: HarnessStatus }) {
	const id = agent.id as HarnessId;
	const settings = useHarnessSettings().data;
	const update = useUpdateHarnessSettings();
	const selected = useHarnesses().data?.selection?.harness;
	// The effective selection keeps the row listed too, an env pin included.
	const chosen = settings?.harness === id || selected === id;
	const forNewRuns = useForNewRuns(agent);
	const onlyAdded =
		agent.added &&
		!agent.installed &&
		!agent.off &&
		!chosen &&
		!hasSavedLegacySetup(agent, settings?.models?.[id]) &&
		!settings?.binaryPaths?.[id] &&
		!agentFacts(id)?.commandSetByUser;
	return (
		<SettingGroup title="Use" testId="agent-use">
			<Pool>
				<SettingRow
					label={<label htmlFor="agent-detail-on">Use this agent</label>}
					description="Off keeps its settings. Running work finishes."
					testId="agent-detail-use"
				>
					<Switch
						id="agent-detail-on"
						checked={!agent.off}
						disabled={update.isPending}
						onCheckedChange={(on) => update.mutate({ off: { [id]: !on } })}
						data-testid="agent-detail-on"
					/>
				</SettingRow>
				{agent.cleanProfile?.offered && (
					<CleanProfileRow
						on={agent.cleanProfile.on}
						pending={update.isPending}
						onChange={(on) => update.mutate({ cleanProfile: { [id]: on } })}
					/>
				)}
				{agent.runnable && (
					<SettingRow
						label="Use for new runs"
						description={
							forNewRuns.pinned
								? `New runs start on ${agent.label}.`
								: "Every run you start takes this agent, until you pick another."
						}
						testId="agent-detail-default"
					>
						<Button
							variant="secondary"
							size="sm"
							disabled={!forNewRuns.canUse || forNewRuns.pending}
							onClick={forNewRuns.use}
							data-testid="agent-detail-use-for-new-runs"
						>
							{forNewRuns.pinned ? "In use" : "Use for new runs"}
						</Button>
					</SettingRow>
				)}
				{onlyAdded && (
					<SettingRow
						label="Remove from list"
						description={
							agentFacts(id)?.legacy
								? "It returns when PrismaLens finds its original CLI."
								: "Add agent brings it back"
						}
						testId="agent-detail-remove"
					>
						<Button
							variant="secondary"
							size="sm"
							disabled={update.isPending}
							onClick={() => update.mutate({ added: { [id]: false } })}
							data-testid="agent-detail-remove-button"
						>
							Remove from list
						</Button>
					</SettingRow>
				)}
			</Pool>
		</SettingGroup>
	);
}

/** The Models group's line: what a run with none picked uses, by its name (#907). */
export function modelsLine(
	agent: HarnessStatus,
	starred: string | undefined,
): string {
	if (starred)
		return `A run with no model picked uses the starred one, ${modelName(agent, starred) ?? starred}.`;
	const current = agentCurrentModel(agent);
	return current
		? `Nothing starred: a run with no model picked uses ${current.name}, the model ${agent.label} reports.`
		: "Star the model a run uses when none is picked.";
}

/** Show or hide, star, reorder and add models; one PATCH per change (#907 decision 2). */
export function ModelsSection({ agent }: { agent: HarnessStatus }) {
	const id = agent.id as HarnessId;
	const { customModels, hiddenModels, modelOrder, models } = useAgentChoice();
	const favourites = useHarnessSettings().data?.favourites ?? [];
	const update = useUpdateHarnessSettings();
	const stored = customModels[id] ?? [];
	const custom = customModelsOf(stored);
	const idOf = (m: string | CustomModel) => (typeof m === "string" ? m : m.id);
	const [editing, setEditing] = useState<CustomModel | null>(null);
	const hidden = hiddenModels[id] ?? [];
	const list = agentModels(agent, {
		custom,
		order: modelOrder[id],
		hidden,
	});
	const saved = models[id];
	const unconfirmed =
		saved && !isFoldedId(agent, saved) && !list.some((m) => m.id === saved)
			? saved
			: null;
	const ids = list.map((m) => m.id);
	const shown = list.filter((m) => !m.hidden).length;
	const [query, setQuery] = useState("");
	const nameOf = (m: string) =>
		custom.find((c) => c.id === m)?.name || (modelName(agent, m) ?? m);
	const visible = filterModels(
		list.map((m) => ({
			...m,
			name: nameOf(m.id),
			provider: providerOf(id, m.id),
		})),
		query,
	);
	const [draft, setDraft] = useState("");
	const [refusal, setRefusal] = useState<string | null>(null);
	const [removing, setRemoving] = useState<string | null>(null);
	// One star per agent: PrismaLens's model for it (#907).
	const starred = (m: string) => models[id] === m;
	const starButton = (model: string) => (
		<button
			type="button"
			disabled={update.isPending}
			aria-label={
				starred(model) ? `Unstar ${nameOf(model)}` : `Star ${nameOf(model)}`
			}
			aria-pressed={starred(model)}
			onClick={() =>
				update.mutate({
					models: { [id]: starred(model) ? null : model },
				})
			}
			className="inline-flex size-6 items-center justify-center rounded-[4px] text-text-3 hover:bg-surface-4 max-md:size-12 pointer-coarse:size-12"
			data-testid="agent-model-star"
		>
			<Star
				className={cn("size-3.5", starred(model) && "fill-warn text-warn")}
			/>
		</button>
	);
	// Its own mutation: a removal waits for `update`, whose reply holds the list it filters.
	const removal = useUpdateHarnessSettings("The Remove dialog shows it");
	const edit = useUpdateHarnessSettings("The model's dialog shows it");
	const setHidden = (next: string[]) =>
		update.mutate({ hiddenModels: { [id]: next.length ? next : null } });
	const add = (e: FormEvent) => {
		e.preventDefault();
		const model = draft.trim();
		if (!model) return;
		if (ids.includes(model)) {
			setRefusal(`${model} is already in the list.`);
			return;
		}
		setRefusal(null);
		update.mutate(
			{ customModels: { [id]: [...stored, model] } },
			{ onSuccess: () => setDraft("") },
		);
	};
	return (
		<SettingGroup
			title="Models"
			testId="agent-models"
			actions={
				<span className="flex items-center gap-3 text-meta text-text-3">
					<span data-testid="agent-models-count">
						{shown} of {list.length} shown
					</span>
					{list.length > 0 && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setHidden(shown > 0 ? ids : [])}
							data-testid="agent-models-toggle-all"
						>
							{shown > 0 ? "Hide all" : "Show all"}
						</Button>
					)}
				</span>
			}
			description={[modelsLine(agent, models[id]), agent.models.note]
				.filter(Boolean)
				.join(" ")}
		>
			{list.length > 0 && (
				<Input
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="Filter models"
					aria-label="Filter models"
					className="mb-2 h-8 w-72 max-md:w-full"
					data-testid="agent-models-filter"
				/>
			)}
			<Pool>
				{unconfirmed && (
					<Row
						testId={`agent-model-${unconfirmed}`}
						label={nameOf(unconfirmed)}
						meta={`Not confirmed for ${agent.label}`}
						lead={starButton(unconfirmed)}
					/>
				)}
				{visible.map((m) => {
					const name = m.name;
					const i = ids.indexOf(m.id);
					const favourite = isFavourite(favourites, id, m.id);
					const labels = modelLabels(agent.id, m.id, {
						custom: custom.find((c) => c.id === m.id),
						speed: agent.modelFacts?.[m.id]?.speed?.name,
					});
					return (
						<Row
							key={m.id}
							testId={`agent-model-${m.id}`}
							lead={starButton(m.id)}
							label={
								<span className="flex min-w-0 flex-wrap items-center gap-x-2">
									<span {...fact("model")}>{name}</span>
									{labels.map((l) => (
										<span
											key={l.label}
											className="text-meta font-normal text-text-3"
										>
											<Mark
												id="modelCapability"
												state={l.label}
												word={l.word}
												testId={`agent-model-label-${l.label}`}
											>
												{l.word}
											</Mark>
										</span>
									))}
									{m.custom && (
										<span className="text-meta font-normal text-text-3">
											Added by you
										</span>
									)}
								</span>
							}
							meta={<Mono>{m.id}</Mono>}
							trailing={
								<span className="flex items-center gap-1">
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Favourite ${name}`}
										aria-pressed={favourite}
										// Not `disabled`, which would drop keyboard focus mid-save.
										aria-disabled={update.isPending}
										onClick={() => {
											if (update.isPending) return;
											update.mutate({
												favourites: toggleFavourite(favourites, id, m.id),
											});
										}}
										data-testid="agent-model-favourite"
									>
										<Heart
											className={cn(
												"size-3.5",
												favourite && "fill-current text-text-1",
											)}
										/>
									</Button>
									{m.custom && (
										<Button
											variant="ghost"
											size="icon"
											aria-label={`Edit name and options of ${m.id}`}
											onClick={() =>
												setEditing(
													custom.find((c) => c.id === m.id) ?? { id: m.id },
												)
											}
											data-testid="custom-model-edit"
										>
											<Pencil className="size-3.5" />
										</Button>
									)}
									{m.custom && (
										<Button
											variant="ghost"
											size="icon"
											aria-label={`Remove ${name}`}
											onClick={() => setRemoving(m.id)}
											data-testid="custom-model-remove"
										>
											<X className="size-3.5" />
										</Button>
									)}
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Move ${name} up`}
										disabled={i === 0}
										onClick={() =>
											update.mutate({
												modelOrder: { [id]: move(ids, m.id, -1) },
											})
										}
									>
										<ArrowUp className="size-3.5" />
									</Button>
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Move ${name} down`}
										disabled={i === list.length - 1}
										onClick={() =>
											update.mutate({
												modelOrder: { [id]: move(ids, m.id, 1) },
											})
										}
									>
										<ArrowDown className="size-3.5" />
									</Button>
									<Switch
										checked={!m.hidden}
										aria-label={`Show ${name} in the picker`}
										onCheckedChange={(on) =>
											setHidden(
												on
													? hidden.filter((h) => h !== m.id)
													: [...hidden, m.id],
											)
										}
										data-testid="agent-model-show"
									/>
								</span>
							}
						/>
					);
				})}
				<Row
					testId="agent-model-add"
					label="Add custom model"
					meta="A model your endpoint serves that the agent does not list. PrismaLens never checks it."
					stackOnPhone
					trailing={
						<form onSubmit={add} className="flex items-center gap-2">
							<Input
								value={draft}
								onChange={(e) => setDraft(e.target.value)}
								placeholder="Model id"
								aria-label={`Model id for ${agent.label}`}
								maxLength={200}
								className="h-7 w-44"
								data-testid="custom-model-input"
							/>
							<Button
								type="submit"
								variant="secondary"
								size="sm"
								disabled={!draft.trim() || update.isPending}
								data-testid="custom-model-add"
							>
								Add custom model
							</Button>
						</form>
					}
					below={
						refusal ? (
							<p
								className="text-meta text-danger"
								data-testid="custom-model-error"
							>
								{refusal}
							</p>
						) : undefined
					}
				/>
			</Pool>
			<CustomModelDialog
				model={editing}
				onOpenChange={(open) => !open && setEditing(null)}
				onSave={(next) =>
					edit.mutateAsync({
						customModels: {
							[id]: stored.map((m) =>
								idOf(m) !== next.id
									? m
									: next.name || next.labels
										? next
										: next.id,
							),
						},
					})
				}
			/>
			<Confirm
				open={removing !== null}
				onOpenChange={(open) => !open && setRemoving(null)}
				title="Remove this custom model?"
				description={`${removing ?? ""} leaves the ${agent.label} picker. A run already set to it keeps it until you pick another.`}
				confirmLabel="Remove"
				isLoading={update.isPending}
				onConfirm={() =>
					removal.mutateAsync({
						customModels: {
							[id]: stored.filter((m) => idOf(m) !== removing),
						},
					})
				}
			/>
		</SettingGroup>
	);
}

/** Whether this caller may change what agents run: false on a paired device. */
function useCanEditRuntime(): boolean {
	return useHarnessSettings().data?.canEditRuntime !== false;
}

/** A path field that saves on Enter or blur; empty sends null; the server's refusal shows under it. */
function PathField({
	label,
	description,
	value,
	placeholder,
	onSave,
	testId,
}: {
	label: string;
	description: string;
	value: string;
	placeholder?: string;
	onSave: (
		value: string | null,
		done: { onError: (e: unknown) => void; onSuccess: () => void },
	) => void;
	testId: string;
}) {
	const canEdit = useCanEditRuntime();
	const [draft, setDraft] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const text = draft ?? value;
	const save = () => {
		if (draft === null || draft.trim() === value) return;
		onSave(draft.trim() || null, {
			onError: (e) => setError(errorText(e)),
			onSuccess: () => {
				setError(null);
				setDraft(null);
			},
		});
	};
	return (
		<SettingRow
			label={label}
			description={<span>{canEdit ? description : RUNTIME_HOST_ONLY}</span>}
			testId={testId}
			below={
				error && (
					<MutationError
						error={error}
						className="wrap-anywhere"
						testId={`${testId}-error`}
					/>
				)
			}
		>
			<Input
				value={text}
				readOnly={!canEdit}
				placeholder={placeholder}
				aria-label={label}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={save}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						save();
					}
				}}
				className="h-8 w-72 font-mono"
				data-testid={`${testId}-input`}
			/>
		</SettingRow>
	);
}

/** Arguments as `parseArgs` reads them back; single quotes mean the same in both its modes. */
export const formatArgs = (args: readonly string[]) =>
	args
		.map((a) =>
			/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'"'"'`)}'`,
		)
		.join(" ");

/** Arguments as one line, parsed with shell-quote; an operator or glob is refused. */
export function parseArgs(text: string): string[] | string {
	// `$NAME` stays as written: nothing here expands it, and no shell runs later.
	// In a Windows path a backslash is a separator, never an escape.
	const windows = /(?:^|[\s"'=])(?:[a-z]:\\|\\\\)/i.test(text);
	const tokens = parse(
		text,
		(key) => `$${key}`,
		windows ? { escape: "^" } : undefined,
	);
	if (tokens.some((t) => typeof t !== "string"))
		return "Arguments can't hold shell operators.";
	return tokens as string[];
}

/** Display name, binary path, config directory and launch arguments; for the local agent, its command and arguments (#907 decision 8). */
export function RuntimeFields({ id }: { id: HarnessId }) {
	const { data } = useHarnesses();
	const settings = useHarnessSettings().data;
	const update = useUpdateHarnessSettings(
		"The field or the Remove dialog shows it",
	);
	const canEdit = useCanEditRuntime();
	const [removing, setRemoving] = useState(false);
	const agent = data?.harnesses.find((h) => h.id === id);
	// The promise, not `mutate`'s callbacks: a second field's save drops those of the first.
	const save = (
		patch: Parameters<typeof update.mutateAsync>[0],
		done: { onError: (e: unknown) => void; onSuccess: () => void },
	) => void update.mutateAsync(patch).then(done.onSuccess, done.onError);
	if (!agent) return null;
	const name = (
		<PathField
			label="Display name"
			description="What PrismaLens calls this agent. Empty uses its own name."
			value={settings?.names?.[id] ?? ""}
			placeholder={agentFacts(id)?.label}
			testId="runtime-name"
			onSave={(v, done) => save({ names: { [id]: v } }, done)}
		/>
	);
	if (agentFacts(id)?.commandSetByUser) {
		const local = settings?.localAgent;
		const saveLocal = (
			next: { command?: string; args?: string[] },
			done: { onError: (e: unknown) => void; onSuccess: () => void },
		) => {
			const command = next.command ?? local?.command;
			if (!command) return done.onError(new Error("Set the command first."));
			save(
				{ localAgent: { command, args: next.args ?? local?.args ?? [] } },
				done,
			);
		};
		return (
			<Pool>
				{name}
				<PathField
					label="Command"
					description="The program that speaks ACP on stdio, as a full path."
					value={local?.command ?? ""}
					placeholder="Command"
					testId="runtime-command"
					onSave={(v, done) =>
						v === null
							? done.onError(new Error("Use Remove local agent to clear it."))
							: saveLocal({ command: v }, done)
					}
				/>
				<PathField
					label="Arguments"
					description="Passed to the command as written; no shell runs them."
					value={local ? formatArgs(local.args) : ""}
					placeholder="--acp"
					testId="runtime-args"
					onSave={(v, done) => {
						const args = parseArgs(v ?? "");
						if (typeof args === "string") return done.onError(new Error(args));
						saveLocal({ args }, done);
					}}
				/>
				{local && canEdit && (
					<SettingRow
						label="Remove local agent"
						description="Runs can't pick it until you add it again."
						testId="runtime-remove-local"
					>
						<Button
							variant="secondary"
							size="sm"
							onClick={() => setRemoving(true)}
						>
							Remove local agent
						</Button>
						<Confirm
							open={removing}
							onOpenChange={setRemoving}
							title="Remove the local agent?"
							description="Its command and arguments are forgotten. Its variables stay until you remove them."
							confirmLabel="Remove"
							onConfirm={() => update.mutateAsync({ localAgent: null })}
						/>
					</SettingRow>
				)}
			</Pool>
		);
	}
	const binary = agent.cliBinary || agent.binary;
	return (
		<Pool>
			{name}
			<PathField
				label="Binary path"
				description={`Where ${binary} is. Empty uses PATH.`}
				value={settings?.binaryPaths?.[id] ?? ""}
				placeholder={binary}
				testId="runtime-binary"
				onSave={(v, done) => save({ binaryPaths: { [id]: v } }, done)}
			/>
			{agent.configDir && (
				<PathField
					label="Config directory"
					description={`Sets ${agent.configDir.envKey}. Empty uses ${agent.configDir.shownDefault}.`}
					value={settings?.configDirs?.[id] ?? ""}
					testId="runtime-config-dir"
					onSave={(v, done) => save({ configDirs: { [id]: v } }, done)}
				/>
			)}
			<PathField
				label="Launch arguments"
				description={`Passed to ${binary} as written; no shell runs them.`}
				value={formatArgs(settings?.launchArgs?.[id] ?? [])}
				testId="runtime-launch-args"
				onSave={(v, done) => {
					const args = parseArgs(v ?? "");
					if (typeof args === "string") return done.onError(new Error(args));
					save({ launchArgs: { [id]: args.length ? args : null } }, done);
				}}
			/>
		</Pool>
	);
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Variables the agent reads, each Not set, Key set or From environment; values never read back (#907 decision 9). */
export function EnvironmentRows({ id }: { id: HarnessId }) {
	const { data } = useHarnesses();
	const update = useUpdateHarnessSettings(
		"The line under the field, or the Remove dialog",
	);
	const canEdit = useCanEditRuntime();
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [removing, setRemoving] = useState<string | null>(null);
	const valueField = useRef<HTMLInputElement>(null);
	const agent = data?.harnesses.find((h) => h.id === id);
	const label = agent?.label ?? id;
	const vars = agent?.envVars ?? [];
	// Not a form: Add agent shows these rows inside its own form.
	const add = (e: SyntheticEvent) => {
		e.preventDefault();
		const key = name.trim();
		if (!ENV_NAME.test(key)) {
			setError("Use letters, digits and _, not starting with a digit.");
			return;
		}
		if (!value) return;
		// The promise, not `mutate`'s callbacks: a removal meanwhile drops those.
		void update.mutateAsync({ env: { [id]: { [key]: value } } }).then(
			() => {
				setError(null);
				setName("");
				setValue("");
			},
			(err) => setError(errorText(err)),
		);
	};
	return (
		<>
			<p className="mb-3 text-meta text-text-3" data-testid="env-intro">
				{canEdit
					? `Passed only to ${label}. A value set here is stored encrypted, never shown again, and wins over the one PrismaLens inherits from the environment it runs in.`
					: RUNTIME_HOST_ONLY}
			</p>
			<Pool>
				{vars.map((v) => (
					<Row
						key={v.name}
						testId={`env-row-${v.name}`}
						label={<Mono>{v.name}</Mono>}
						meta={
							<CredentialChip
								text={envStateWord(v.state)}
								testId={`env-state-${v.name}`}
							/>
						}
						below={
							v.state === "set" ? (
								<EnvVarNotes
									agent={label}
									id={id}
									name={v.name}
									state={v.state}
									inEnv={v.inEnv}
									answered={agent?.checked?.outcome === "answers-acp"}
								/>
							) : undefined
						}
						trailing={
							canEdit &&
							(v.state === "set" ? (
								<Button
									variant="secondary"
									size="sm"
									onClick={() => setRemoving(v.name)}
									data-testid="env-remove"
								>
									Remove
								</Button>
							) : (
								<Button
									variant="ghost"
									size="sm"
									onClick={() => {
										setName(v.name);
										valueField.current?.focus();
									}}
									data-testid="env-set"
								>
									Set
								</Button>
							))
						}
					/>
				))}
				{canEdit && (
					<Row
						testId="env-add"
						label="Add variable"
						meta="Adding a name that is already set replaces its value."
						stackOnPhone
						trailing={
							<div
								className="flex items-center gap-2"
								onKeyDown={(e) => {
									if (
										e.key === "Enter" &&
										!e.nativeEvent.isComposing &&
										!update.isPending
									)
										add(e);
								}}
							>
								<Input
									value={name}
									onChange={(e) => setName(e.target.value)}
									placeholder="NAME"
									aria-label="Variable name"
									autoComplete="off"
									className="h-7 w-44 font-mono"
									data-testid="env-name"
								/>
								<Input
									ref={valueField}
									type="password"
									autoComplete="off"
									value={value}
									onChange={(e) => setValue(e.target.value)}
									placeholder="value"
									aria-label="Variable value"
									className="h-7 w-44"
									data-testid="env-value"
								/>
								<Button
									type="button"
									onClick={add}
									variant="secondary"
									size="sm"
									disabled={!name.trim() || !value || update.isPending}
									data-testid="env-add-button"
								>
									Add variable
								</Button>
							</div>
						}
						below={
							error ? (
								<p className="text-meta text-danger" data-testid="env-error">
									{error}
								</p>
							) : undefined
						}
					/>
				)}
			</Pool>
			<Confirm
				open={removing !== null}
				onOpenChange={(open) => !open && setRemoving(null)}
				title="Remove this variable?"
				description={`${removing ?? ""} is no longer passed to ${label}. A value in the environment PrismaLens runs in applies again.`}
				confirmLabel="Remove"
				onConfirm={() =>
					update.mutateAsync({ env: { [id]: { [removing ?? ""]: null } } })
				}
			/>
		</>
	);
}
