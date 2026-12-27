// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A sidebar row's project mark, and the wait before its card opens under a resting pointer. */
import type { ProjectSign, ThreadRow } from "@prismalens/contracts";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { markLook } from "@/components/kit/marks";
import { lazyPart } from "@/lib/lazy";

/**
 * The badge's code loads after first content; its stand-in is the row mark's own box,
 * so the row does not move when the letter or logo arrives.
 */
const Pending = () => (
	<span
		aria-hidden
		className="size-3.5 shrink-0 rounded-[4px] bg-surface-3"
		data-testid="project-mark-pending"
	/>
);
export const ProjectMarkPart = lazyPart(
	() =>
		import("@/components/shared/ProjectMarkView").then(
			(m) => m.ProjectMarkView,
		),
	() => <Pending />,
	{ afterFirstContent: true },
);
const PROJECT = markLook("place", "project").word ?? "Project";

/** What a project's badge draws, by repository id. */
export type ProjectFaces = ReadonlyMap<
	string,
	{ iconUrl?: string; sign?: ProjectSign }
>;

/**
 * Every project's sign, read once for the whole list. Null while it is read, so a badge
 * never shows one sign and then another; a project it lacks draws its letter.
 */
export const RowProjectIcons = createContext<ProjectFaces | null>(new Map());

/**
 * The repo badge a project thread's row leads with; nothing for a thread with no project.
 * The badge is decorative, so a caller whose label does not name the project (`named`)
 * gets the name as screen-reader text instead; it is never said twice.
 */
export function RowProjectMark({
	t,
	named,
}: {
	t: Pick<ThreadRow, "projectName" | "repositoryId">;
	/** The caller's accessible label already says the project's name. */
	named: boolean;
}) {
	const icons = useContext(RowProjectIcons);
	if (!t.projectName) return null;
	const face = t.repositoryId ? icons?.get(t.repositoryId) : undefined;
	return (
		<>
			{icons ? (
				<ProjectMarkPart
					name={t.projectName}
					iconUrl={face?.iconUrl}
					sign={face?.sign}
					images={!!face?.iconUrl}
					size="row"
				/>
			) : (
				<Pending />
			)}
			{!named && (
				<span className="sr-only" data-testid="row-project-name">
					{`${PROJECT} ${t.projectName}, `}
				</span>
			)}
		</>
	);
}

/** Opens after the pointer rests `ms` on an element and closes as it leaves. */
export function useRest(ms: number) {
	const [at, setAt] = useState<HTMLElement | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const unlisten = useRef<(() => void) | null>(null);
	const stop = () => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = null;
		unlisten.current?.();
		unlisten.current = null;
	};
	const leave = () => {
		stop();
		setAt(null);
	};
	// A row that unmounts mid-wait never opens its card.
	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
			unlisten.current?.();
		},
		[],
	);
	const enter = (el: HTMLElement) => {
		stop();
		timer.current = setTimeout(() => {
			timer.current = null;
			setAt(el);
		}, ms);
		// A list scroll cancels or closes the card; the pointer's next move over `el` starts a new
		// rest, since a pointer that stays inside it sends no second enter.
		const onScroll = (e: Event) => {
			if (!(e.target instanceof Node && e.target.contains(el))) return;
			// Focus arriving by key scrolls its row into view: wait again rather than give up.
			const waiting = timer.current !== null;
			leave();
			if (waiting && el.contains(document.activeElement)) return enter(el);
			const again = () => enter(el);
			el.addEventListener("pointermove", again, { once: true });
			unlisten.current = () => el.removeEventListener("pointermove", again);
		};
		document.addEventListener("scroll", onScroll, {
			capture: true,
			passive: true,
		});
		unlisten.current = () =>
			document.removeEventListener("scroll", onScroll, { capture: true });
	};
	return { at, enter, leave };
}
