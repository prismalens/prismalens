// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as P from "@radix-ui/react-popover";
import { useNavigate, useParams } from "@tanstack/react-router";
import { MessageSquare, Plus, Search, X } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useRef, useState } from "react";
import { FAMILY_CLASS, SURFACE } from "@/components/kit/Popover";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { useAllRepositories } from "@/lib/api/hooks";
import { lastSubject } from "@/lib/last-subject";
import { cn } from "@/lib/utils";
import { startIn } from "./f2-place";
import { listSearch, useListSearch } from "./f2-search";

/** The sidebar's search: it narrows the list under it, so a result keeps its state, age and request. */
export function ListSearch({ onMore }: { onMore: (words: string) => void }) {
	const q = useListSearch();
	const input = useRef<HTMLInputElement>(null);
	const rows = () => [...document.querySelectorAll<HTMLElement>("[data-testid=f2-list] [data-list-row][data-hit]")].filter((r) => r.getClientRects().length > 0);
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key === "Escape" && q) listSearch.set("");
		else if (e.key === "Escape") input.current?.blur();
		else if (e.key === "ArrowDown") rows()[0]?.focus();
		else if (e.key === "Enter" && q.trim()) rows()[0] ? rows()[0]?.click() : onMore(q);
		else return;
		e.preventDefault();
		e.stopPropagation();
	};
	return (
		<div className="relative flex min-w-0 flex-1 items-center" role="search">
			<Search aria-hidden className="pointer-events-none absolute left-2.5 size-3.5 text-text-3" />
			<input
				ref={input}
				value={q}
				onChange={(e) => listSearch.set(e.target.value)}
				onKeyDown={onKeyDown}
				placeholder="Search threads"
				aria-label="Search threads"
				data-testid="list-search"
				className="h-8 w-full min-w-0 rounded-control bg-surface-2 pr-8 pl-8 text-body text-text-1 outline-none placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent touch:h-11"
			/>
			{q && (
				<button type="button" aria-label="Clear search" onClick={() => { listSearch.set(""); input.current?.focus(); }} className="absolute right-1 flex size-6 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:size-9">
					<X aria-hidden className="size-3.5" />
				</button>
			)}
		</div>
	);
}

/** New thread asks where first: the open thread's project is on top, so Enter takes it. */
export function NewThread({ children, side = "bottom" }: { children: ReactElement; side?: "bottom" | "right" }) {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	const repos = useAllRepositories().data?.data ?? [];
	const { id } = useParams({ strict: false }) as { id?: string };
	const { model } = useThreadListModel();
	const here = [...model.needs, ...model.pinned, ...model.active, ...model.settled].find((n) => n.id === id)?.thread.repositoryId;
	const last = lastSubject()?.replace(/^project:/, "");
	const first = here ?? last;
	const list = [...repos].sort((a, b) => Number(b.id === first) - Number(a.id === first));
	const go = (search: { project?: string; none?: boolean }) => {
		setOpen(false);
		startIn(null);
		void navigate({ to: "/new", search });
	};
	const row = "flex items-center gap-2 touch:min-h-11";
	return (
		<P.Root open={open} onOpenChange={(o) => (o && repos.length === 0 ? go({}) : setOpen(o))}>
			<P.Trigger asChild>{children}</P.Trigger>
			<P.Portal>
				<P.Content side={side} align="start" sideOffset={6} collisionPadding={8} aria-label="New thread in" data-float="pop" data-testid="new-in" className={cn(SURFACE, FAMILY_CLASS.card, "flex max-h-[min(60vh,420px)] w-[min(300px,calc(100vw-16px))] flex-col overflow-hidden p-0")}>
					<Command>
						<CommandInput autoFocus placeholder="New thread in…" aria-label="New thread in" />
						<CommandList>
							<CommandEmpty>No match</CommandEmpty>
							{list.map((r) => (
								<CommandItem key={r.id} value={`${r.fullName} ${r.id}`} onSelect={() => go({ project: r.id })} className={row}>
									<ProjectMark name={r.fullName} iconUrl={null} size="xs" />
									<span className="min-w-0 flex-1 truncate">{r.fullName}</span>
								</CommandItem>
							))}
							<CommandItem value="No project" onSelect={() => go({ none: true })} className={row}>
								<MessageSquare aria-hidden className="size-4 p-px text-text-3" />
								No project
							</CommandItem>
							<CommandItem value="Add project" onSelect={() => { setOpen(false); void navigate({ to: "/settings", search: { tab: "projects", add: true } }); }} className={row}>
								<Plus aria-hidden className="size-4 text-text-3" />
								Add project
							</CommandItem>
						</CommandList>
					</Command>
				</P.Content>
			</P.Portal>
		</P.Root>
	);
}
