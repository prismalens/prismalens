// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Design study, made-up data: one scheduled task that the person and the agent both manage.
import { ArrowUp, Bot, CalendarClock, ChevronDown, ChevronRight, Clock, FolderGit2, Pause, Pencil, Play, Repeat, Trash2, TriangleAlert, Zap } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Ring } from "@/components/shared/Ring";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { GallerySection } from "./gallery";

type State = "on" | "running" | "paused" | "failed" | "halted" | "held";
interface Task {
	id: string;
	name: string;
	say: string;
	when: string;
	next: string;
	state: State;
	/** The thread it continues; none starts a new thread each run. */
	thread?: string;
	project?: string;
	last?: string;
	byAgent?: boolean;
	/** Agent-made repeats end by themselves unless the person removes it. */
	ends?: string;
}

const NIGHTLY: Task = { id: "t1", name: "Check the nightly run", say: "Read last night's test run. If anything failed, find the first bad commit and say which.", when: "Weekdays at 09:00", next: "in 2h", state: "on", thread: "Flaky test in payments", project: "acme/checkout", last: "All 412 tests passed, 4m" };
const DEPLOY: Task = { id: "t2", name: "Watch the deploy", say: "Check the error rate. Stop when it has been flat for an hour.", when: "Every 30 min", next: "in 12m", state: "on", thread: "Flaky test in payments", project: "acme/checkout", last: "Error rate flat", byAgent: true, ends: "Ends 21 Jan" };
const DEPS: Task = { id: "t3", name: "Update dependencies", say: "Open one pull request with the week's safe updates.", when: "Mondays at 08:00", next: "Mon", state: "on", project: "acme/docs", last: "Opened #418" };
const NEWS: Task = { id: "t9", name: "Read the release notes", say: "List what changed in the tools I use.", when: "Fridays at 09:00", next: "Fri", state: "on", project: "No project", last: "3 changes" };
const PAUSED: Task = { ...NIGHTLY, id: "t4", name: "Summarise open issues", when: "Fridays at 16:00", next: "", state: "paused" };
const FAILED: Task = { ...NIGHTLY, id: "t5", name: "Back up the fixtures", when: "Every day at 02:00", next: "in 9h", state: "failed", last: "The storage key was rejected." };
const RUNNING: Task = { ...DEPLOY, id: "t6", state: "running", next: "1m so far" };
const HALTED: Task = { ...NIGHTLY, id: "t8", name: "Sync the changelog", state: "halted", next: "", last: "Paused after 3 failures: the branch is gone." };
const HELD: Task[] = [{ ...DEPLOY, state: "held", next: "Held" }, { ...NIGHTLY, state: "held", next: "Held" }];
const ONCE: Task = { id: "t7", name: "Remind me to merge #331", say: "Say whether #331 can merge.", when: "Once, today at 17:00", next: "in 3h", state: "on", thread: "Draft the rollback PR", project: "acme/checkout", byAgent: true };

/** One slot, one icon: it turns with the task's state. */
const Mark = ({ state }: { state: State }) => (
	<span role="img" aria-label={{ on: "On", running: "Running", paused: "Paused", failed: "Last run failed", halted: "Paused by PrismaLens", held: "Held" }[state]} className="flex size-4 shrink-0 items-center justify-center">
		{state === "running" ? <Ring className="size-3.5" /> : state === "failed" ? <TriangleAlert className="size-3.5 text-danger" /> : state === "halted" ? <TriangleAlert className="size-3.5 text-warn" /> : state === "paused" ? <Pause className="size-3.5 text-text-3" /> : <Clock className="size-3.5 text-text-3" />}
	</span>
);
const IconButton = ({ label, icon: Icon }: { label: string; icon: typeof Zap }) => (
	<button type="button" aria-label={label} title={label} className="flex size-6 items-center justify-center rounded-control text-text-2 hover:bg-surface-3 hover:text-text-1">
		<Icon aria-hidden className="size-3.5" />
	</button>
);

function Row({ t, hover = false }: { t: Task; hover?: boolean }) {
	const failed = t.state === "failed" || t.state === "halted";
	return (
		<div className={cn("group/task flex min-w-0 items-start gap-2 rounded-control px-2 py-1 hover:bg-row-hover", hover && "bg-row-hover")}>
			<span className="mt-0.5"><Mark state={t.state} /></span>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className={cn("truncate", failed ? "font-medium text-text-1" : t.state === "paused" ? "text-text-3" : "text-text-2")}>{t.name}</span>
				{failed && <span className="text-meta text-text-2">{t.last}</span>}
			</span>
			<span className={cn("mt-0.5 shrink-0 text-meta text-text-3 tabular-nums group-hover/task:hidden", hover && "hidden")}>{t.next}</span>
			<span className={cn("-my-0.5 hidden shrink-0 group-hover/task:flex", hover && "flex")}>
				<IconButton label="Run now" icon={Zap} />
				<IconButton label={t.state === "paused" ? "Resume" : "Pause"} icon={t.state === "paused" ? Play : Pause} />
			</span>
		</div>
	);
}

const Plain = ({ icon: Icon, children, end }: { icon: typeof Bot; children: ReactNode; end?: ReactNode }) => (
	<div className="flex h-7 items-center gap-2 px-2 text-text-2">
		<span className="flex size-4 items-center justify-center"><Icon aria-hidden className="size-3.5 text-text-3" /></span>
		<span className="flex-1 truncate">{children}</span>
		{end}
	</div>
);

/** The details box: a failed run joins what wants you; the rest sit under the agents, next run at the right. */
function Box({ tasks, hover }: { tasks: readonly Task[]; hover?: string }) {
	const failed = tasks.filter((t) => t.state === "failed" || t.state === "halted");
	const rest = tasks.filter((t) => !failed.includes(t));
	return (
		<div className="w-[280px] bg-canvas p-3">
			<section aria-label="Details" className="flex flex-col gap-3 rounded-pool bg-surface-2 p-1.5 text-body shadow-(--shadow-raised)">
				{failed.length > 0 && (
					<div className="flex flex-col gap-1">
						{failed.map((t) => <div key={t.id} className={cn("rounded-[4px] py-1", t.state === "halted" ? "bg-warn/10" : "bg-danger/10")}><Row t={t} hover={hover === t.id} /></div>)}
					</div>
				)}
				<div className="flex flex-col">
					<Plain icon={Bot} end={<ChevronRight aria-hidden className="size-3.5 text-text-3" />}>3 sub-agents</Plain>
				</div>
				{rest.length > 0 && (
					<div className="flex flex-col">
						{rest.slice(0, 3).map((t) => <Row key={t.id} t={t} hover={hover === t.id} />)}
						{rest.length > 3 && <Plain icon={CalendarClock} end={<ChevronRight aria-hidden className="size-3.5 text-text-3" />}>{rest.length - 3} more</Plain>}
					</div>
				)}
				<Plain icon={FolderGit2}>acme/checkout</Plain>
			</section>
		</div>
	);
}

const HoverCard = ({ t }: { t: Task }) => (
	<div className="floating flex w-[320px] flex-col gap-2 rounded-pool p-2.5 text-body">
		<p className="text-text-1">{t.say}</p>
		<p className="text-meta text-text-2">{t.when}{t.state === "paused" ? " · paused" : t.state === "held" ? " · held since you stopped this thread" : ` · next ${t.next}`}</p>
		<p className="text-meta text-text-3">Last run: <button type="button" className="text-text-2 underline underline-offset-2">{t.last}</button>
			{t.byAgent && <span className="block">{["Made by the agent", t.ends].filter(Boolean).join(" · ")}</span>}</p>
	</div>
);
const Menu = ({ t }: { t: Task }) => (
	<div role="menu" className="floating flex w-[200px] flex-col rounded-pool p-1 text-body text-text-1">
		{([["Run now", Zap], [t.state === "paused" ? "Resume" : "Pause", t.state === "paused" ? Play : Pause], ["Edit", Pencil], ["Delete", Trash2]] as const).map(([label, Icon]) => (
			<button key={label} type="button" role="menuitem" className={cn("flex h-8 items-center gap-2 rounded-control px-2 text-left hover:bg-surface-3", label === "Delete" && "mt-1 text-danger")}>
				<Icon aria-hidden className="size-3.5" />
				{label}
			</button>
		))}
	</div>
);

const Seg = ({ label, options, value, onPick }: { label: string; options: readonly string[]; value: string; onPick: (v: string) => void }) => (
	<fieldset className="flex gap-1 rounded-control bg-surface-1 p-1">
		<legend className="sr-only">{label}</legend>
		{options.map((o) => (
			<button key={o} type="button" aria-pressed={o === value} onClick={() => onPick(o)} className={cn("h-7 flex-1 rounded-[4px] px-3 text-text-2", o === value && "bg-surface-3 font-medium text-text-1")}>{o}</button>
		))}
	</fieldset>
);
const Field = ({ children }: { children: ReactNode }) => <span className="inline-flex h-8 items-center gap-1 rounded-control bg-surface-1 px-2.5 text-text-1 tabular-nums">{children}</span>;

/** Three answers and one sentence that says them back; the rest keeps its default behind one line. */
function TaskDialog({ thread, cron, project = "acme/checkout" }: { thread?: string; cron?: boolean; project?: string }) {
	const [kind, setKind] = useState(cron ? "Custom" : "On days");
	const [where, setWhere] = useState(thread ? "This thread" : "New thread each time");
	const [more, setMore] = useState(false);
	const said = { Once: "Once, today at 17:00", Every: "Every 30 min, next in 30 min", "On days": "Weekdays at 09:00, next tomorrow", Custom: "On the 1st at 09:00, next 1 Jan" }[kind];
	return (
		<div role="dialog" aria-label="Schedule" className="floating flex w-[480px] flex-col gap-4 rounded-pool p-5 text-body">
			<input aria-label="Name" defaultValue={NIGHTLY.name} className="-mx-2 rounded-control bg-transparent px-2 py-1 font-medium text-heading text-text-1 outline-none hover:bg-surface-1 focus-visible:ring-2 focus-visible:ring-accent" />
			<div className="min-h-20 rounded-control bg-surface-1 px-3 py-2 text-text-1">{NIGHTLY.say}</div>
			<div className="flex flex-col gap-2">
				<Seg label="When" options={["Once", "Every", "On days", ...(cron ? ["Custom"] : [])]} value={kind} onPick={setKind} />
				<div className="flex flex-wrap items-center gap-2 text-text-2">
					{kind === "Once" && <><Field>Today <ChevronDown aria-hidden className="size-3.5 text-text-3" /></Field> at <Field>17:00</Field></>}
					{kind === "Every" && <><Field>30</Field><Field>minutes <ChevronDown aria-hidden className="size-3.5 text-text-3" /></Field></>}
					{kind === "Custom" && <Field><span className="font-mono text-mono">0 9 1 * *</span></Field>}
					{kind === "On days" && (
						<>
							<span className="flex gap-1">
								{["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: seven fixed days
									<span key={i} className={cn("flex size-8 items-center justify-center rounded-full text-meta", i < 5 ? "bg-surface-3 font-medium text-text-1" : "bg-surface-1 text-text-3")}>{d}</span>
								))}
							</span>
							at <Field>09:00</Field>
						</>
					)}
				</div>
			</div>
			{thread && <Seg label="Where" options={["This thread", "New thread each time"]} value={where} onPick={setWhere} />}
			{where !== "This thread" && (
				<div className="flex items-center gap-2 text-text-2">
					in <Field>{project} <ChevronDown aria-hidden className="size-3.5 text-text-3" /></Field> with <Field>Opus 5.5 <ChevronDown aria-hidden className="size-3.5 text-text-3" /></Field><Field>Ask always <ChevronDown aria-hidden className="size-3.5 text-text-3" /></Field>
				</div>
			)}
			<button type="button" aria-expanded={more} onClick={() => setMore((o) => !o)} className="flex items-center gap-1 self-start text-meta text-text-3 hover:text-text-1">
				<ChevronRight aria-hidden className={cn("size-3.5", more && "rotate-90")} />
				{where === "This thread" ? "Asks wait for you." : "An ask lapses after 10 minutes."} A missed run starts once, within 6 hours.
			</button>
			<div className="flex items-center gap-3">
				<p className="min-w-0 flex-1 text-text-1">{said}{where !== "This thread" && <span className="block text-meta text-text-3">A new thread each time</span>}</p>
				<Button variant="ghost">Cancel</Button>
				<Button variant="primary">{cron ? "Save" : "Schedule"}</Button>
			</div>
		</div>
	);
}

/** Every task on the machine, failed first, then by next run. */
const Page = ({ tasks }: { tasks: readonly Task[] }) => (
	<div className="flex w-[760px] flex-col gap-3 bg-canvas p-5 text-body">
		<div className="flex items-center">
			<h1 className="flex-1 text-text-1 text-title">Schedules</h1>
			<Button variant="secondary">New</Button>
		</div>
		{tasks.length === 0 ? (
			<p className="text-text-3">Nothing is scheduled. Start one here, or ask an agent to check something later.</p>
		) : (
			<div className="flex flex-col">
				{tasks.map((t) => (
					<div key={t.id} className="group/task grid grid-cols-[16px_minmax(0,1fr)_160px_96px] items-start gap-x-3 rounded-control px-2 py-2 hover:bg-row-hover">
						<span className="mt-0.5"><Mark state={t.state} /></span>
						<span className="flex min-w-0 flex-col gap-0.5">
							<span className={cn("truncate", t.state === "failed" || t.state === "halted" ? "font-medium text-text-1" : t.state === "paused" ? "text-text-3" : "text-text-1")}>{t.name}</span>
							{(t.state === "failed" || t.state === "halted") && <span className="text-meta text-text-1">{t.last}</span>}
							<span className="truncate text-meta text-text-3">
								{[t.project, t.thread ?? "New thread each time"].filter(Boolean).join(" · ")}
							</span>
						</span>
						<span className="mt-0.5 truncate text-meta text-text-2">{t.when}</span>
						{t.state === "held" ? <span className="flex justify-end gap-1.5 text-meta text-text-3"><span className="mt-0.5">Held</span><button type="button" className="rounded-control px-1 py-0.5 font-medium text-text-1 hover:bg-surface-3">Resume</button></span> : <span className="mt-0.5 text-right text-meta text-text-3 tabular-nums">{t.next}</span>}
					</div>
				))}
			</div>
		)}
	</div>
);

const Composer = () => (
	<div className="flex w-[560px] flex-col items-end gap-2 bg-canvas p-4 text-body">
		<div role="menu" className="floating flex w-[200px] flex-col rounded-pool p-1 text-text-1">
			<button type="button" role="menuitem" className="flex h-8 items-center gap-2 rounded-control px-2 text-left hover:bg-surface-3"><Clock aria-hidden className="size-3.5" />Send later</button>
			<button type="button" role="menuitem" className="flex h-8 items-center gap-2 rounded-control bg-surface-3 px-2 text-left"><Repeat aria-hidden className="size-3.5" />Repeat</button>
		</div>
		<div className="flex w-full flex-col gap-6 rounded-pool bg-surface-2 p-4">
			<p className="text-text-1">{NIGHTLY.say}</p>
			<div className="flex justify-end gap-0.5">
				<span className="flex size-8 items-center justify-center rounded-l-full bg-accent-solid text-accent-fg"><ArrowUp aria-hidden className="size-4" /></span>
				<span className="flex h-8 w-6 items-center justify-center rounded-r-full bg-accent-solid text-accent-fg"><ChevronDown aria-hidden className="size-3.5" /></span>
			</div>
		</div>
	</div>
);

const RUNS = [["Today 09:00", "failed", "The storage key was rejected.", "12s"], ["Fri 09:00", "ok", "All 412 tests passed.", "4m"], ["Thu 09:00", "missed", "Missed: this computer was off.", ""], ["Wed 09:00", "ok", "One flaky test, passed on retry.", "6m"]] as const;
/** One task opened: what it says, when, and every run with its own result. */
const History = () => (
	<div className="flex w-[600px] flex-col gap-4 bg-canvas p-5 text-body">
		<div className="flex items-center gap-2"><h1 className="flex-1 text-text-1 text-title">{NIGHTLY.name}</h1><IconButton label="Run now" icon={Zap} /><IconButton label="Pause" icon={Pause} /><IconButton label="Edit" icon={Pencil} /></div>
		<p className="text-text-2">{NIGHTLY.say}</p>
		<p className="text-meta text-text-3">{NIGHTLY.when} · next tomorrow · {NIGHTLY.thread}</p>
		<div className="flex flex-col">
			{RUNS.map(([at, state, said, took]) => (
				<button key={at} type="button" className="grid grid-cols-[16px_minmax(0,1fr)_120px_32px] items-center gap-x-3 rounded-control px-2 py-1.5 text-left hover:bg-row-hover">
					<span className="flex size-4 items-center justify-center">{state === "failed" && <TriangleAlert aria-label="Failed" className="size-3.5 text-danger" />}{state === "missed" && <Clock aria-label="Missed" className="size-3.5 text-text-3" />}</span>
					<span className={cn("truncate", state === "failed" ? "text-text-1" : state === "missed" ? "text-text-3" : "text-text-2")}>{said}</span>
					<span className="text-meta text-text-3">{at}</span>
					<span className="text-right text-meta text-text-3 tabular-nums">{took}</span>
				</button>
			))}
		</div>
	</div>
);

/** After Stop, the thread says what is held and how it goes on. */
const Stopped = () => (
	<div className="flex w-[560px] flex-col gap-3 bg-canvas p-4 text-body">
		<p className="text-text-1">Reading the error rate for the last hour.</p>
		<div className="flex items-center gap-2 text-meta text-text-3">
			<Clock aria-hidden className="size-3.5" />
			<span className="text-text-2">Stopped. 2 scheduled, held until your next message</span>
			<button type="button" className="rounded-control px-1.5 py-0.5 font-medium text-text-1 hover:bg-surface-3">Resume</button>
		</div>
	</div>
);

/** One yes covers every run, so it shows what will run, how often and with what access. */
const Approve = () => (
	<div className="floating flex w-[320px] flex-col gap-2 rounded-pool p-2.5 text-body">
		<p className="font-medium text-text-1">Start a new thread every weekday at 09:00?</p>
		<p className="rounded-control bg-surface-3 px-2 py-1 text-meta text-text-1">{NIGHTLY.say}</p>
		<p className="text-meta text-text-3">acme/checkout · Opus 5.5 · Ask always · until 21 Jan</p>
		<div className="flex gap-1.5"><Button size="sm" variant="primary">Approve</Button><Button size="sm" variant="secondary">Decline</Button></div>
	</div>
);

/** The line an agent's own schedule leaves in the thread, with the way to stop it on the line. */
const Notice = () => (
	<div className="flex w-[560px] flex-col gap-3 bg-canvas p-4 text-body">
		<p className="text-text-1">The deploy is out. I will keep an eye on the error rate and tell you if it moves.</p>
		<div className="flex items-center gap-2 text-meta text-text-3">
			<Clock aria-hidden className="size-3.5" />
			<span className="text-text-2">Scheduled Watch the deploy</span>
			<span>every 30 min</span>
			<button type="button" className="rounded-control px-1.5 py-0.5 font-medium text-text-1 hover:bg-surface-3">Pause</button>
		</div>
	</div>
);

const Settle = ({ held = false }: { held?: boolean }) => (
	<div className="w-[300px] bg-surface-1 p-2 text-meta">
		<div className="flex flex-col gap-1 rounded-control bg-surface-2 px-2.5 py-1.5 text-text-2">
			<span className="flex items-center"><span className="min-w-0 flex-1 truncate">Settled Flaky test in payments</span><button type="button" className="rounded-control px-1.5 font-medium text-text-1">Undo</button></span>
			<span className="flex items-center gap-1.5"><Clock aria-hidden className="size-3" /><span className="flex-1">{held ? "2 scheduled, held" : "2 scheduled, back in 2h"}</span><button type="button" className="rounded-control px-1.5 font-medium text-text-1">{held ? "Resume" : "Pause them"}</button></span>
		</div>
	</div>
);

export const tasksGallery: GallerySection[] = [
	{ id: "sched-box-none", title: "Scheduled: box, none", render: () => <Box tasks={[]} /> },
	{ id: "sched-box-one", title: "Scheduled: box, one", render: () => <Box tasks={[NIGHTLY]} /> },
	{ id: "sched-box-many", title: "Scheduled: box, running, on, paused, and more", render: () => <Box tasks={[RUNNING, NIGHTLY, PAUSED, ONCE]} /> },
	{ id: "sched-box-failed", title: "Scheduled: box, the last run failed", render: () => <Box tasks={[FAILED, NIGHTLY]} /> },
	{ id: "sched-box-halted", title: "Scheduled: box, one failed and PrismaLens paused one", render: () => <Box tasks={[FAILED, HALTED, NIGHTLY]} /> },
	{ id: "sched-box-held", title: "Scheduled: box, after Stop", render: () => <Box tasks={HELD} /> },
	{ id: "sched-box-hover", title: "Scheduled: box row under the pointer, its card and its menu", render: () => <div className="flex items-start gap-3"><HoverCard t={DEPLOY} /><Box tasks={[DEPLOY, PAUSED]} hover="t2" /><Menu t={DEPLOY} /></div> },
	{ id: "sched-dialog", title: "Scheduled: the one dialog, from a thread", render: () => <TaskDialog thread="Flaky test in payments" /> },
	{ id: "sched-dialog-new", title: "Scheduled: the one dialog, from the page", render: () => <TaskDialog /> },
	{ id: "sched-dialog-cron", title: "Scheduled: the one dialog, a rule it has no buttons for", render: () => <TaskDialog cron project="No project" /> },
	{ id: "sched-history", title: "Scheduled: one task and its runs", render: () => <History /> },
	{ id: "sched-stopped", title: "Scheduled: Stop, with tasks on", render: () => <Stopped /> },
	{ id: "sched-approve", title: "Scheduled: the agent wants new threads", render: () => <Approve /> },
	{ id: "sched-page", title: "Scheduled: every task", render: () => <Page tasks={[FAILED, HALTED, RUNNING, NIGHTLY, ONCE, DEPS, NEWS, { ...DEPLOY, id: "t10", name: "Check the canary", state: "held", next: "Held", thread: "Roll out the canary" }, PAUSED]} /> },
	{ id: "sched-page-empty", title: "Scheduled: every task, none yet", render: () => <Page tasks={[]} /> },
	{ id: "sched-composer", title: "Scheduled: send later or repeat, from the composer", render: () => <Composer /> },
	{ id: "sched-notice", title: "Scheduled: the agent made one", render: () => <Notice /> },
	{ id: "sched-settle", title: "Scheduled: settling a thread that has some", render: () => <Settle /> },
	{ id: "sched-settle-held", title: "Scheduled: settling a stopped thread", render: () => <Settle held /> },
];
