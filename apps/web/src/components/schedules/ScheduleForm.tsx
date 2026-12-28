// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CronJob,
	RecurrenceInput,
	Schedule,
	ThreadStartSubject,
} from "@prismalens/wire";
import {
	type AccessLevel,
	automaticRunNotice,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import {
	type ReactNode,
	useDeferredValue,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	defaultAccessOf,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { forLogin } from "@/components/agent/agent-choice";
import { InstancePicker } from "@/components/agent/InstancePicker";
import { sentChoices } from "@/components/agent/run-choices";
import { Picker } from "@/components/kit/Picker";
import { ProjectsProblem } from "@/components/projects/ProjectsProblem";
import { FormDialog } from "@/components/shared/FormDialog";
import { Press } from "@/components/shared/Press";
import { Composer } from "@/components/thread/Composer";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ToastAction } from "@/components/ui/toast-action";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useAllRepositories } from "@/lib/api/hooks";
import { useThreadSchedules } from "@/lib/api/hooks/use-scheduled-orpc";
import {
	useCreateSchedule,
	useDeleteSchedule,
	useSchedulePreview,
	useSetScheduleEnabled,
	useUpdateSchedule,
} from "@/lib/api/hooks/use-schedules-orpc";
import { useFeedRow } from "@/lib/api/hooks/use-threads-orpc";
import { notice } from "@/lib/feedback";
import { cn } from "@/lib/utils";
import { NameField, nameFrom } from "./NameField";
import { ProjectBadge, ProjectName, shortProject } from "./ProjectName";
import {
	cronFault,
	defaultWhen,
	formOf,
	recurrenceOf,
	type WhenForm,
} from "./schedule-form";
import { nextTimesText } from "./schedule-time";
import { ThreadPick } from "./ThreadPick";
import { HOST_ZONE, WhenField } from "./WhenField";

const CATCH_UP_MINUTES = 360;
const THREADS_OWN = "The thread's own. Change it in the thread.";

/** What a new schedule starts from: New thread's box, or a template. */
export interface SchedulePrefill {
	brief: string;
	subject: ThreadStartSubject;
	/** A template's name; absent: from the brief's first line. */
	name?: string;
	/** A template's times over the default. */
	when?: Partial<WhenForm>;
	harness?: HarnessId;
	model?: string;
	effort?: string | null;
	fast?: boolean;
	accessLevel?: AccessLevel;
	/** The box's picked sign-in; absent, your own login. */
	agentInstance?: string | null;
}

/** A schedule that messages one thread, as its thread lists it. */
export interface ThreadSchedule {
	/** Null: the thread is gone, and saving keeps it that way unless one is picked. */
	threadId: string | null;
	job: CronJob;
}

export interface ScheduleFormProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Edit this schedule, which starts a new thread each time. */
	editing?: Schedule;
	/** Edit this schedule, which messages one thread. */
	editingThread?: ThreadSchedule;
	/** Duplicate: a new schedule that starts from this one's values. */
	copyOf?: Schedule;
	prefill?: SchedulePrefill;
	/** Opened from this thread: it is already picked. */
	threadId?: string;
	/** An edit sent it somewhere else, so it is a new schedule with this id. */
	onMoved?: (id: string) => void;
}

interface Draft {
	to: "new" | "thread";
	threadId: string | null;
	repositoryId: string | null;
	/** Null: the agent and model a new thread would start with. */
	harness: HarnessId | null;
	model: string | null;
	agentInstance: string | null;
	effort: string | null;
	fast: boolean | null;
	accessLevel: AccessLevel | null;
	message: string;
	/** Null: nobody typed one, so it follows the message. */
	name: string | null;
	when: WhenForm;
	missed: "run_once" | "skip";
	skipIfBusy: boolean;
}

function draftOf(p: ScheduleFormProps): Draft {
	const { editing, editingThread, copyOf, prefill, threadId } = p;
	const blank: Draft = {
		to: threadId ? "thread" : "new",
		threadId: threadId ?? null,
		repositoryId:
			prefill?.subject.kind === "project" ? prefill.subject.repositoryId : null,
		harness: prefill?.harness ?? null,
		model: prefill?.model ?? null,
		agentInstance: prefill?.agentInstance ?? null,
		effort: prefill?.effort ?? null,
		fast: prefill?.fast ?? null,
		accessLevel: prefill?.accessLevel ?? null,
		message: prefill?.brief ?? "",
		name: prefill?.name ?? null,
		when: { ...defaultWhen(HOST_ZONE), ...prefill?.when },
		missed: "run_once",
		skipIfBusy: false,
	};
	const own = (name: string, message: string) =>
		name === nameFrom(message) ? null : name;
	if (editingThread) {
		const { job } = editingThread;
		return {
			...blank,
			to: "thread",
			threadId: editingThread.threadId,
			message: job.prompt,
			name: own(job.name, job.prompt),
			when: job.recurrence
				? formOf(job.recurrence, HOST_ZONE)
				: defaultWhen(HOST_ZONE),
			missed: job.missedPolicy,
			skipIfBusy: job.skipIfBusy,
		};
	}
	const seed = editing ?? copyOf;
	if (!seed) return blank;
	return {
		...blank,
		to: "new",
		threadId: null,
		repositoryId: seed.repositoryId,
		harness: seed.harness,
		model: seed.model ?? "",
		agentInstance: seed.agentInstance ?? null,
		effort: seed.effort,
		fast: seed.fast ?? null,
		accessLevel: seed.accessLevel,
		message: seed.brief,
		name: copyOf ? `${seed.name} (copy)` : own(seed.name, seed.brief),
		when: formOf(seed.recurrence, HOST_ZONE),
		missed: seed.missedPolicy,
	};
}

/** The value once it has rested for 300 ms, so the server isn't asked per key. */
function useRested<T>(value: T): T {
	const [rested, setRested] = useState(value);
	useEffect(() => {
		const t = setTimeout(() => setRested(value), 300);
		return () => clearTimeout(t);
	}, [value]);
	return rested;
}

/**
 * Add and edit a schedule, wherever it is opened from (#979): New thread's own message box, where it
 * is sent above it and when below. Each opening starts afresh, so a live refresh never wipes a draft.
 */
export function ScheduleForm(props: ScheduleFormProps) {
	const [opens, setOpens] = useState(props.open ? 1 : 0);
	const [was, setWas] = useState(props.open);
	if (props.open !== was) {
		setWas(props.open);
		if (props.open) setOpens(opens + 1);
	}
	return opens ? <Body key={opens} {...props} /> : null;
}

function Body(props: ScheduleFormProps) {
	const { open, onOpenChange, editing, editingThread, copyOf } = props;
	const [first] = useState(() => draftOf(props));
	const [d, setDraft] = useState(first);
	const set = (patch: Partial<Draft>) => setDraft((o) => ({ ...o, ...patch }));
	// Save was pressed: what is missing is said from then on.
	const [told, setTold] = useState(false);
	const [fold, setFold] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const faultId = useId();
	const coarse = useMediaQuery("(pointer: coarse)");

	const agents = useAgentChoice();
	const projectsQ = useAllRepositories();
	const projects = projectsQ.data?.data ?? [];
	const icons = useMemo(
		() => new Map(projects.map((p) => [p.id, p.iconUrl] as const)),
		[projects],
	);
	const thread = useFeedRow(d.to === "thread" ? d.threadId : null);

	const harness = (d.harness ??
		agents.effective?.id ??
		null) as HarnessId | null;
	const model = d.model ?? (d.harness ? "" : agents.model);
	const agent = forLogin(
		agents.harnesses.find((h) => h.id === harness),
		agents.instances,
		d.agentInstance,
	);
	const fallbackLevel = defaultAccessOf(agent, agents.axes).level.level;
	const barred =
		d.to === "new" && harness ? automaticRunNotice(harness) : undefined;

	const recurrence = useMemo<RecurrenceInput | null>(() => {
		if (d.when.preset === "weekly" && !d.when.days.length) return null;
		try {
			return recurrenceOf(d.when);
		} catch {
			return null;
		}
	}, [d.when]);
	const cron = d.when.preset === "cron" ? cronFault(d.when.cron) : null;
	const asked = useRested(cron ? null : recurrence);
	const preview = useSchedulePreview(asked);
	const answer = asked && !preview.isPlaceholderData ? preview.data : undefined;
	const whenFault =
		d.when.preset === "weekly" && !d.when.days.length
			? "Pick at least one day."
			: (cron ??
				(!recurrence
					? "Pick a date and time."
					: asked === recurrence
						? (answer?.error ?? null)
						: null));
	const whenTouched = d.when !== first.when;
	const next =
		whenFault || !preview.data || preview.data.error
			? ""
			: [
					nextTimesText(
						preview.data.next,
						d.when.preset === "interval" ? HOST_ZONE : d.when.timezone,
					),
					preview.data.dstNote,
				]
					.filter(Boolean)
					.join(". ");

	const text = d.message.trim();
	const threadFault =
		// One whose thread is gone can be saved without picking another.
		d.to === "thread" && !d.threadId && editingThread?.threadId !== null
			? "Pick the thread to send it to."
			: null;
	const missing = [
		threadFault,
		!text && "Write the message.",
		d.to === "new" && !harness && "Pick an agent.",
	]
		.filter(Boolean)
		.join(" ");
	const boxLine = barred ?? (told ? missing : "");
	const dirty = useMemo(
		() => JSON.stringify(d) !== JSON.stringify(first),
		[d, first],
	);

	const saveDraft = useSaveDraft(props);
	const save = () => {
		setTold(true);
		if (barred || missing || whenFault || !recurrence) {
			const at =
				threadFault !== null
					? '[data-testid="schedule-thread"]'
					: barred || missing
						? "[contenteditable=true], textarea"
						: '[data-testid="schedule-when"] [aria-invalid], [data-testid="schedule-when"] [aria-pressed]';
			// After the faults are drawn, so the field they name is marked when it takes focus.
			requestAnimationFrame(() =>
				root.current?.querySelector<HTMLElement>(at)?.focus(),
			);
			return false;
		}
		const sent = sentChoices(agent, model, { effort: d.effort, fast: d.fast });
		// What the agent offers can change or be unread; an edit elsewhere leaves the saved speed alone.
		const sameSpeed =
			!!d.harness && d.harness === first.harness && d.model === first.model;
		return saveDraft({
			draft: d,
			name: d.name?.trim() || nameFrom(text),
			text,
			// Untouched times go back as they were read: an interval keeps its first time.
			recurrence: whenTouched
				? recurrence
				: ((editing ?? copyOf)?.recurrence ??
					editingThread?.job.recurrence ??
					recurrence),
			timesChanged: whenTouched,
			harness: harness as HarnessId,
			model: model || null,
			effort: d.effort && (sent.effort ?? d.effort),
			fast: sameSpeed && d.fast === first.fast ? d.fast : (sent.fast ?? null),
			next,
		});
	};

	const options = useDeferredValue(projects);
	const toThread = d.to === "thread";
	const picked = toThread && !!d.threadId;
	return (
		<FormDialog
			open={open}
			onOpenChange={onOpenChange}
			size="lg"
			long
			title={editing || editingThread ? "Edit schedule" : "New schedule"}
			submitLabel={editing || editingThread ? "Save" : "Create schedule"}
			submitDisabled={!!barred}
			dirty={dirty}
			onSubmit={save}
			testId="schedule-form"
		>
			<div
				ref={root}
				className="grid min-w-0 content-start gap-4 sm:min-h-[25.5rem]"
			>
				<Choice
					label="Where it is sent"
					first={coarse}
					value={d.to}
					onChange={(to) => set({ to })}
					of={[
						["new", "A new thread each time"],
						["thread", "An existing thread"],
					]}
				/>
				<div
					className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1"
					// A phone keeps its keyboard down until the box is pressed.
					data-first-field={coarse ? undefined : ""}
				>
					<Composer
						noRun
						noFiles
						scheduled
						state="ready"
						// The dialog's own button saves; this box never sends.
						onSend={() => "sent"}
						placeholder="What should the agent do?"
						text={d.message}
						onText={(message) => set({ message })}
						agentless={toThread && !picked}
						tools={
							toThread &&
							!picked && <span aria-hidden className="h-7 max-sm:h-11" />
						}
						choice={
							toThread
								? {
										harness: agents.harnesses.find(
											(h) => h.id === thread?.harness,
										),
										model: thread?.model ?? "",
										effort: thread?.effort ?? null,
										fast: thread?.fast ?? null,
										accessLevel: thread?.accessLevel ?? fallbackLevel,
										...(thread?.harness
											? {
													recorded: {
														agent: thread.harness,
														model: thread.model ?? null,
													},
												}
											: {}),
									}
								: {
										harness: agent,
										model,
										effort: d.effort,
										fast: d.fast,
										accessLevel: d.accessLevel ?? fallbackLevel,
									}
						}
						locked={toThread ? THREADS_OWN : false}
						accessHint={toThread ? THREADS_OWN : undefined}
						onChoice={(n) =>
							set({
								// A model pick re-sends the same agent; only a new agent drops the rest.
								...(n.harnessId && {
									harness: n.harnessId,
									model,
									...(n.harnessId !== harness && {
										agentInstance: null,
										effort: null,
										fast: null,
									}),
								}),
								...(n.model !== undefined && {
									model: n.model,
									harness: n.harnessId ?? harness,
								}),
								...(n.effort !== undefined && { effort: n.effort }),
								...(n.fast !== undefined && { fast: n.fast }),
								...(n.accessLevel && { accessLevel: n.accessLevel }),
							})
						}
						top={
							<div className="flex h-7 w-full min-w-0 items-center gap-1.5 max-sm:h-11">
								{toThread ? (
									<>
										<ThreadPick
											value={
												d.threadId ? { id: d.threadId, row: thread } : null
											}
											onPick={(t) => set({ threadId: t.id })}
											onNew={() => set({ to: "new" })}
											fault={(told && threadFault) || undefined}
											faultId={faultId}
											icons={icons}
										/>
										{thread && (
											<ProjectName
												name={thread.projectName}
												iconUrl={
													thread.repositoryId
														? icons.get(thread.repositoryId)
														: null
												}
												className="ml-auto max-w-[45%] shrink-0 px-2 text-meta text-text-3 max-sm:max-w-[33%]"
											/>
										)}
									</>
								) : (
									<>
										<Picker
											label="Project"
											side="bottom"
											options={[
												{
													id: "",
													name: "No project",
													mark: <ProjectBadge name={null} />,
													testId: "schedule-project-none",
												},
												...options.map((p) => ({
													id: p.id,
													name: shortProject(p.fullName),
													description: p.fullName,
													keywords: [p.fullName],
													mark: (
														<ProjectBadge
															name={p.fullName}
															iconUrl={p.iconUrl}
														/>
													),
													testId: `schedule-project-${p.id}`,
												})),
											]}
											value={d.repositoryId ?? ""}
											onChange={(id) => set({ repositoryId: id || null })}
											searchPlaceholder="Search projects"
											testId="schedule-project"
										/>
										<InstancePicker
											harness={harness ?? undefined}
											instances={agents.instances}
											value={d.agentInstance}
											onChange={(agentInstance) => set({ agentInstance })}
											testId="schedule-instance"
										/>
										<ProjectsProblem
											className="py-0 text-meta"
											failure={projectsQ.failure}
										/>
									</>
								)}
							</div>
						}
					/>
					<p
						id={faultId}
						aria-live="polite"
						className="min-h-4 px-3 text-meta text-danger"
						data-testid="schedule-box-fault"
					>
						{boxLine}
					</p>
				</div>
				<WhenField
					when={d.when}
					set={(patch) => set({ when: { ...d.when, ...patch } })}
					fault={told || whenTouched ? whenFault : null}
					next={next}
				/>
				<NameField
					name={d.name}
					message={d.message}
					onName={(name) => set({ name })}
				/>
				<div>
					<Press
						type="button"
						aria-expanded={fold}
						onClick={() => setFold(!fold)}
						className="-ml-1 flex min-h-8 items-center gap-1.5 rounded-control px-1 text-body font-medium text-text-2 hover:text-text-1 max-sm:min-h-11"
						data-testid="schedule-late"
					>
						<ChevronRight
							aria-hidden
							className={cn(
								"size-3.5 text-text-3 transition-transform duration-(--dur-fast) motion-reduce:transition-none",
								fold && "rotate-90",
							)}
						/>
						If it can't be sent on time
					</Press>
					{fold && (
						<div className="grid gap-1 pt-1 max-sm:gap-2">
							<Choice
								label="PrismaLens was off"
								shown
								value={d.missed}
								onChange={(missed) => set({ missed })}
								of={[
									["run_once", "Send once when it is back"],
									["skip", "Skip that time"],
								]}
							/>
							{toThread ? (
								<Choice
									label="The thread is busy"
									shown
									value={d.skipIfBusy ? "skip" : "wait"}
									onChange={(v) => set({ skipIfBusy: v === "skip" })}
									of={[
										["wait", "Wait until it is free"],
										["skip", "Skip that time"],
									]}
								/>
							) : (
								<p className="text-meta text-text-3">
									While the last thread still works or waits for you, that time
									is skipped.
								</p>
							)}
						</div>
					)}
				</div>
			</div>
		</FormDialog>
	);
}

/** One of two, in a line; `shown` puts its label beside it. */
function Choice<T extends string>({
	label,
	shown = false,
	first = false,
	value,
	onChange,
	of,
}: {
	label: string;
	shown?: boolean;
	/** Takes the dialog's first focus. */
	first?: boolean;
	value: T;
	onChange: (value: T) => void;
	of: [T, ReactNode][];
}) {
	const id = useId();
	const group = (
		<RadioGroup
			aria-labelledby={shown ? id : undefined}
			aria-label={shown ? undefined : label}
			value={value}
			onValueChange={(v) => onChange(v as T)}
			className="flex flex-wrap gap-x-5 gap-y-0"
			data-first-field={first ? "" : undefined}
		>
			{of.map(([v, words]) => (
				<label
					key={v}
					htmlFor={`${id}${v}`}
					className="flex min-h-8 cursor-pointer items-center gap-2 text-body max-sm:min-h-11"
				>
					<RadioGroupItem
						id={`${id}${v}`}
						value={v}
						data-testid={`schedule-choice-${v}`}
					/>
					{words}
				</label>
			))}
		</RadioGroup>
	);
	if (!shown) return group;
	return (
		<div className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4">
			<span id={id} className="text-body text-text-2">
				{label}
			</span>
			{group}
		</div>
	);
}

interface Saved {
	draft: Draft;
	name: string;
	text: string;
	recurrence: RecurrenceInput;
	timesChanged: boolean;
	harness: HarnessId;
	model: string | null;
	effort: string | null;
	fast: boolean | null;
	next: string;
}

/**
 * Writes a draft. A schedule moved to another thread, or between a thread and new threads, is made
 * again there and then removed here; a retry after half of that never makes it twice.
 */
/** A schedule's id, and its thread's when it messages one. */
interface Place {
	id: string;
	threadId: string | null;
	/** A thread's schedule whose thread is gone: removed by its own id. */
	gone?: boolean;
}

function useSaveDraft({
	editing,
	editingThread,
	copyOf,
	onMoved,
}: ScheduleFormProps): (s: Saved) => Promise<void> {
	const create = useCreateSchedule();
	const update = useUpdateSchedule();
	const remove = useDeleteSchedule();
	const enable = useSetScheduleEnabled(() => {});
	const inThread = useThreadSchedules();
	const navigate = useNavigate();
	// A move that failed halfway: what it made from which draft, and what is still to be removed.
	const made = useRef<{ at: Place; from: Draft; off: boolean } | null>(null);
	const left = useRef<Place[]>([]);

	const make = async (s: Saved): Promise<Place> => {
		const { draft: d } = s;
		if (d.to === "new") {
			const { id } = await create.mutateAsync(scheduleInput(s, copyOf));
			return { id, threadId: null };
		}
		const threadId = d.threadId as string;
		const { id } = await inThread.create.mutateAsync({
			id: threadId,
			recurrence: s.recurrence,
			prompt: s.text,
			name: s.name,
			skipIfBusy: d.skipIfBusy,
			missedPolicy: d.missed,
		});
		return { id, threadId };
	};
	const switchOff = ({ id, threadId }: Place): Promise<unknown> =>
		threadId === null
			? enable.mutateAsync({ id, enabled: false })
			: inThread.update.mutateAsync({ id: threadId, jobId: id, paused: true });
	const clearLeft = async () => {
		for (let at = left.current[0]; at; at = left.current[0]) {
			const { id, threadId, gone } = at;
			await (gone
				? inThread.removeOwn.mutateAsync({ jobId: id })
				: threadId === null
					? remove.mutateAsync({ id })
					: inThread.remove.mutateAsync({ id: threadId, jobId: id })
			).catch((e: unknown) => {
				if ((e as { code?: string }).code !== "NOT_FOUND") throw e;
			});
			left.current = left.current.slice(1);
		}
	};

	return async (s) => {
		const { draft: d } = s;
		// Changed since the move failed: what it made then is out of date.
		if (made.current && made.current.from !== d) {
			left.current = [...left.current, made.current.at];
			made.current = null;
		}
		if (editing && d.to === "new") {
			left.current = left.current.filter((at) => at.id !== editing.id);
			await update.mutateAsync({
				id: editing.id,
				revision: editing.revision,
				schedule: scheduleInput(s, editing),
			});
			await clearLeft();
			return;
		}
		const gone = !!editingThread && editingThread.threadId === null;
		if (
			editingThread &&
			d.to === "thread" &&
			(gone || d.threadId === editingThread.threadId)
		) {
			left.current = left.current.filter(
				(at) => at.id !== editingThread.job.id,
			);
			const change = {
				jobId: editingThread.job.id,
				prompt: s.text,
				name: s.name,
				skipIfBusy: d.skipIfBusy,
				missedPolicy: d.missed,
				...(s.timesChanged || !editingThread.job.recurrence
					? { recurrence: s.recurrence }
					: {}),
			};
			if (editingThread.threadId !== null)
				await inThread.update.mutateAsync({
					id: editingThread.threadId,
					...change,
				});
			else {
				// The new time first: a thread can't take a schedule whose time has passed.
				await inThread.updateOwn.mutateAsync(change);
				if (d.threadId)
					await inThread.move.mutateAsync({
						jobId: change.jobId,
						threadId: d.threadId,
					});
			}
			await clearLeft();
			return;
		}
		const old: Place | null = editing
			? { id: editing.id, threadId: null }
			: editingThread
				? {
						id: editingThread.job.id,
						threadId: editingThread.threadId,
						gone,
					}
				: null;
		if (old) {
			const off = editing ? !editing.enabled : !!editingThread?.job.paused;
			made.current ??= { at: await make(s), from: d, off: false };
			const now = made.current;
			if (off && !now.off) {
				await switchOff(now.at);
				now.off = true;
			}
			if (!left.current.some((at) => at.id === old.id))
				left.current = [old, ...left.current];
			await clearLeft();
			onMoved?.(now.at.id);
			return;
		}
		const { id } = await make(s);
		// Saved from a thread or anywhere: it says where the schedule went (#1101 walk).
		notice({
			title: "Schedule added",
			description: s.next || undefined,
			action: (
				<ToastAction
					altText="Open the schedule"
					onClick={() =>
						void navigate({ to: "/schedules/$id", params: { id } })
					}
				>
					Open
				</ToastAction>
			),
		});
	};
}

const scheduleInput = (s: Saved, from?: Schedule) => ({
	name: s.name,
	repositoryId: s.draft.repositoryId,
	brief: s.text,
	recurrence: s.recurrence,
	harness: s.harness,
	agentInstance: s.draft.agentInstance,
	model: s.model,
	effort: s.effort,
	fast: s.fast,
	accessLevel: s.draft.accessLevel,
	missedPolicy: s.draft.missed,
	catchUpMinutes: from?.catchUpMinutes ?? CATCH_UP_MINUTES,
});
