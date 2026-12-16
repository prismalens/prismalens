// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import {
	type HarnessStatus,
	projectKindOf,
	type Severity,
	type ThreadStartSubject,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import {
	Bot,
	Boxes,
	Clock,
	FolderGit2,
	MessageSquare,
	Plus,
	Siren,
} from "lucide-react";
import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import {
	CHIP,
	unreadyReason,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { providerState } from "@/components/agent/agent-choice";
import { agentReadiness } from "@/components/agent/agent-readiness";
import { Mark } from "@/components/kit/Mark";
import { markLook } from "@/components/kit/marks";
import { Picker, type PickerOption } from "@/components/kit/Picker";
import { AddProjectFlow } from "@/components/projects/AddProjectFlow";
import { ProjectsProblem } from "@/components/projects/ProjectsProblem";
import type { SchedulePrefill } from "@/components/schedules/ScheduleDialog";
import { codeWhere } from "@/components/services/service-detail.utils";
import { Hint } from "@/components/shared/Hint";
import { RestartNotice } from "@/components/shell/RestartNotice";
import { peekNewThreadSeed } from "@/components/thread/composer/quote";
import { NewThread } from "@/components/thread/NewThread";
import { useToast } from "@/hooks/use-toast";
import {
	useAllRepositories,
	useCheckHarness,
	useServices,
} from "@/lib/api/hooks";
import {
	runBaseLabel,
	useRunBase,
} from "@/lib/api/hooks/use-repositories-orpc";
import { useSchedules } from "@/lib/api/hooks/use-schedules-orpc";
import type { ImportedAgent } from "@/lib/import-agent";
import {
	lastSubject,
	onlyProject,
	serviceIsProject,
	serviceOfProject,
	subjectMenu,
} from "@/lib/last-subject";
import { lazyPart } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import { AgentRecovery } from "./AgentRecovery";
import { HomeHandover as HomeHandoverView } from "./HomeHandover";
import { useImportHandOff } from "./use-import-handoff";

/** Repeat's dialog loads when it opens (#1101 category 12). */
const ScheduleDialog = lazyPart(() =>
	import("@/components/schedules/ScheduleDialog").then((m) => m.ScheduleDialog),
);

/** Home's choices; on `/new` they live in the URL, so `c` opens it with Incident on. */
export interface NewThreadSearch {
	project?: string;
	service?: string;
	/** No subject, picked on purpose: the recent service is not assumed. */
	none?: boolean;
	incident?: boolean;
	severity?: Severity;
	note?: boolean;
	/** A seeded box's own draft (Ask in a new thread, `/new`): never Home's shared one. */
	draft?: string;
	/** An agent that can't run yet: the composer shows its install or sign-in in place (#1239). */
	setup?: string;
	/** The hand-off's agent, for a window that never saw its draft's seed (the desktop's first run). */
	agent?: string;
}

const SEVERITIES: Severity[] = ["critical", "high", "medium", "low", "info"];
const SEVERITY_WORD: Record<Severity, string> = {
	critical: "Critical",
	high: "High",
	medium: "Medium",
	low: "Low",
	info: "Info",
};

// Home's own queries (services, projects, schedules) redraw the box; the parts below take no
// props and redraw only on their own data (#1101 cat 1.8: no task over 100 ms while it loads).
const HomeHandover = memo(HomeHandoverView);
const RestartNoticeInline = memo(function RestartNoticeInline() {
	return <RestartNotice inline />;
});

export function subjectOf(search: NewThreadSearch): ThreadStartSubject {
	if (search.project) return { kind: "project", repositoryId: search.project };
	if (search.service) return { kind: "service", serviceId: search.service };
	return { kind: "none" };
}

/**
 * Home (#1020): the cursor in one box under one row of chips, each a mark:
 * the subject (and whether its code is linked), the agent's readiness and,
 * once a service is picked, Incident. Nothing is assumed (sheet §1, #1101).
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
	const servicesQ = useServices({ limit: 100 });
	const reposQ = useAllRepositories();
	const services = servicesQ.data?.data ?? [];
	const repos = reposQ.data?.data ?? [];
	// First use: nothing to pick yet, so the way to a project sits beside the picker (#1101 first use).
	// It waits on projects alone: a slow services call left first use with no Add at all.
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
	}>();
	// An agent Set up an agent listed, applied to the box in place so its draft stays.
	const [switchTo, setSwitchTo] = useState<string>();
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
			service: undefined,
			none: undefined,
			incident: undefined,
			note: undefined,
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
	// A project that an alert reached lists once, and its same-name service carries the incident.
	const folded = serviceOfProject(services, repos, picked.project);
	const service = services.find((s) => s.id === picked.service) ?? folded;
	// An incident carries a service, not a project (the contract has no repositoryId): #1020.
	const incidentOff = !!picked.project && !folded;
	const incident =
		search.incident && !incidentOff ? (search.severity ?? "high") : null;
	const subject =
		incident && folded
			? ({ kind: "service", serviceId: folded.id } as const)
			: subjectOf(picked);
	const pick = (v: string) => {
		const [kind, id] = v.split(":");
		set({
			project: kind === "project" ? id : undefined,
			service: kind === "service" ? id : undefined,
			none: kind === "none" ? true : undefined,
			...(kind === "project" ? { incident: undefined, note: undefined } : {}),
		});
	};
	const top = (
		<div
			className="flex flex-wrap items-center gap-0.5"
			data-testid="composer-top"
		>
			<SubjectPicker
				value={
					picked.project
						? `project:${picked.project}`
						: picked.service
							? `service:${picked.service}`
							: "none"
				}
				projects={repos.map((r) => ({ id: r.id, name: r.fullName }))}
				services={services
					.filter((s) => !serviceIsProject(s, repos))
					.map((s) => ({
						id: s.id,
						name: s.displayName || s.name,
					}))}
				onPick={pick}
				onAddProject={() => setAdding(true)}
			/>
			{/* A partial list would read as every project; it says so beside the picker. */}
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
			{service && !codeWhere(service) && (
				<Link
					to="/services/$id"
					params={{ id: service.id }}
					aria-label="No code linked: link it"
					className={cn(CHIP, "px-2")}
					data-testid="composer-code"
				>
					<Mark id="code" state="missing" word="No code linked" />
				</Link>
			)}
			<AgentReady
				sending={live?.checking}
				agentId={live?.id ?? seedAgent}
				model={live?.model}
			/>
			{(service || incident) && (
				<button
					type="button"
					aria-pressed={!!incident}
					disabled={incidentOff}
					aria-label={incidentOff ? "Incident: needs a service" : undefined}
					onClick={() =>
						set({
							incident: search.incident ? undefined : true,
							note: undefined,
						})
					}
					className={cn(
						CHIP,
						"gap-1.5",
						incident && "bg-surface-3 text-text-1",
						incidentOff && "cursor-not-allowed opacity-50",
					)}
					data-testid="composer-incident"
				>
					<Siren aria-hidden className="size-3.5" />
					Incident
				</button>
			)}
			{incident && (
				<Picker
					label="Severity"
					side="bottom"
					value={incident}
					onChange={(id) => set({ severity: id as Severity })}
					options={SEVERITIES.map((sv) => ({
						id: sv,
						name: SEVERITY_WORD[sv],
						mark: <SeverityIcon severity={sv} />,
						testId: `severity-${sv}`,
					}))}
					testId="composer-severity"
				/>
			)}
			{search.note && incident && (
				<span
					className="px-1 text-meta text-text-3"
					data-testid="composer-note"
				>
					Note only
				</span>
			)}
		</div>
	);

	return (
		<div
			className="mx-auto flex w-full max-w-[680px] flex-col gap-3 px-4 pt-[12vh] pb-12 max-sm:pt-6"
			data-testid="home"
		>
			<h2 className="text-center text-display text-text-1">
				What should we work on?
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
				incident={incident}
				note={!!search.note}
				top={top}
				onText={(text) => {
					if (text) setTyped(true);
				}}
				placeholder="Ask anything"
				{...(canSchedule ? { onRepeat: setRepeat } : {})}
				slash={
					// Incident words are a facet of a service thread, never of a plain one.
					!service
						? []
						: [
								{
									id: "investigate",
									label: "Investigate",
									run: () => set({ incident: true, note: undefined }),
								},
								{
									id: "note",
									label: "Note",
									run: () => set({ incident: true, note: true }),
								},
							]
				}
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
			<HomeHandover />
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

function SeverityIcon({ severity }: { severity: Severity }) {
	const look = markLook("severity", severity);
	return (
		<look.icon
			aria-hidden
			className={cn("size-3.5 shrink-0 stroke-[1.75]", look.className)}
		/>
	);
}

/** The subject chip: the kit picker of projects and services, searchable past nine rows. */
function SubjectPicker({
	value,
	projects,
	services,
	onPick,
	onAddProject,
}: {
	value: string;
	projects: { id: string; name: string }[];
	services: { id: string; name: string }[];
	onPick: (value: string) => void;
	onAddProject: () => void;
}) {
	// Read when the menu renders, so a send in this tab shows up next time.
	const menu = subjectMenu(projects, services, lastSubject());
	const kindIcon = (v: string) =>
		v.startsWith("project:") ? FolderGit2 : Boxes;
	const options: PickerOption[] = [
		...(menu.first
			? [
					{
						id: menu.first.value,
						name: menu.first.name,
						icon: kindIcon(menu.first.value),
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
		...menu.services.map((s) => ({
			id: `service:${s.id}`,
			name: s.name,
			icon: Boxes,
			group: "Services",
			testId: `subject-service-${s.id}`,
		})),
	];
	return (
		<Picker
			label="Subject"
			side="bottom"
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
	);
}

export { agentReadiness };

/** Agents Home has asked to check on this page load: one ask each, so a refusal is not retried (#1239). */
const askedChecks = new Set<HarnessId>();

/** The default agent's logo with its readiness dot; not ready opens Settings, Agent. */
export function AgentReady({
	sending,
	agentId,
	model: given,
}: {
	agentId?: string;
	sending?: boolean;
	model?: string;
} = {}) {
	const choice = useAgentChoice();

	// The box's own agent and model when it reports them; else the default's.
	const seeded =
		agentId && !choice.isLoading
			? choice.harnesses.find((x) => x.id === agentId)
			: undefined;
	const h = seeded ?? choice.effective;
	const { mutate: check, isPending } = useCheckHarness(h?.id);
	const checking = !!(sending || isPending || h?.checking);
	// Never checked: the startup sweep's isolated check, so the chip can reach Ready with no click.
	const unchecked =
		!checking && h?.installed && !h.checked ? (h.id as HarnessId) : null;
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
	return (
		<AgentReadyChip
			agent={h?.id ?? null}
			name={h?.label}
			state={state}
			checking={checking}
			word={checking ? `Checking ${h?.label}` : word}
		/>
	);
}

/** The chip alone, so the gallery can show each state from fixtures. */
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
	state: "ready" | "signIn" | "missing";
	word: string;
}) {
	const look = markLook("agentReady", state);
	const label = checking ? word : `${look.label}: ${word}`;
	const mark = (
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
	const body = (
		<>
			{mark}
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
