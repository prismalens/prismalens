// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One connected app: its limits, what it did, and Disconnect. */
import type {
	ToolClient,
	ToolClientEvent,
	ToolClientLimits,
} from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Read } from "@/components/kit/Read";
import { Time } from "@/components/kit/Time";
import { Confirm } from "@/components/shared/Confirm";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Empty, Loading, NotFound, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ToastAction } from "@/components/ui/toast";
import { useNow } from "@/hooks/use-now";
import { useToast } from "@/hooks/use-toast";
import {
	useDisconnectToolClient,
	useSetToolClientRemoved,
	useToolClientActivity,
	useToolClients,
	useUpdateToolClient,
} from "@/lib/api/hooks/use-tool-clients-orpc";
import { useRead } from "@/lib/api/read";
import { formatDate } from "@/lib/format-time";
import { AppMark, AppUse } from "./AppParts";
import { BY_LABEL, eventLine, offLine } from "./app-text";
import { Connect, PortHeld } from "./Connect";
import { LimitRows, type ProjectList } from "./Limits";

type StopResult = NonNullable<
	ReturnType<typeof useDisconnectToolClient>["data"]
>["threads"][number];

const NAME_MAX = 40;

/** Saves on Enter or on leaving it; an empty name goes back to the saved one. */
function NameField({
	name,
	onSave,
}: {
	name: string;
	onSave: (name: string) => void;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const save = () => {
		const next = draft?.trim();
		if (next && next !== name) onSave(next);
		setDraft(null);
	};
	return (
		<Input
			value={draft ?? name}
			maxLength={NAME_MAX}
			autoComplete="off"
			aria-label="Name"
			onChange={(e) => setDraft(e.target.value)}
			onBlur={save}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.currentTarget.blur();
				if (e.key === "Escape" && draft !== null) {
					e.stopPropagation();
					setDraft(null);
				}
			}}
			className="h-8 w-56 max-sm:w-full"
			data-testid="app-name"
		/>
	);
}

/** One line per thing the app did; the thread is a link while it exists. */
export function ActivityList({
	events,
	now,
}: {
	events: readonly ToolClientEvent[];
	now: number | null;
}) {
	return (
		<Pool>
			{events.map((e) => (
				<Row
					key={e.id}
					testId={`app-event-${e.id}`}
					label={
						<span className={e.what === "denied" ? "text-warn" : undefined}>
							{eventLine(e)}
						</span>
					}
					meta={
						e.thread ? (
							<Link
								to="/threads/$id"
								params={{ id: e.thread.id }}
								className="block truncate text-text-2 hover:text-text-1"
							>
								{e.thread.title}
							</Link>
						) : (
							BY_LABEL[e.by]
						)
					}
					trailing={
						<Time at={e.at} now={now} past className="text-meta text-text-3" />
					}
				/>
			))}
		</Pool>
	);
}

function Activity({ id, now }: { id: string; now: number | null }) {
	const query = useToolClientActivity(id);
	const events = query.data?.pages.flatMap((p) => p.events) ?? [];
	return (
		<SettingGroup title="Activity" testId="app-activity">
			{query.isPending ? (
				<Loading rows={3} />
			) : !query.data ? (
				<Problem
					text="Could not read its activity"
					onRetry={() => void query.refetch()}
				/>
			) : events.length === 0 ? (
				<Empty text="Nothing yet" />
			) : (
				<>
					<ActivityList events={events} now={now} />
					{query.isFetchNextPageError ? (
						<Problem
							text="Could not read more"
							onRetry={() => void query.fetchNextPage()}
						/>
					) : (
						query.hasNextPage && (
							<Button
								variant="text"
								size="sm"
								className="mt-1 -ml-2"
								disabled={query.isFetchingNextPage}
								onClick={() => void query.fetchNextPage()}
								data-testid="app-activity-more"
							>
								{query.isFetchingNextPage ? "Loading" : "Show more"}
							</Button>
						)
					)}
				</>
			)}
		</SettingGroup>
	);
}

const WAKE_WORDS: Record<StopResult["wakes"][number], string> = {
	timer: "a timer",
	pull_request: "a pull request it watches",
	command: "a command it runs",
	thread: "another thread",
};

const wakeLine = (wakes: StopResult["wakes"]) =>
	`Stopped, but ${new Intl.ListFormat("en", { type: "disjunction" }).format(
		wakes.map((w) => WAKE_WORDS[w]),
	)} can start it again`;

/** An app that is off can still have threads running: its count, and one press to stop them. */
export function StillRunning({
	running,
	stopping,
	onStop,
}: {
	running: number;
	stopping: boolean;
	onStop: () => void;
}) {
	if (!running) return null;
	return (
		<div role="status" className="mb-6" data-testid="app-running-after">
			<Pool>
				<Row
					label={
						running === 1
							? "1 thread is still running"
							: `${running} threads are still running`
					}
					trailing={
						<Button
							variant="secondary"
							size="sm"
							disabled={stopping}
							onClick={onStop}
							data-testid="app-stop-running"
						>
							{stopping ? "Stopping" : running === 1 ? "Stop it" : "Stop them"}
						</Button>
					}
				/>
			</Pool>
		</div>
	);
}

/** Threads that outlived Stop them too, or that something can start again. */
export function StopResults({ threads }: { threads: readonly StopResult[] }) {
	const left = threads.filter(
		(t) => t.result === "not_stopped" || t.wakes.length > 0,
	);
	if (!left.length) return null;
	return (
		<div role="status" className="mb-6" data-testid="app-still-running">
			<Pool>
				{left.map(({ thread, result, wakes }) => (
					<Row
						key={thread.id}
						label={
							<Link
								to="/threads/$id"
								params={{ id: thread.id }}
								className="block truncate hover:text-text-1"
							>
								{thread.title}
							</Link>
						}
						wholeMeta
						meta={
							<span className="text-warn">
								{result === "not_stopped"
									? "Could not be stopped"
									: wakeLine(wakes)}
							</span>
						}
					/>
				))}
			</Pool>
		</div>
	);
}

export function AppDetailView({
	app,
	limits,
	list,
	now,
	error,
	stopped,
	stopping,
	onStop,
	activity,
	again,
	onAgain,
	onName,
	onLimits,
	onDisconnect,
	onRemove,
}: {
	app: ToolClient;
	/** What the controls show: a change still being saved counts. */
	limits: ToolClientLimits;
	list: ProjectList;
	now: number | null;
	error: Error | null;
	stopped: readonly StopResult[];
	stopping: boolean;
	onStop: () => void;
	activity: ReactNode;
	/** How an app that is off signs in again, while the person has it open. */
	again: ReactNode;
	onAgain: () => void;
	onName: (name: string) => void;
	onLimits: (limits: ToolClientLimits) => void | Promise<unknown>;
	onDisconnect: () => void;
	onRemove: () => void;
}) {
	const on = app.state === "connected";
	return (
		<>
			<div className="mb-6 flex min-w-0 flex-wrap items-center gap-3">
				<AppMark kind={app.kind} />
				<div className="min-w-0 flex-1 max-sm:basis-[calc(100%-2.75rem)]">
					<h2
						className="wrap-anywhere text-title font-semibold text-text-1"
						data-testid="app-detail-title"
					>
						{app.name}
					</h2>
					<p className="text-meta wrap-anywhere text-text-3">
						{on ? (
							<>
								{`Connected ${formatDate(app.allowedAt)} through ${app.through} · `}
								<AppUse app={app} now={now} />
							</>
						) : (
							offLine(app)
						)}
					</p>
				</div>
				<span className="flex flex-wrap items-center gap-2 max-sm:pl-11">
					{!on && (
						<Button
							variant="secondary"
							size="sm"
							aria-expanded={!!again}
							onClick={onAgain}
							data-testid="app-connect-again"
						>
							{again ? "Cancel" : "Connect again"}
						</Button>
					)}
					<Button
						variant="secondary"
						size="sm"
						onClick={on ? onDisconnect : onRemove}
						data-testid={on ? "app-disconnect" : "app-remove"}
					>
						{on ? "Disconnect" : "Remove"}
					</Button>
				</span>
				{!on && again && <div className="basis-full">{again}</div>}
			</div>
			<MutationError error={error} className="mb-4" />
			{!on && (
				<StillRunning
					running={app.running}
					stopping={stopping}
					onStop={onStop}
				/>
			)}
			<StopResults threads={stopped} />
			<SettingGroup title="Name and limits" testId="app-detail-limits">
				<Pool>
					<SettingRow label="Name" testId="app-limit-name">
						<NameField name={app.name} onSave={onName} />
					</SettingRow>
					<LimitRows
						name={app.name}
						value={limits}
						onChange={onLimits}
						list={list}
					/>
				</Pool>
			</SettingGroup>
			{activity}
		</>
	);
}

/** Asked only while the app has threads running; with none, Disconnect acts at once. */
export function DisconnectConfirm({
	app,
	open,
	onOpenChange,
	onConfirm,
}: {
	app: ToolClient;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: (stopRunning: boolean) => Promise<unknown>;
}) {
	const [stop, setStop] = useState(false);
	const one = app.running === 1;
	return (
		<Confirm
			open={open}
			onOpenChange={onOpenChange}
			tone="plain"
			title={`Disconnect ${app.name}?`}
			description={
				one
					? "Its running thread keeps going."
					: `Its ${app.running} running threads keep going.`
			}
			confirmLabel="Disconnect"
			onConfirm={() => onConfirm(stop)}
			testId="app-disconnect-confirm"
		>
			<label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-body text-text-1">
				<Checkbox
					checked={stop}
					onCheckedChange={(v) => setStop(v === true)}
					data-testid="app-stop-too"
				/>
				{one ? "Stop it too" : "Stop them too"}
			</label>
		</Confirm>
	);
}

export function AppDetail({ id, list }: { id: string; list: ProjectList }) {
	const read = useRead("connected apps", useToolClients());
	const update = useUpdateToolClient();
	const disconnect = useDisconnectToolClient();
	const remove = useSetToolClientRemoved();
	const navigate = useNavigate();
	const { toast } = useToast();
	const now = useNow();
	const [asking, setAsking] = useState(false);
	const [asked, setAsked] = useState(0);
	const [again, setAgain] = useState(false);
	const back = (
		<Link
			to="/settings"
			search={{ tab: "apps" }}
			className="mb-4 inline-flex min-h-6 items-center gap-1.5 text-body text-text-2 hover:text-text-1"
			data-testid="app-detail-back"
		>
			<ArrowLeft className="size-4" aria-hidden />
			All connected apps
		</Link>
	);
	const takeOut = async (app: ToolClient) => {
		await remove.mutateAsync({ id, removed: true });
		void navigate({ to: "/settings", search: { tab: "apps" } });
		const bringBack = () => remove.mutate({ id, removed: false });
		toast({
			title: `${app.name} removed`,
			action: (
				<ToastAction altText={`Bring ${app.name} back`} onClick={bringBack}>
					Undo
				</ToastAction>
			),
		});
	};
	return (
		<div data-testid="app-detail">
			{back}
			<Read
				read={read}
				failed="Could not read this app"
				empty={null}
				loading={<Loading rows={3} />}
			>
				{({ clients, addresses }) => {
					const app = clients.find((c) => c.id === id);
					if (!app)
						return (
							<NotFound text="This app is no longer in the list." back={null} />
						);
					return (
						<>
							{app.address === "local" && <PortHeld addresses={addresses} />}
							<AppDetailView
								app={app}
								limits={
									(update.isPending && update.variables?.limits) || app.limits
								}
								list={list}
								now={now}
								error={update.error ?? disconnect.error ?? remove.error}
								stopped={disconnect.data?.threads ?? []}
								stopping={disconnect.isPending}
								onStop={() => disconnect.mutate({ id, stopRunning: true })}
								activity={<Activity id={id} now={now} />}
								onName={(name) => update.mutate({ id, name })}
								onLimits={(limits) => update.mutateAsync({ id, limits })}
								again={again && <Connect addresses={addresses} again={app} />}
								onAgain={() => setAgain(!again)}
								onDisconnect={() => {
									setAgain(false);
									if (app.running > 0) {
										setAsked(asked + 1);
										setAsking(true);
									} else disconnect.mutate({ id, stopRunning: false });
								}}
								onRemove={() => void takeOut(app).catch(() => {})}
							/>
							<DisconnectConfirm
								// Each question starts with the box clear.
								key={asked}
								app={app}
								open={asking}
								onOpenChange={setAsking}
								onConfirm={(stopRunning) =>
									disconnect.mutateAsync({ id, stopRunning })
								}
							/>
						</>
					);
				}}
			</Read>
		</div>
	);
}
