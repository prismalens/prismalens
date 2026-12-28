// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/wire";
import { ChevronDown, ChevronLeft, Search } from "lucide-react";
import {
	type ReactNode,
	type UIEvent,
	useDeferredValue,
	useId,
	useState,
} from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { fact } from "@/components/kit/fact";
import { Listbox } from "@/components/kit/Listbox";
import { KitPopover } from "@/components/kit/Popover";
import { relTime } from "@/components/kit/rel-time";
import { statusWord } from "@/components/kit/Status";
import { Press } from "@/components/shared/Press";
import { Loading, Problem } from "@/components/shared/State";
import { StatusMark } from "@/components/shell/ThreadStatus";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogRawContent,
	DialogRawTitle,
} from "@/components/ui/dialog";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { useNow } from "@/hooks/use-now";
import {
	useThreadAskState,
	useThreadFeed,
} from "@/lib/api/hooks/use-threads-orpc";
import { shownStatus, statusOf } from "@/lib/thread-status";
import { cn } from "@/lib/utils";
import { ProjectName } from "./ProjectName";

/** Past this many threads the list gets a search field. */
const SEARCH_FROM = 9;
const titleOf = (t: Pick<ThreadRow, "title">) =>
	t.title?.trim() || "New thread";

/** The thread a schedule sends to: one line above the message box, its list a page of its own on a phone. */
export function ThreadPick({
	value,
	onPick,
	onNew,
	fault,
	faultId,
	icons,
	link,
}: {
	/** The picked thread's row; absent while it loads or none is picked. */
	value: { id: string; row?: ThreadRow } | null;
	onPick: (t: ThreadRow) => void;
	/** Leaves for "a new thread each time"; absent where that is not offered. */
	onNew?: () => void;
	fault?: string;
	faultId: string;
	/** Reads as a link in a sentence, with these classes, and not as a picker. */
	link?: string;
	icons: ReadonlyMap<string, string | null | undefined>;
}) {
	const [open, setOpen] = useState(false);
	const phone = useMediaQuery(PHONE);
	const { statusFor } = useThreadAskState();
	const row = value?.row;
	const trigger = link ? (
		<Press
			type="button"
			className={link}
			onClick={phone ? () => setOpen(true) : undefined}
			data-testid="schedule-thread"
		>
			Pick a thread
		</Press>
	) : (
		<Press
			type="button"
			aria-label={row ? `Thread: ${titleOf(row)}` : "Pick a thread"}
			aria-describedby={fault ? faultId : undefined}
			aria-invalid={!!fault || undefined}
			onClick={phone ? () => setOpen(true) : undefined}
			className={cn(
				"flex h-7 min-w-0 items-center gap-2 rounded-control px-2 text-body font-medium hover:bg-surface-3 data-[state=open]:bg-surface-3 max-sm:h-11",
				row ? "text-text-1" : "text-text-2",
				fault && "ring-1 ring-danger",
			)}
			data-testid="schedule-thread"
		>
			{row && (
				<StatusMark
					status={shownStatus(row, statusFor(row.id, statusOf(row)).status)}
				/>
			)}
			<span className="min-w-0 truncate" {...fact("title")}>
				{row ? titleOf(row) : value ? "Loading…" : "Pick a thread"}
			</span>
			<ChevronDown aria-hidden className="size-3.5 shrink-0 text-text-3" />
		</Press>
	);
	const list = (
		<ThreadList
			picked={value?.id ?? null}
			icons={icons}
			onPick={(t) => {
				onPick(t);
				setOpen(false);
			}}
			onNew={
				onNew &&
				(() => {
					setOpen(false);
					onNew();
				})
			}
		/>
	);
	if (phone)
		return (
			<>
				{trigger}
				<Dialog open={open} onOpenChange={setOpen}>
					<DialogRawContent
						aria-describedby={undefined}
						className="fixed inset-0 z-50 flex flex-col bg-canvas p-2 outline-none"
						data-testid="schedule-thread-page"
					>
						<div className="flex h-12 shrink-0 items-center gap-1">
							<Button
								variant="text"
								size="icon-lg"
								aria-label="Back to the schedule"
								onClick={() => setOpen(false)}
							>
								<ChevronLeft />
							</Button>
							<DialogRawTitle className="text-title">
								Pick a thread
							</DialogRawTitle>
						</div>
						{open && list}
					</DialogRawContent>
				</Dialog>
			</>
		);
	return (
		<KitPopover
			open={open}
			onOpenChange={setOpen}
			family="rail"
			side="bottom"
			align="start"
			label="Pick a thread"
			trigger={trigger}
		>
			{open && list}
		</KitPopover>
	);
}

function ThreadList({
	picked,
	onPick,
	onNew,
	icons,
}: {
	picked: string | null;
	onPick: (t: ThreadRow) => void;
	onNew?: () => void;
	icons: ReadonlyMap<string, string | null | undefined>;
}) {
	const [query, setQuery] = useState("");
	const search = useDeferredValue(query.trim());
	const feed = useThreadFeed({ limit: 30, ...(search ? { search } : {}) });
	const { statusFor } = useThreadAskState();
	const now = useNow(60_000);
	const hintId = useId();
	const threads = (feed.data?.pages ?? [])
		.flatMap((p) => p.units.flatMap((u) => u.threads))
		.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
	const many = !!search || !!feed.hasNextPage || threads.length >= SEARCH_FROM;
	const more = (e: UIEvent<HTMLElement>) => {
		const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
		if (
			scrollHeight - scrollTop - clientHeight < 200 &&
			feed.hasNextPage &&
			!feed.isFetchingNextPage
		)
			void feed.fetchNextPage();
	};
	let body: ReactNode;
	if (feed.isPending) body = <Loading rows={5} />;
	else if (feed.isError && !threads.length)
		body = (
			<Problem
				text="Threads did not load."
				onRetry={() => void feed.refetch()}
			/>
		);
	else if (!threads.length)
		body = (
			<div className="grid justify-items-start gap-1 px-2 py-2">
				<p className="text-body text-text-2" role="status">
					{search ? `No thread matches “${search}”` : "No threads yet"}
				</p>
				<div className="-ml-2 flex flex-wrap">
					{search && (
						<Button variant="text" onClick={() => setQuery("")}>
							Clear search
						</Button>
					)}
					{onNew && (
						<Button variant="text" onClick={onNew}>
							Use a new thread each time
						</Button>
					)}
				</div>
			</div>
		);
	else
		body = threads.map((t) => {
			const status = shownStatus(t, statusFor(t.id, statusOf(t)).status);
			return (
				<Listbox.Option
					key={t.id}
					value={t.id}
					onSelect={() => onPick(t)}
					data-picked={t.id === picked || undefined}
					// Picking the one already picked changes nothing.
					data-no-edit={t.id === picked || undefined}
					className="grid cursor-default grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5 rounded-control px-2 py-2 data-[picked]:bg-surface-3 data-[selected=true]:bg-row-hover"
					data-testid="schedule-thread-option"
				>
					<StatusMark status={status} className="h-5" />
					<span className="line-clamp-2 text-body text-text-1">
						{titleOf(t)}
						{t.id === picked && <span className="sr-only">, picked</span>}
					</span>
					<span className="col-start-2 flex min-w-0 items-center gap-1.5 text-meta text-text-3">
						{t.harness && <AgentMark id={t.harness} className="size-3.5" />}
						<ProjectName
							name={t.projectName}
							iconUrl={t.repositoryId ? icons.get(t.repositoryId) : null}
						/>
						<span className="shrink-0 tabular-nums">
							· {relTime(t.lastActivityAt, now, { past: true })}
						</span>
						{status !== "done" && status !== "settled" && (
							<span className="shrink-0" {...fact("status")}>
								· {statusWord(status)}
							</span>
						)}
					</span>
				</Listbox.Option>
			);
		});
	return (
		<Listbox
			shouldFilter={false}
			label="Threads"
			className="flex min-h-0 flex-1 flex-col outline-none"
			// Typing here is a search, not a change to the form around it.
			onInput={(e) => e.stopPropagation()}
		>
			{many && (
				<div className="flex h-10 shrink-0 items-center gap-2 px-3 text-text-3 shadow-[0_1px_0_var(--hairline)]">
					<Search className="size-3.5 shrink-0" aria-hidden />
					<Listbox.Search
						value={query}
						onValueChange={setQuery}
						placeholder="Search threads"
						aria-label="Search threads"
						aria-describedby={hintId}
						className="h-9 w-full min-w-0 bg-transparent text-body text-text-1 outline-none placeholder:text-text-3"
						data-testid="schedule-thread-search"
					/>
				</div>
			)}
			<Listbox.Items
				tabIndex={many ? undefined : 0}
				onScroll={more}
				aria-busy={feed.isFetching}
				className={cn(
					"min-h-0 overflow-y-auto p-1 outline-none max-md:flex-1",
					many ? "md:h-72" : "md:max-h-72",
				)}
			>
				{body}
			</Listbox.Items>
			{many && (
				<p id={hintId} className="sr-only">
					Search by title, project or agent
				</p>
			)}
		</Listbox>
	);
}
