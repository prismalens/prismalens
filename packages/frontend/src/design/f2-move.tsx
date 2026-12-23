// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/contracts";
import { Folders, Plus, Ungroup } from "lucide-react";
import { useState } from "react";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { userMovedThreads } from "@/hooks/use-list-hold";
import { headAt, landOn, listNotice, rowAt } from "./f2-notice";
import { addGroup, groupOf, groupsNow, moveGroup, pathOf, removeGroup, setGroup, useGroups } from "./f2-place";

type Moved = Pick<ThreadRow, "id" | "title"> & Partial<Pick<ThreadRow, "pinnedAt">>;

/** Puts a thread in a group, or in none (null). */
export function useMove() {
	return (t: Moved, to: string | null, made = false) => {
		const was = groupOf(t.id);
		userMovedThreads([t.id]);
		setGroup([t.id], to);
		const name = (id: string | null) => groupsNow().groups.find((g) => g.id === id)?.name;
		listNotice(`${to ? `Moved to ${name(to)}` : `Removed from ${name(was) ?? "its group"}`}${t.pinnedAt ? ". Still pinned" : ""}`, () => {
			userMovedThreads([t.id]);
			setGroup([t.id], was);
			// A group made for this move goes with it, unless something else has joined.
			const now = groupsNow();
			if (made && to && !Object.values(now.of).includes(to) && !now.groups.some((g) => g.up === to)) removeGroup(to);
			landOn(rowAt(t.id));
		}, "move-undo");
	};
}

/** Pick a group, or type a new one's name: one field for both. */
export default function MoveDialog({ thread, group, onClose }: { thread?: Moved; /** A group moves the same way, with all it holds. */ group?: string; onClose: () => void }) {
	const { groups } = useGroups();
	const moveThread = useMove();
	const own = groups.find((g) => g.id === group);
	const move = (to: string | null, made = false) => { onClose(); if (thread) moveThread(thread, to, made); else if (group) moveGroup(group, to); landOn(thread ? rowAt(thread.id) : headAt(group ?? "")); };
	const [q, setQ] = useState("");
	const name = q.trim();
	const known = groups.some((g) => g.name.toLowerCase() === name.toLowerCase());
	const here = thread ? groupOf(thread.id) : (own?.up ?? null);
	const can = groups.filter((g) => g.id !== here && !pathOf(g.id).some((x) => x.id === group));
	const row = "flex items-center gap-2 touch:min-h-11";
	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="gap-0 overflow-hidden p-0" aria-describedby={undefined} data-testid="move-dialog">
				<DialogTitle className="truncate px-3 pt-3 pr-10 text-body">Move {thread ? (thread.title ?? "thread") : own?.name} to</DialogTitle>
				<Command className="max-h-[min(60vh,420px)]">
					<CommandInput autoFocus value={q} onValueChange={setQ} placeholder="Find or name a group" aria-label="Find or name a group" />
					<CommandList>
						{group && here && <CommandItem value="no group" onSelect={() => move(null)} className={row}><Ungroup aria-hidden className="size-3.5 shrink-0 text-text-3" />Out of {groups.find((g) => g.id === here)?.name}</CommandItem>}
						{can.map((g) => (
							<CommandItem key={g.id} value={`${g.name} ${g.id}`} keywords={[g.name]} onSelect={() => move(g.id)} className={row}>
								<Folders aria-hidden className="size-3.5 shrink-0 text-text-3" />
								<span dir="auto" className="min-w-0 flex-1 truncate">{pathOf(g.id).map((x) => x.name).join(" › ")}</span>
							</CommandItem>
						))}
						{name && !known && (
							<CommandItem forceMount value={`new ${name}`} onSelect={() => move(addGroup(name), true)} className={row} data-testid="move-new">
								<Plus aria-hidden className="size-3.5 shrink-0 text-text-3" />
								<span dir="auto" className="min-w-0 flex-1 truncate">New group: {name}</span>
							</CommandItem>
						)}
					</CommandList>
				</Command>
			</DialogContent>
		</Dialog>
	);
}
