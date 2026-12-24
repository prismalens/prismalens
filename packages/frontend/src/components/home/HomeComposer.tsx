// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import {
	type HarnessStatus,
	projectKindOf,
	type ThreadStartSubject,
} from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	Bot,
	Clock,
	FolderGit2,
	MessageSquare,
	Plus,
	Settings2,
} from "lucide-react";
import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import {
	CHIP,
	ModelChip,
	unreadyReason,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { forLogin, providerState } from "@/components/agent/agent-choice";
import { agentReadiness } from "@/components/agent/agent-readiness";
import { markLook } from "@/components/kit/marks";
import { Picker, type PickerOption } from "@/components/kit/Picker";
import { AddProjectFlow } from "@/components/projects/AddProjectFlow";
import { ProjectsProblem } from "@/components/projects/ProjectsProblem";
import type { SchedulePrefill } from "@/components/schedules/ScheduleDialog";
import { Hint } from "@/components/shared/Hint";
import { RestartNotice } from "@/components/shell/RestartNotice";
import { peekNewThreadSeed } from "@/components/thread/composer/quote";
import { NewThread } from "@/components/thread/NewThread";
import { useToast } from "@/hooks/use-toast";
import { useAllRepositories, useCheckHarness } from "@/lib/api/hooks";
import {
	runBaseLabel,
	useRunBase,
} from "@/lib/api/hooks/use-repositories-orpc";
import { useSchedules } from "@/lib/api/hooks/use-schedules-orpc";
import type { ImportedAgent } from "@/lib/import-agent";
import {
	lastSubject,
	onlyProject,
	shortName,
	subjectMenu,
} from "@/lib/last-subject";
import { lazyPart } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import { AgentRecovery } from "./AgentRecovery";
import { useImportHandOff } from "./use-import-handoff";

/** Repeat's dialog loads when it opens (#1101 category 12). */
const ScheduleDialog = lazyPart(() =>
	import("@/components/schedules/ScheduleDialog").then((m) => m.ScheduleDialog),
);

/** Home's choices; on `/new` they live in the URL. */
export interface NewThreadSearch {
	project?: string;
	/** No subject, picked on purpose: the recent project is not assumed. */
	none?: boolean;
	/** A seeded box's own draft (Ask in a new thread, `/new`): never Home's shared one. */
	draft?: string;
	/** An agent that can't run yet: the composer shows its install or sign-in in place (#1239). */
	setup?: string;
	/** The hand-off's agent, for a window that never saw its draft's seed (the desktop's first run). */
	agent?: string;
}

// Home's own queries (projects, schedules) redraw the box; this takes no props and
// redraws only on its own data (#1101 cat 1.8: no task over 100 ms while it loads).
const RestartNoticeInline = memo(function RestartNoticeInline() {
	return <RestartNotice inline />;
});

export function subjectOf(search: NewThreadSearch): ThreadStartSubject {
	if (search.project) return { kind: "project", repositoryId: search.project };
	return { kind: "none" };
}

/**
 * Home (#1020): one question that names its project, and the cursor in one box
 * under it, with the agent's readiness as a mark.
 * Nothing is assumed (sheet §1, #1101).
 */
export function HomeComposer({
	search: given,
	children,
	onSearch,
}: {
	children?: ReactNode;
	search?: NewThreadSearch;
	onSearch?: (next: Partial<NewThreadSearch>) => void;
}) {
	const [local, setLocal] = useState<NewThreadSearch>({});
	const search = given ?? local;
	const set =
		onSearch ??
		((next: Partial<NewThreadSearch>) =>
			setLocal((prev) => ({ ...prev, ...next })));
	const reposQ = useAllRepositories();
	const repos = reposQ.data?.data ?? [];
	// First use: nothing to pick yet, so the way to a project sits beside the picker (#1101 first use).
	const noSubjects = !!reposQ.data && repos.length === 0;
	// Only the host saves a schedule, so only the host is offered Repeat… (#1020).
	const canSchedule = useSchedules().data?.canEdit === true;
	const [repeat, setRepeat] = useState<SchedulePrefill | null>(null);
	const [adding, setAdding] = useState(false);
	// First use, latched: a first project opens its composer rather than only picking it (#1239).
	const [firstRun, setFirstRun] = useState<boolean | null>(null);
	useEffect(() => {
		if (firstRun === null && reposQ.data) setFirstRun(repos.length === 0);
	}, [firstRun, reposQ.data, repos.length]);
	const choice = useAgentChoice();
	const seedAgent = useMemo(
		() => peekNewThreadSeed(search.draft)?.harness,
		[search.draft],
	);
	const { toast } = useToast();
	// What the box will send to: the recovery and the chip follow a switch (#1239).
	const [live, setLive] = useState<{
		id: string | undefined;
		model: string;
		checking?: boolean;
		agentInstance?: string | null;
	}>();
	// An agent Set up an agent listed, applied to the box in place so its draft stays.
	const [switchTo, setSwitchTo] = useState<
		string | { id: HarnessId; model: string }
	>();
	const liveAgent = live?.id
		? (choice.harnesses ?? []).find((h) => h.id === live.id)
		: undefined;
	const liveReady =
		!!liveAgent && agentReadiness(liveAgent, live?.model ?? "") === "ready";
	// The hand-off's setup, for whichever agent the box will send to now.
	const showSetup = !!search.setup && (search.setup !== "ready" || !liveReady);
	const confirmAdded = (n: number) => {
		if (n > 1) toast({ title: `Added ${n} projects` });
	};
	const handOff = useImportHandOff();
	/** Opens the project's composer on the agent the import picks, with its recovery when none runs. */
	const openComposer = (repositoryId: string, agents: ImportedAgent[]) => {
		setFirstRun(false);
		setSwitchTo(undefined);
		set({
			none: undefined,
			...handOff(repositoryId, agents),
		});
	};
	// A default arriving after typing would swap the box to another scope's draft (#1216).
	const [typed, setTyped] = useState(false);
	const only = typed ? undefined : onlyProject(repos, search);
	const picked = only ? { ...search, project: only.id } : search;
	// The default is written to the address like a pick, so the URL and the chip agree.
	const onlyId = only?.id;
	useEffect(() => {
		if (onlyId) set({ project: onlyId });
	}, [onlyId]);
	const repo = repos.find((r) => r.id === picked.project);
	const runBase = useRunBase(repo?.id);
	const subject = subjectOf(picked);
	const pick = (v: string) => {
		const [kind, id] = v.split(":");
		set({
			project: kind === "project" ? id : undefined,
			none: kind === "none" ? true : undefined,
		});
	};
	const top = (
		<div
			className="flex flex-wrap items-center gap-0.5"
			data-testid="composer-top"
		>
			{/* A partial list would read as every project; it says so above the box. */}
			<ProjectsProblem className="py-0 text-meta" failure={reposQ.failure} />
			{adding && (
				<AddProjectFlow
					onOpenChange={setAdding}
					onAdded={(id) => {
						setAdding(false);
						if (firstRun) openComposer(id, []);
						else pick(`project:${id}`);
					}}
					onImported={(done) => {
						setAdding(false);
						confirmAdded(done.added);
						openComposer(done.repositoryId, done.agents);
					}}
				/>
			)}
			{noSubjects && (
				<Hint label="A project gives each thread its code, in its own worktree">
					<button
						type="button"
						onClick={() => setAdding(true)}
						className={cn(CHIP, "gap-1.5 text-text-1")}
						data-testid="composer-add-project"
					>
						<Plus aria-hidden className="size-3.5" />
						Add project
					</button>
				</Hint>
			)}
			<AgentReady
				sending={live?.checking}
				agentId={live?.id ?? seedAgent}
				model={live?.model}
				agentInstance={live?.agentInstance}
				onPick={(h, model) => setSwitchTo({ id: h.id as HarnessId, model })}
			/>
		</div>
	);

	return (
		<div
			className="mx-auto flex w-full max-w-[680px] flex-col gap-3 px-4 pt-[12vh] pb-12 max-sm:pt-6"
			data-testid="home"
		>
			<h2 className="text-center text-display text-text-1">
				What should we work on{" "}
				<SubjectPicker
					value={picked.project ? `project:${picked.project}` : "none"}
					projects={repos.map((r) => ({ id: r.id, name: r.fullName }))}
					onPick={pick}
					onAddProject={() => setAdding(true)}
				/>
			</h2>
			<NewThread
				key={search.draft ?? "home"}
				quiet={showSetup}
				onAgent={setLive}
				agent={switchTo ?? (seedAgent ? undefined : search.agent)}
				subject={subject}
				scopeSubject={subjectOf(picked)}
				draft={search.draft}
				branch={runBaseLabel(runBase.data)}
				runBase={runBase.data ?? undefined}
				// A project named before the list arrives may be a git one: hold its row until either answers.
				runBaseLoading={
					repo
						? projectKindOf(repo) === "repo" && runBase.isPending
						: !!picked.project && !reposQ.settled
				}
				onRetryRunBase={
					repo && runBase.isError ? () => void runBase.refetch() : undefined
				}
				onFocusBox={repo ? () => void runBase.refetch() : undefined}
				top={top}
				onText={(text) => {
					// A default already shown stays while the address takes it.
					if (text && !onlyId) setTyped(true);
				}}
				placeholder="Ask anything"
				{...(canSchedule ? { onRepeat: setRepeat } : {})}
			/>
			{showSetup && live && (
				<AgentRecovery
					agentId={live.id}
					model={live.model}
					onClose={() => set({ setup: undefined })}
					onAgentAdded={(id) => {
						setSwitchTo(id);
						set({ setup: id });
					}}
				/>
			)}
			{children}
			<RestartNoticeInline />
			{repeat && (
				<ScheduleDialog
					open
					onOpenChange={(open) => {
						if (!open) setRepeat(null);
					}}
					prefill={repeat}
					canSetHostZone
				/>
			)}
		</div>
	);
}

/** The project, named in the question itself: "… in shop?", or a blank to fill when none is picked. */
function SubjectPicker({
	value,
	projects,
	onPick,
	onAddProject,
}: {
	value: string;
	projects: { id: string; name: string }[];
	onPick: (value: string) => void;
	onAddProject: () => void;
}) {
	// Read when the menu renders, so a send in this tab shows up next time.
	const menu = subjectMenu(projects, lastSubject());
	const options: PickerOption[] = [
		...(menu.first
			? [
					{
						id: menu.first.value,
						name: menu.first.name,
						icon: FolderGit2,
						testId: "subject-last",
					},
				]
			: []),
		{
			id: "none",
			name: "No project",
			icon: MessageSquare,
			testId: "subject-none",
		},
		...menu.projects.map((p) => ({
			id: `project:${p.id}`,
			name: p.name,
			icon: FolderGit2,
			group: "Projects",
			testId: `subject-project-${p.id}`,
		})),
	];
	const project = projects.find((p) => `project:${p.id}` === value);
	return (
		// The question mark stays on the name's line.
		<span className="inline-flex max-w-full items-baseline whitespace-nowrap">
			in&nbsp;
			<Picker
				label="Project"
				side="bottom"
				inline={project ? "chosen" : "blank"}
				display={{
					name: project ? shortName(project.name, projects) : "a project",
				}}
				hint={project?.name ?? "Choose a project"}
				value={value}
				onChange={onPick}
				options={options}
				actions={[
					{
						id: "add-project",
						name: "Add project",
						icon: Plus,
						run: onAddProject,
					},
				]}
				testId="composer-subject"
			/>
			?
		</span>
	);
}

export { agentReadiness };

/** Agents Home has asked to check on this page load: one ask each, so a refusal is not retried (#1239). */
const askedChecks = new Set<HarnessId>();

/** The box's agent with its readiness dot, opening the composer's agent and model picker; with no agent to pick it opens Settings, Agent. */
export function AgentReady({
	sending,
	agentId,
	model: given,
	agentInstance,
	onPick,
}: {
	agentId?: string;
	agentInstance?: string | null;
	onPick?: (harness: HarnessStatus, model: string) => void;
	sending?: boolean;
	model?: string;
} = {}) {
	const choice = useAgentChoice();
	const navigate = useNavigate();

	// The box's own agent and model when it reports them; else the default's.
	const seeded =
		agentId && !choice.isLoading
			? choice.harnesses.find((x) => x.id === agentId)
			: undefined;
	// The box may run on an added login: its check, stops and models, not the person's own login's.
	const h = forLogin(
		seeded ?? choice.effective,
		choice.instances,
		agentInstance,
	);
	const { mutate: check, isPending } = useCheckHarness(h?.id);
	const checking = !!(sending || (isPending && !agentInstance) || h?.checking);
	// Never checked: the startup sweep's isolated check, so the chip can reach Ready with no click.
	const unchecked =
		!checking && !agentInstance && h?.installed && !h.checked
			? (h.id as HarnessId)
			: null;
	useEffect(() => {
		if (!unchecked || askedChecks.has(unchecked)) return;
		askedChecks.add(unchecked);
		check({ id: unchecked, background: true });
	}, [unchecked, check]);
	if (choice.isLoading) return null;
	const model =
		given ??
		(seeded ? (choice.models[seeded.id as HarnessId] ?? "") : choice.model);
	const state = agentReadiness(h, model);
	const word = !h
		? "No agent installed"
		: state === "ready"
			? `${h.label} ready`
			: state === "missing"
				? (h.replacementNotice ?? `${h.label} not installed`)
				: (unreadyReason(h, model) ??
					(providerState(h, model) === "unchecked"
						? `${h.label}: sign-in not checked`
						: `${h.label} not checked`));
	const chip = {
		agent: h?.id ?? null,
		name: h?.label,
		state,
		checking,
		word: checking ? `Checking ${h?.label}` : word,
	};
	if (!h || state === "missing" || !onPick) return <AgentReadyChip {...chip} />;
	return (
		<ModelChip
			harness={h}
			model={model}
			side="bottom"
			onPick={onPick}
			trigger={{
				...agentTrigger(chip, h.label),
				testId: "composer-agent-ready",
				actions: [
					{
						id: "agent-settings",
						name: "Agent settings",
						icon: Settings2,
						run: () =>
							void navigate({
								to: "/settings",
								search: { tab: "agent", agent: h.id as HarnessId },
							}),
					},
				],
			}}
		/>
	);
}

type ReadyState = "ready" | "signIn" | "missing";

function readyLabel({
	checking,
	state,
	word,
}: {
	checking?: boolean;
	state: ReadyState;
	word: string;
}) {
	return checking ? word : `${markLook("agentReady", state).label}: ${word}`;
}

/** How the picker's trigger names the box's agent and its readiness; the gallery draws it too. */
export function agentTrigger(
	chip: Parameters<typeof readyLabel>[0] & { agent: string | null },
	name: string,
) {
	return {
		name,
		mark: <ReadyMark {...chip} />,
		label: readyLabel(chip),
		state: chip.checking ? "checking" : chip.state,
	};
}

function ReadyMark({
	agent,
	state,
	checking,
}: {
	agent: string | null;
	state: ReadyState;
	checking?: boolean;
}) {
	const look = markLook("agentReady", state);
	return (
		<span className="relative flex">
			{agent ? (
				<AgentMark id={agent} className="size-4" />
			) : (
				<Bot aria-hidden className="size-4 text-text-3" />
			)}
			<span className="absolute -right-1 -bottom-1 flex rounded-full bg-surface-1 p-px">
				{checking ? (
					<Clock aria-hidden className="size-2.5 text-text-2" />
				) : (
					<look.icon
						aria-hidden
						className={cn("size-2.5 stroke-[2.5]", look.className)}
					/>
				)}
			</span>
		</span>
	);
}

/** The chip with nothing to pick: a state alone, or the way to Settings. */
export function AgentReadyChip({
	checking,
	agent,
	name,
	state,
	word,
}: {
	checking?: boolean;
	agent: string | null;
	/** The agent's name beside its mark: a mark alone is not known on first use. */
	name?: string;
	state: ReadyState;
	word: string;
}) {
	const label = readyLabel({ checking, state, word });
	const body = (
		<>
			<ReadyMark agent={agent} state={state} checking={checking} />
			{name && (
				<span aria-hidden className="max-w-32 truncate">
					{name}
				</span>
			)}
		</>
	);
	return (
		<Hint label={word}>
			{checking || state === "ready" ? (
				<span
					role="img"
					aria-label={label}
					className={cn(CHIP, "gap-2 px-2 hover:bg-transparent")}
					data-testid="composer-agent-ready"
					data-state={checking ? "checking" : state}
				>
					{body}
				</span>
			) : (
				<Link
					to="/settings"
					search={{ tab: "agent" }}
					aria-label={label}
					className={cn(CHIP, "gap-2 px-2")}
					data-testid="composer-agent-ready"
					data-state={state}
				>
					{body}
				</Link>
			)}
		</Hint>
	);
}
