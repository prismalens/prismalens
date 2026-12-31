// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type HarnessStatus,
	projectKindOf,
	type Repository,
	type ThreadStartSubject,
} from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, Clock, Plus, Settings2 } from "lucide-react";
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
import { NoProjectSign } from "@/components/kit/signs";
import { AddProjectFlow } from "@/components/projects/AddProjectFlow";
import { ProjectsProblem } from "@/components/projects/ProjectsProblem";
import type { SchedulePrefill } from "@/components/schedules/ScheduleDialog";
import { Hint } from "@/components/shared/Hint";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { RestartNotice } from "@/components/shell/RestartNotice";
import { peekNewThreadSeed } from "@/components/thread/composer/quote";
import { NewThread } from "@/components/thread/NewThread";
import { useAllRepositories, useCheckHarness } from "@/lib/api/hooks";
import { useProjectSettings } from "@/lib/api/hooks/use-project-settings-orpc";
import {
	runBaseLabel,
	useRunBase,
} from "@/lib/api/hooks/use-repositories-orpc";
import { useSchedules } from "@/lib/api/hooks/use-schedules-orpc";
import { notice } from "@/lib/feedback";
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
	// What the box will send to: the recovery and the chip follow a switch (#1239).
	const [live, setLive] = useState<{
		id: string | undefined;
		model: string;
		agentInstance?: string | null;
	}>();
	// An agent Set up an agent listed, applied to the box in place so its draft stays.
	const [switchTo, setSwitchTo] = useState<string>();
	const liveAgent = live?.id
		? (choice.harnesses ?? []).find((h) => h.id === live.id)
		: undefined;
	useFirstCheck(live?.agentInstance ? undefined : liveAgent);
	const liveReady =
		!!liveAgent && agentReadiness(liveAgent, live?.model ?? "") === "ready";
	// The hand-off's setup, for whichever agent the box will send to now.
	const showSetup = !!search.setup && (search.setup !== "ready" || !liveReady);
	const confirmAdded = (n: number) => {
		if (n > 1) notice({ title: `Added ${n} projects` });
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
	const repoSettings = useProjectSettings(repo?.id ?? "", !!repo);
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
					projects={repos.map((r) => ({
						id: r.id,
						name: r.fullName,
						iconUrl: r.iconUrl,
						sign: r.sign,
					}))}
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
				repos={repo ? repoSettings.data : undefined}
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
	projects: (Pick<Repository, "id" | "iconUrl" | "sign"> & { name: string })[];
	onPick: (value: string) => void;
	onAddProject: () => void;
}) {
	// Read when the menu renders, so a send in this tab shows up next time.
	const menu = subjectMenu(projects, lastSubject());
	const signOf = (id: string) => {
		const p = projects.find((x) => `project:${x.id}` === id);
		return p ? (
			<ProjectMark name={p.name} iconUrl={p.iconUrl} sign={p.sign} size="row" />
		) : undefined;
	};
	const options: PickerOption[] = [
		...(menu.first
			? [
					{
						id: menu.first.value,
						name: menu.first.name,
						mark: signOf(menu.first.value),
						testId: "subject-last",
					},
				]
			: []),
		{
			id: "none",
			name: "No project",
			icon: NoProjectSign,
			testId: "subject-none",
		},
		...menu.projects.map((p) => ({
			id: `project:${p.id}`,
			name: p.name,
			mark: signOf(`project:${p.id}`),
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

/** Agents Home has asked to check on this page load: one ask each, so a refusal is not retried (#1239). */
const askedChecks = new Set<HarnessId>();

/** The box's agent, never checked: ask once, so it can read ready with no click. */
function useFirstCheck(agent: HarnessStatus | undefined) {
	const { mutate: check } = useCheckHarness(
		undefined,
		"Quiet: Home's own first check, which nobody asked for",
	);
	const unchecked =
		agent?.installed && !agent.checked && !agent.checking
			? (agent.id as HarnessId)
			: null;
	useEffect(() => {
		if (!unchecked || askedChecks.has(unchecked)) return;
		askedChecks.add(unchecked);
		check({ id: unchecked, background: true });
	}, [unchecked, check]);
}
