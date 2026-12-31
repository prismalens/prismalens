// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ComposerScope,
	HelperPlace,
	ProjectSettings,
	RunBase,
	ThreadStartSubject,
} from "@prismalens/wire";
import { THREAD_ROOTS_MAX } from "@prismalens/wire";
import {
	type AccessLevel,
	type HarnessId,
	UNREAD_ACCESS_LEVEL,
} from "@prismalens/wire/config/harness";
import { useNavigate } from "@tanstack/react-router";
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	defaultAccessOf,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import {
	accountStop,
	composerGate,
	defaultModel,
	forLogin,
} from "@/components/agent/agent-choice";
import { InstancePicker } from "@/components/agent/InstancePicker";
import { sentChoices } from "@/components/agent/run-choices";
import {
	MissingRepos,
	RepoPicker,
} from "@/components/run-workspace/RepoPicker";
import { firstRoots, repoRows } from "@/components/run-workspace/repo-choice";
import {
	defaultWorkspace,
	type WorkspacePick,
	WorkspacePicker,
	workspaceFields,
} from "@/components/run-workspace/WorkspacePicker";
import type { SchedulePrefill } from "@/components/schedules/ScheduleDialog";
import { Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { knownAccessLevel } from "@/lib/access-levels";
import { useThread } from "@/lib/api/hooks/use-thread-runs-orpc";
import {
	useForkThread,
	useStartThread,
	useThreadSettings,
} from "@/lib/api/hooks/use-threads-orpc";
import { uploadThreadAttachment } from "@/lib/attachments";
import {
	messageContext,
	type SendEnvelope,
	uploadEach,
} from "@/lib/composer-send";
import { rememberSubject } from "@/lib/last-subject";
import { randomId } from "@/lib/random-id";
import { useTerminalPlace } from "@/lib/terminal/store";
import { CarryLine } from "./CarryLine";
import { Composer, type ComposerProps, type SlashCommand } from "./Composer";
import {
	dropSeedChips,
	type NewThreadSeed,
	peekNewThreadSeed,
} from "./composer/quote";
import { openedBySend } from "./thread-landing";

/** The draft scope a new thread's box keeps its text under (#1024). */
export function newThreadScope(
	subject: ThreadStartSubject,
	draft?: string,
): ComposerScope {
	const base =
		subject.kind === "project"
			? `new:project:${subject.repositoryId}`
			: "new:home";
	return (draft ? `${base}:${draft}` : base) as ComposerScope;
}

/**
 * Settings' or Auto's agent, held once shown: a readiness check that lands later re-ranks Auto on
 * the server, but the box changes agent only when the one it shows can't run.
 */
function useHeldDefault({
	effective,
	harnesses,
	isLoading,
	models,
	setting,
}: ReturnType<typeof useAgentChoice>) {
	const [held, setHeld] = useState<string>();
	const shown = harnesses.find((h) => h.id === held);
	const runs =
		setting === "auto" &&
		!!shown?.runnable &&
		!shown.replacementNotice &&
		shown.readiness?.state !== "sign-in-needed" &&
		!accountStop(shown, models[shown.id as HarnessId]);
	const next = runs ? shown : effective;
	const nextId = isLoading ? undefined : next?.id;
	useEffect(() => {
		if (nextId) setHeld(nextId);
	}, [nextId]);
	return next;
}

interface Picked {
	harness?: HarnessId;
	/** An isolated instance of `harness`; absent or null is the person's own login (#1398). */
	agentInstance?: string | null;
	model?: string;
	effort?: string | null;
	accessLevel?: AccessLevel;
	fast?: boolean;
}

type NewThreadProps = Omit<
	Parameters<typeof NewThreadBox>[0],
	"seed" | "sourceLevel" | "sourceLogin"
>;

export function NewThread(props: NewThreadProps) {
	// "Ask in a new thread" and `/new` hand over a quote, a linked thread and the agent (#1024).
	const [seed] = useState(() => peekNewThreadSeed(props.draft));
	return seed?.forkOf ? (
		<ForkBox {...props} seed={seed} sourceId={seed.forkOf.id} />
	) : (
		<NewThreadBox {...props} seed={seed} />
	);
}

/** A fork runs at its source thread's level, so the box reads it to show it. */
function ForkBox({
	sourceId,
	...box
}: NewThreadProps & { seed: NewThreadSeed; sourceId: string }) {
	const source = useThread(sourceId);
	const read = source.data
		? (knownAccessLevel(source.data.accessLevel) ?? "default")
		: UNREAD_ACCESS_LEVEL;
	return (
		<NewThreadBox
			{...box}
			sourceLevel={source.isLoading ? "loading" : read}
			sourceLogin={source.data}
		/>
	);
}

/**
 * The shared composer on a new thread (#1020): the first message starts it on `subject`,
 * then the thread's page opens. Files ride under a draft key until the run claims them.
 */
function NewThreadBox({
	seed,
	sourceLevel = "default",
	sourceLogin,
	subject,
	scopeSubject,
	draft,
	branch,
	runBase,
	repos,
	runBaseLoading,
	onRetryRunBase,
	onFocusBox,
	top,
	tools,
	slash,
	onText,
	place,
	placeholder,
	autoFocus = true,
	lean,
	onRepeat,
	onAgent,
	agent: switchTo,
	quiet,
}: {
	seed: NewThreadSeed | null;
	/** What a fork's source thread runs at; "default" where it names none, as the server reads it. */
	sourceLevel?: AccessLevel | "loading" | "default";
	/** The agent and sign-in a fork's source thread runs on. */
	sourceLogin?: { harness?: string | null; agentInstance?: string | null };
	subject: ThreadStartSubject;
	/** The subject the box keeps its draft under, when that differs from the one the send starts on. */
	scopeSubject?: ThreadStartSubject;
	/** A seeded box's own draft id, from the address. */
	draft?: string;
	branch: string | null;
	/** A project's run base: on a local git project the box offers where the thread works. */
	runBase?: RunBase;
	/** The project's settings: on a project of several repositories the box picks which open. */
	repos?: ProjectSettings;
	/** A local git project's run base is loading: the chip's row is held so the box doesn't shift. */
	runBaseLoading?: boolean;
	/** The run base failed to load: the box says so and offers this retry in the chip's place. */
	onRetryRunBase?: () => void;
	/** The box gained focus: the caller reads its run base again (#1239). */
	onFocusBox?: () => void;
	top?: ReactNode;
	tools?: ReactNode;
	slash?: SlashCommand[];
	/** The box's text, as it changes. */
	onText?: (text: string) => void;
	/** A no-subject helper's empty page; the server words its context, never the page's data. */
	place?: HelperPlace;
	placeholder?: string;
	autoFocus?: boolean;
	/** The model alone in the footer: an empty page's quick question. */
	lean?: boolean;
	/** `/repeat`: this box, as a new schedule's form (#1020). */
	onRepeat?: (draft: SchedulePrefill) => void;
	/** The agent and model the box will send to, as they change. */
	onAgent?: (agent: {
		id: string | undefined;
		model: string;
		agentInstance?: string | null;
	}) => void;
	/** Switches the box to this agent in place, keeping its draft: first run's Set up an agent. */
	agent?: string;
	/** A panel beside the box already explains the agent's state, so the box only blocks. */
	quiet?: boolean;
}) {
	const placeSubject = scopeSubject ?? subject;
	useTerminalPlace(
		placeSubject.kind === "project"
			? { project: placeSubject.repositoryId }
			: {},
	);
	const choice = useAgentChoice();
	const start = useStartThread();
	const threadSettings = useThreadSettings();
	useEffect(() => dropSeedChips(draft), [draft]);
	const projectId =
		subject.kind === "project" ? subject.repositoryId : undefined;
	// A pick belongs to the project it was made on: another project starts from its own default,
	// and its "gone" note is never about a pick made elsewhere.
	const [own, setOwn] = useState<{
		projectId?: string;
		pick: WorkspacePick | null;
		gone: boolean;
	}>({ pick: null, gone: false });
	// Leaving a project drops its pick; `mine` covers the render before this runs.
	useEffect(() => setOwn({ pick: null, gone: false }), [projectId]);
	const mine = own.projectId === projectId;
	const workspace = mine ? own.pick : null;
	const gone = mine && own.gone;
	const setWorkspace = (pick: WorkspacePick | null) =>
		setOwn({ projectId, pick, gone: false });
	// A fork's request carries no workspace, so a fork never offers one.
	const offersWorkspace =
		subject.kind === "project" &&
		runBase?.worktrees !== undefined &&
		!seed?.forkOf;
	const reserveWorkspace =
		subject.kind === "project" && !seed?.forkOf && !!runBaseLoading && !runBase;
	const runBaseFailed =
		subject.kind === "project" &&
		!seed?.forkOf &&
		(!!onRetryRunBase || !!runBase?.worktreesUnread);
	const pickedTree =
		workspace && "worktree" in workspace ? workspace.worktree : null;
	// A picked worktree that a good read no longer lists is gone: the chip falls back to the
	// default and says why. An unread list proves nothing, so the pick stays.
	useEffect(() => {
		if (
			pickedTree &&
			runBase?.worktrees &&
			!runBase.worktreesUnread &&
			!runBase.worktrees.some((w) => w.path === pickedTree)
		)
			setOwn({ projectId, pick: null, gone: true });
	}, [pickedTree, projectId, runBase?.worktrees, runBase?.worktreesUnread]);
	const workspaceNow =
		workspace ??
		defaultWorkspace(runBase, threadSettings.data?.newThreadsWorkIn);
	// The chip and the send read one value. An untouched send names nothing, so the server's
	// default applies, only once that default is known here too; until then, what shows is sent.
	const defaultKnown = !!runBase?.workIn || threadSettings.data !== undefined;
	const sentWorkspace = workspace ?? (defaultKnown ? null : workspaceNow);
	// A first send on a project of many repositories: the server lists them instead of opening all.
	const [choose, setChoose] = useState<{
		projectId?: string;
		/** The project as it was when the server listed these. */
		revision?: number;
		roots: { memberId: string }[];
		first?: string;
	} | null>(null);
	const sendNow = useRef<(() => Promise<void>) | null>(null);
	// Taken by the next send that goes out: a warned agent holds Open all until Run anyway.
	const openAll = useRef(false);
	const many = choose?.projectId === projectId ? choose : null;
	// Which repositories open, kept per project like the workspace pick; untouched, the default shows.
	const repoList = useMemo(
		() => (repos?.grouped ? repoRows(repos) : null),
		[repos],
	);
	const [ownRoots, setOwnRoots] = useState<{
		projectId?: string;
		ids: string[];
	} | null>(null);
	const offersRepos =
		!!repoList &&
		offersWorkspace &&
		!("worktree" in workspaceNow) &&
		repos?.id === projectId;
	const rootIds =
		ownRoots?.projectId === projectId
			? (ownRoots?.ids ?? [])
			: repos
				? firstRoots(repos)
				: [];
	const setRootIds = (ids: string[]) => setOwnRoots({ projectId, ids });
	// A starting branch matters only to a new worktree; My checkout starts from the files as they are.
	const [ownBases, setOwnBases] = useState<{
		projectId?: string;
		refs: Record<string, string>;
	}>({ refs: {} });
	const newWorktree =
		"workIn" in workspaceNow && workspaceNow.workIn === "worktree";
	const bases =
		newWorktree && ownBases.projectId === projectId ? ownBases.refs : {};
	const setBase = (id: string, ref: string | null) => {
		const { [id]: _, ...rest } = bases;
		setOwnBases({ projectId, refs: ref ? { ...rest, [id]: ref } : rest });
	};
	const missingNames = (repoList ?? [])
		.filter((r) => r.missing && rootIds.includes(r.id))
		.map((r) => r.name);
	const repoBlock = !offersRepos
		? undefined
		: missingNames.length
			? `${missingNames.join(", ")} ${missingNames.length > 1 ? "are" : "is"} not on this computer. Locate it or remove it from here.`
			: rootIds.length
				? undefined
				: "Pick at least one repository.";
	const locateRepos = () =>
		projectId &&
		void navigate({ to: "/projects/$id", params: { id: projectId } });
	const fork = useForkThread();
	// Each `void navigate` is not awaited: the box clears its kept draft when onSend settles,
	// and a page that unloads mid-navigation must not keep the sent text in it (#1100).
	const navigate = useNavigate();
	const scope = newThreadScope(scopeSubject ?? subject, draft);
	const visit = useRef(0);
	const retry = useRef<{
		id: string;
		content: string;
		files: SendEnvelope["attachments"];
		uploaded: string[];
	} | null>(null);
	const [failedCheck, setFailedCheck] = useState<HarnessId>();
	const [waiting, setWaiting] = useState<{
		label?: string;
		controller: AbortController;
	} | null>(null);
	useLayoutEffect(() => {
		if (!scope) return;
		retry.current = null;
		setWaiting(null);
		setFailedCheck(undefined);
		return () => {
			// Leaving keeps the send alive, but ends its right to navigate this tab.
			visit.current++;
		};
	}, [scope]);
	const [picked, setPicked] = useState<Picked>(() => ({
		...(seed?.harness ? { harness: seed.harness } : {}),
		...(seed?.model ? { model: seed.model } : {}),
	}));
	const auto = useHeldDefault(choice);
	const selected =
		choice.harnesses.find((h) => h.id === picked.harness) ?? auto;
	const harness = forLogin(selected, choice.instances, picked.agentInstance);
	// A picked agent is sent even before the agent list loads.
	const hid = (picked.harness ?? harness?.id) as HarnessId | undefined;
	const selectedModel = picked.model ?? (hid ? choice.models[hid] : undefined);
	// A session can inherit the last run's model between the readiness check and Send.
	const model =
		selectedModel ||
		(harness?.modelVia === "acp" && !harness.envModel
			? (defaultModel(harness, null)?.id ?? "")
			: "");
	useEffect(() => {
		onAgent?.({
			id: hid,
			model,
			agentInstance: picked.agentInstance,
		});
	}, [hid, model, onAgent, picked.agentInstance]);
	const pickAgent = useRef<ComposerProps["onChoice"]>(() => undefined);
	useEffect(() => {
		if (switchTo)
			setPicked((p) => ({
				...p,
				harness: switchTo as HarnessId,
				agentInstance: null,
				model: undefined,
				effort: undefined,
				fast: undefined,
			}));
	}, [switchTo]);
	const hasInstances = !!choice.instances?.some((i) => i.harness === hid);
	const effort =
		picked.effort !== undefined
			? picked.effort
			: hid
				? (choice.efforts[hid] ?? null)
				: null;
	const levelLoading = choice.isLoading || sourceLevel === "loading";
	// The server keeps the source's sign-in on a fork to the same agent, so its default level applies.
	const levelAgent =
		sourceLogin?.harness === hid
			? forLogin(harness, choice.instances, sourceLogin?.agentInstance)
			: harness;
	const accessLevel =
		picked.accessLevel ??
		(sourceLevel === "default" || sourceLevel === "loading"
			? defaultAccessOf(levelAgent, choice.axes).level.level
			: sourceLevel);
	const shownLevel = picked.accessLevel ?? (levelLoading ? null : accessLevel);
	const gate = harness && !choice.isLoading ? composerGate(harness, model) : {};

	// The chip's agent, picked or Auto's: a check landing before Send never swaps it (#1239).
	const run = {
		accessLevel,
		...(hid ? { harness: hid } : {}),
		...(hid && picked.agentInstance
			? { agentInstance: picked.agentInstance }
			: {}),
		...(model ? { model } : {}),
		...sentChoices(harness, model, picked, effort),
	};

	const startThread = async (env: SendEnvelope) => {
		const from = visit.current;
		setFailedCheck(undefined);
		const { text } = env;
		const all = openAll.current ? many : null;
		openAll.current = false;
		if (seed?.forkOf) {
			// A fork is a child of the thread it came from; its quote is the response.
			const quotes = env.quotes?.length ? env.quotes : undefined;
			const forked = await fork.mutateAsync({
				id: seed.forkOf.id,
				mode: "fork",
				...(hid ? { harness: hid } : {}),
				// Unpicked, a fork keeps its source thread's model and effort; its level is the one shown.
				...(picked.model ? { model: picked.model } : {}),
				...sentChoices(harness, model, picked),
				accessLevel,
				...(env.acceptRating ? { acceptRating: true } : {}),
				text,
				...(quotes ? { quotes } : {}),
			});
			if (visit.current !== from) return;
			openedBySend(forked.threadId);
			void navigate({
				to: "/threads/$id",
				params: { id: forked.threadId },
			});
			return;
		}
		const input = {
			subject,
			text,
			...messageContext(env),
			...(place ? { place } : {}),
			...(offersWorkspace && sentWorkspace
				? {
						...workspaceFields(sentWorkspace),
						...(workspace ? {} : { rememberWorkIn: false }),
					}
				: {}),
			...(offersRepos && repos
				? {
						roots: rootIds.map((memberId) => ({
							memberId,
							...(bases[memberId] ? { baseRef: bases[memberId] } : {}),
						})),
						projectRevision: repos.revision,
					}
				: all
					? {
							roots: all.roots,
							...(all.revision === undefined
								? {}
								: { projectRevision: all.revision }),
						}
					: {}),
			...run,
		};
		// A draft can autosave between Cancel and retry even though the message didn't change.
		const content = JSON.stringify({ ...input, draftRev: undefined });
		const last = retry.current;
		const previous =
			last?.content === content &&
			last.files.length === env.attachments.length &&
			last.files.every((file, i) => file === env.attachments[i])
				? last
				: null;
		const attemptId = previous?.id ?? randomId();
		const controller = new AbortController();
		setWaiting({ controller });
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const uploaded =
				previous?.uploaded ??
				(
					await uploadEach(env.attachments, (f) =>
						uploadThreadAttachment(
							{ draftKey: attemptId },
							f,
							controller.signal,
						),
					)
				).map((a) => a.id);
			controller.signal.throwIfAborted();
			if (from === visit.current)
				retry.current = {
					id: attemptId,
					content,
					files: env.attachments,
					uploaded,
				};
			timer = setTimeout(() => {
				if (from === visit.current && !controller.signal.aborted)
					setWaiting({ label: harness?.label ?? "your agent", controller });
			}, 400);
			const started = await start.mutateAsync({
				signal: controller.signal,
				...input,
				attemptId,
				...(uploaded.length
					? { draftKey: attemptId, attachments: uploaded }
					: {}),
			});
			if (visit.current === from) retry.current = null;
			if (controller.signal.aborted) return;
			if (visit.current === from) {
				openedBySend(started.threadId);
				void navigate({
					to: "/threads/$id",
					params: { id: started.threadId },
				});
			}
		} catch (e) {
			if (visit.current === from) onFocusBox?.();
			if (controller.signal.aborted) return "cancelled" as const;
			const data = (
				e as {
					data?: {
						failure?: string;
						chooseRoots?: { memberId: string; name: string }[];
						revision?: number;
					};
				} | null
			)?.data;
			if (visit.current === from && data?.chooseRoots)
				setChoose({
					projectId,
					revision: data.revision,
					roots: data.chooseRoots.map(({ memberId }) => ({ memberId })),
					first: data.chooseRoots[0]?.name,
				});
			if (visit.current === from && data?.failure === "not-ready")
				setFailedCheck(hid);
			throw e;
		} finally {
			clearTimeout(timer);
			if (visit.current === from) setWaiting(null);
		}
	};
	const onSend = async (env: SendEnvelope) => {
		if (await startThread(env)) return "cancelled" as const;
		rememberSubject(subject);
		return "sent" as const;
	};

	pickAgent.current = (next) =>
		setPicked((p) => ({
			...p,
			...(next.harnessId
				? {
						harness: next.harnessId,
						// A model pick re-sends the same agent; only a new agent drops the rest.
						...(next.harnessId !== hid
							? { agentInstance: null, effort: undefined, fast: undefined }
							: {}),
					}
				: {}),
			...(next.model !== undefined ? { model: next.model } : {}),
			...(next.effort !== undefined ? { effort: next.effort } : {}),
			...(typeof next.fast === "boolean" ? { fast: next.fast } : {}),
			...(next.accessLevel ? { accessLevel: next.accessLevel } : {}),
		}));

	const box = (
		<Composer
			state="ready"
			holdSend={!!harness?.replacementNotice}
			// Until the agent, its model and the workspace show, a send could use one the person never saw.
			sendNeeds={{
				loading: reserveWorkspace || levelLoading,
				failed: runBaseFailed || choice.unread,
			}}
			usageRing
			lean={lean}
			sendRef={sendNow}
			onSend={onSend}
			onText={onText}
			scope={scope}
			footer={
				waiting ? (
					<div className="flex items-center gap-2 px-3 text-meta text-text-2">
						<span className="flex-1" role="status">
							{waiting.label && (
								<>
									Checking {waiting.label} before your first message. This can
									take up to a minute.
								</>
							)}
						</span>
						<Button
							type="button"
							variant="text"
							size="sm"
							onClick={() => waiting.controller.abort()}
						>
							Cancel
						</Button>
					</div>
				) : failedCheck && failedCheck === hid ? (
					<Button
						type="button"
						variant="text"
						size="sm"
						onClick={() =>
							void navigate({
								to: "/settings",
								search: { tab: "agent", agent: failedCheck },
							})
						}
					>
						Agent settings
					</Button>
				) : many && projectId ? (
					<div className="flex flex-wrap items-center gap-2 px-3 text-meta text-text-2">
						<Button
							type="button"
							variant="text"
							size="sm"
							onClick={() => {
								openAll.current = true;
								void sendNow.current?.();
							}}
							data-testid="composer-open-all"
						>
							{many.roots.length > THREAD_ROOTS_MAX
								? `Open ${THREAD_ROOTS_MAX} of ${many.roots.length}`
								: many.roots.length === 1 && many.first
									? `Open ${many.first}`
									: `Open all ${many.roots.length}`}
						</Button>
						<Button
							type="button"
							variant="text"
							size="sm"
							onClick={() =>
								void navigate({
									to: "/projects/$id",
									params: { id: projectId },
								})
							}
							data-testid="composer-ignore-some"
						>
							Ignore some in the project
						</Button>
					</div>
				) : null
			}
			seed={seed}
			placeholder={placeholder ?? "Ask or describe a change"}
			choice={{
				harness,
				model,
				effort,
				accessLevel: shownLevel,
				fast: picked.fast,
			}}
			onChoice={pickAgent.current}
			// "Run copy of <branch>" is true only of a new worktree; a checkout or an existing worktree is no copy.
			branch={
				offersWorkspace &&
				!("workIn" in workspaceNow && workspaceNow.workIn === "worktree")
					? null
					: branch
			}
			blockedReason={gate.blockedReason ?? repoBlock}
			blockedByAgent={!!gate.blockedReason}
			notice={harness?.replacementNotice || (quiet ? undefined : gate.warning)}
			autoFocus={autoFocus}
			top={
				seed?.forkOf ||
				offersWorkspace ||
				runBaseFailed ||
				reserveWorkspace ||
				hasInstances ? (
					<>
						{seed?.forkOf && <CarryLine threadId={seed.forkOf.id} />}
						{top}
						{/* A fork keeps its parent's sign-in only for the same agent. */}
						{!seed?.forkOf && (
							<InstancePicker
								harness={hid}
								instances={choice.instances}
								value={picked.agentInstance ?? null}
								onChange={(agentInstance) =>
									setPicked((p) => ({ ...p, agentInstance }))
								}
							/>
						)}
						{reserveWorkspace && (
							<span
								role="status"
								className="flex h-7 items-center px-2 text-meta text-text-3 max-sm:h-11"
								data-testid="workspace-reserve"
							>
								Reading workspaces
							</span>
						)}
						{offersWorkspace && runBase && (
							<WorkspacePicker
								base={runBase}
								value={workspaceNow}
								onChange={setWorkspace}
							/>
						)}
						{offersRepos && repoList && (
							<>
								<RepoPicker
									rows={repoList}
									value={rootIds}
									onChange={setRootIds}
									bases={
										newWorktree && projectId
											? { projectId, value: bases, onChange: setBase }
											: undefined
									}
									checkout={
										!newWorktree && projectId ? { projectId } : undefined
									}
								/>
								<MissingRepos
									rows={repoList}
									value={rootIds}
									onChange={setRootIds}
									onLocate={locateRepos}
								/>
							</>
						)}
						{gone && (
							<Problem
								className="py-0 text-meta"
								text="Worktree gone. Pick another workspace."
							/>
						)}
						{runBaseFailed && (
							<Problem
								className="py-0 text-meta"
								text="Couldn't read this project's worktrees."
								onRetry={onRetryRunBase ?? onFocusBox}
							/>
						)}
					</>
				) : (
					top
				)
			}
			tools={tools}
			slash={[
				...(slash ?? []),
				// Repeat lives in `/`, not beside Send: Home's first screen stays light (#1101).
				...(onRepeat
					? [
							{
								id: "repeat",
								label: "Repeat…",
								detail: "Run it on a schedule",
								run: (args: string | null) =>
									onRepeat({
										brief: args ?? "",
										subject,
										...(hid ? { harness: hid } : {}),
										model,
										effort,
										...(picked.fast !== undefined ? { fast: picked.fast } : {}),
										accessLevel,
										...(hid && picked.agentInstance
											? { agentInstance: picked.agentInstance }
											: {}),
									}),
							},
						]
					: []),
			]}
		/>
	);
	// Always wrapped: a wrapper that came with the project list would remount the box and lose its waiting Enter.
	return (
		<div className="contents" onFocusCapture={onFocusBox}>
			{box}
		</div>
	);
}
