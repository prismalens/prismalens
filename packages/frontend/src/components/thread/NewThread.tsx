// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel, HarnessId } from "@prismalens/config/harness";
import type {
	ComposerScope,
	HelperPlace,
	RunBase,
	Severity,
	ThreadStartSubject,
} from "@prismalens/contracts";
import { useNavigate } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	defaultAccessOf,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import {
	composerGate,
	defaultModel,
	forLogin,
} from "@/components/agent/agent-choice";
import { modeOnSwitch } from "@/components/agent/agent-modes";
import { CHIP } from "@/components/agent/chip";
import { InstancePicker } from "@/components/agent/InstancePicker";
import {
	defaultWorkspace,
	type WorkspacePick,
	WorkspacePicker,
	workspaceFields,
} from "@/components/run-workspace/WorkspacePicker";
import type { SchedulePrefill } from "@/components/schedules/ScheduleDialog";
import { Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import {
	useCreateIncident,
	useInvestigateIncident,
	useUpdateIncident,
} from "@/lib/api/hooks";
import {
	useForkThread,
	useStartThread,
	useThreadSettings,
} from "@/lib/api/hooks/use-threads-orpc";
import { uploadAttachment, uploadThreadAttachment } from "@/lib/attachments";
import {
	messageContext,
	placesOf,
	type SendEnvelope,
	uploadEach,
} from "@/lib/composer-send";
import { rememberSubject } from "@/lib/last-subject";
import { randomId } from "@/lib/random-id";
import { cn } from "@/lib/utils";
import { CarryLine } from "./CarryLine";
import { Composer, type SlashCommand } from "./Composer";
import { takeNewThreadSeed } from "./composer/quote";

/** The draft scope a new thread's box keeps its text under (#1024). */
export function newThreadScope(
	subject: ThreadStartSubject,
	draft?: string,
): ComposerScope {
	const base =
		subject.kind === "project"
			? `new:project:${subject.repositoryId}`
			: subject.kind === "service"
				? `new:service:${subject.serviceId}`
				: "new:home";
	return (draft ? `${base}:${draft}` : base) as ComposerScope;
}

interface Picked {
	harness?: HarnessId;
	/** An isolated instance of `harness`; absent or null is the person's own login (#1398). */
	agentInstance?: string | null;
	model?: string;
	effort?: string | null;
	accessLevel?: AccessLevel;
	agentMode?: string | null;
}

/**
 * The shared composer on a new thread (#1020): the first message starts it on `subject`,
 * then the thread's page opens. Files ride under a draft key until the run claims them.
 */
export function NewThread({
	subject,
	scopeSubject,
	draft,
	branch,
	runBase,
	runBaseLoading,
	onRetryRunBase,
	onFocusBox,
	incident = null,
	note = false,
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
	subject: ThreadStartSubject;
	/** The subject the box keeps its draft under, when that differs from the one the send starts on. */
	scopeSubject?: ThreadStartSubject;
	/** A seeded box's own draft id, from the address. */
	draft?: string;
	branch: string | null;
	/** A project's run base: on a local git project the box offers where the thread works. */
	runBase?: RunBase;
	/** A local git project's run base is loading: the chip's row is held so the box doesn't shift. */
	runBaseLoading?: boolean;
	/** The run base failed to load: the box says so and offers this retry in the chip's place. */
	onRetryRunBase?: () => void;
	/** The box gained focus: the caller reads its run base again (#1239). */
	onFocusBox?: () => void;
	/** Incident on: the message creates an incident at this severity and investigates it. */
	incident?: Severity | null;
	/** With Incident on: keep the text as the incident's description, start no run. */
	note?: boolean;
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
		checking?: boolean;
	}) => void;
	/** Switches the box to this agent in place, keeping its draft: first run's Set up an agent. */
	agent?: string;
	/** A panel beside the box already explains the agent's state, so the box only blocks. */
	quiet?: boolean;
}) {
	const choice = useAgentChoice();
	const start = useStartThread();
	const threadSettings = useThreadSettings();
	// "Ask in a new thread" and `/new` hand over a quote, a linked thread and the agent (#1024).
	const [seed] = useState(() => takeNewThreadSeed(draft));
	// `/report`: this send starts a thread that ends in a report, not a chat.
	const [report, setReport] = useState(false);
	const offersReport = !incident && !seed?.forkOf && !place;
	const reporting = report && offersReport;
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
	const fork = useForkThread();
	const createIncident = useCreateIncident();
	const investigate = useInvestigateIncident();
	const updateIncident = useUpdateIncident();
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
	// The incident a failed send already made: a retry investigates it, never makes another.
	const madeIncident = useRef<{
		id: string;
		fields: {
			title: string;
			description: string;
			severity: Severity;
			serviceId?: string;
		};
	} | null>(null);
	const selected =
		choice.harnesses.find((h) => h.id === picked.harness) ?? choice.effective;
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
			...(waiting?.label ? { checking: true } : {}),
		});
	}, [hid, model, waiting?.label, onAgent]);
	useEffect(() => {
		if (switchTo)
			setPicked((p) => ({
				...p,
				harness: switchTo as HarnessId,
				agentInstance: null,
				model: undefined,
				effort: undefined,
				agentMode: null,
			}));
	}, [switchTo]);
	const hasInstances = !!choice.instances?.some((i) => i.harness === hid);
	const effort =
		picked.effort !== undefined
			? picked.effort
			: hid
				? (choice.efforts[hid] ?? null)
				: null;
	const accessLevel =
		picked.accessLevel ?? defaultAccessOf(harness, choice.axes).level.level;
	// A note starts no run, so nothing about the agent applies to it.
	const gate =
		harness && !choice.isLoading && !(incident && note)
			? composerGate(harness, model)
			: {};

	const agentMode = picked.agentMode ?? null;
	// The chip's agent, picked or Auto's: a check landing before Send never swaps it (#1239).
	const run = {
		accessLevel,
		...(agentMode ? { agentMode } : {}),
		...(hid ? { harness: hid } : {}),
		...(hid && picked.agentInstance
			? { agentInstance: picked.agentInstance }
			: {}),
		...(model ? { model } : {}),
		...(picked.effort !== undefined ? { effort: picked.effort } : {}),
	};

	/** The text is the brief; its first line names the incident. */
	const sendIncident = async (severity: Severity, env: SendEnvelope) => {
		const { text } = env;
		const fields = {
			title: (text.split("\n")[0] ?? text).slice(0, 120),
			description: text,
			severity,
			...(subject.kind === "service" ? { serviceId: subject.serviceId } : {}),
		};
		// A retry may carry edited words: they go onto the incident it reuses (#1020).
		// A service can be set on an incident, never moved: another service makes a new one,
		// and the kept one stays until that create succeeds, so a retry for the first still reuses it.
		const kept =
			madeIncident.current &&
			!(
				madeIncident.current.fields.serviceId &&
				madeIncident.current.fields.serviceId !== fields.serviceId
			)
				? madeIncident.current
				: null;
		if (kept) {
			const changed = Object.fromEntries(
				Object.entries(fields).filter(
					([k, v]) => kept.fields[k as keyof typeof fields] !== v,
				),
			);
			if (Object.keys(changed).length)
				await updateIncident.mutateAsync({ id: kept.id, ...changed });
		}
		const id = kept?.id ?? (await createIncident.mutateAsync(fields)).id;
		madeIncident.current = { id, fields };
		const uploaded = await uploadEach(env.attachments, (f) =>
			uploadAttachment(id, f),
		);
		if (note) {
			madeIncident.current = null;
			void navigate({ to: "/incidents/$id/conversation", params: { id } });
			return;
		}
		const started = await investigate.mutateAsync({
			id,
			brief: text,
			...(env.acceptRating ? { acceptRating: true } : {}),
			...run,
			...(env.draftScope ? { draftScope: env.draftScope } : {}),
			...(env.draftRev !== undefined ? { draftRev: env.draftRev } : {}),
			...(uploaded.length
				? { attachments: uploaded.map((a) => a.id), ...placesOf(env) }
				: {}),
		});
		madeIncident.current = null;
		void navigate({
			to: "/incidents/$id/conversation",
			params: { id },
			search: { thread: started.investigationId },
		});
	};

	const startThread = async (env: SendEnvelope) => {
		const from = visit.current;
		setFailedCheck(undefined);
		const { text } = env;
		if (seed?.forkOf) {
			// A fork is a child of the thread it came from; its quote is the response.
			const quotes = env.quotes?.length ? env.quotes : undefined;
			const forked = await fork.mutateAsync({
				id: seed.forkOf.id,
				mode: "fork",
				...(hid ? { harness: hid } : {}),
				...(env.acceptRating ? { acceptRating: true } : {}),
				text,
				...(quotes ? { quotes } : {}),
			});
			if (visit.current !== from) return;
			void navigate({
				to: "/threads/$id",
				params: { id: forked.investigationId },
			});
			return;
		}
		const input = {
			subject,
			text,
			...messageContext(env),
			...(place ? { place } : {}),
			...(reporting ? { kind: "report" as const } : {}),
			...(offersWorkspace && sentWorkspace
				? {
						...workspaceFields(sentWorkspace),
						...(workspace ? {} : { rememberWorkIn: false }),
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
			if (visit.current === from)
				void navigate({
					to: "/threads/$id",
					params: { id: started.investigationId },
				});
		} catch (e) {
			if (visit.current === from) onFocusBox?.();
			if (controller.signal.aborted) return "cancelled" as const;
			const data = (e as { data?: { failure?: string } } | null)?.data;
			if (visit.current === from && data?.failure === "not-ready")
				setFailedCheck(hid);
			throw e;
		} finally {
			clearTimeout(timer);
			if (visit.current === from) setWaiting(null);
		}
	};
	const onSend = async (env: SendEnvelope) => {
		if (incident) await sendIncident(incident, env);
		else if (await startThread(env)) return "cancelled" as const;
		rememberSubject(subject);
		return "sent" as const;
	};

	const box = (
		<Composer
			state="ready"
			noRun={!!incident && note}
			// Until the workspace shows, a send could land somewhere the person never saw.
			holdSend={
				reserveWorkspace ||
				(!(incident && note) && !!harness?.replacementNotice)
			}
			usageRing
			lean={lean}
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
				) : null
			}
			seed={seed}
			placeholder={
				reporting
					? "What should the report cover?"
					: (placeholder ??
						(incident ? "What's wrong?" : "Ask or describe a change"))
			}
			choice={{ harness, model, effort, accessLevel, agentMode }}
			onChoice={(next) =>
				setPicked((p) => ({
					...p,
					...(next.harnessId
						? {
								harness: next.harnessId,
								// A model pick re-sends the same agent; only a new agent drops the instance.
								...(next.harnessId !== hid ? { agentInstance: null } : {}),
								effort: undefined,
								agentMode: null,
								...modeOnSwitch(
									choice.harnesses.find((h) => h.id === next.harnessId),
									accessLevel,
									agentMode,
								),
							}
						: {}),
					...(next.agentMode !== undefined
						? { agentMode: next.agentMode }
						: {}),
					...(next.model !== undefined ? { model: next.model } : {}),
					...(next.effort !== undefined ? { effort: next.effort } : {}),
					...(next.accessLevel ? { accessLevel: next.accessLevel } : {}),
				}))
			}
			// "Run copy of <branch>" is true only of a new worktree; a checkout or an existing worktree is no copy.
			branch={
				offersWorkspace &&
				!("workIn" in workspaceNow && workspaceNow.workIn === "worktree")
					? null
					: branch
			}
			blockedReason={gate.blockedReason}
			notice={
				(!(incident && note) && harness?.replacementNotice) ||
				(quiet ? undefined : gate.warning)
			}
			autoFocus={autoFocus}
			top={
				seed?.forkOf ||
				reporting ||
				offersWorkspace ||
				runBaseFailed ||
				reserveWorkspace ||
				hasInstances ? (
					<>
						{seed?.forkOf && <CarryLine threadId={seed.forkOf.id} />}
						{top}
						{reporting && (
							<button
								type="button"
								aria-pressed="true"
								onClick={() => setReport(false)}
								className={cn(CHIP, "gap-1.5 bg-surface-3 text-text-1")}
								data-testid="composer-report"
							>
								<FileText aria-hidden className="size-3.5" />
								Report
							</button>
						)}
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
				...(offersReport
					? [
							{
								id: "report",
								label: "Report",
								detail: "Ends in a report",
								run: () => setReport(true),
							},
						]
					: []),
				// Repeat lives in `/`, not beside Send: Home's first screen stays light (#1101).
				...(onRepeat && !incident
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
	return onFocusBox ? (
		<div className="contents" onFocusCapture={onFocusBox}>
			{box}
		</div>
	) : (
		box
	);
}
