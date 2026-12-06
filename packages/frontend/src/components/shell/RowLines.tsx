// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A sidebar row's fixed lines (#1020): where it runs and its status corner, the title, a
 * Needs-you cause, then who started it and its branch. The badges at the meta line's end
 * load after first content (`RowBadges`); resting on the row opens one card with them all.
 */
import type { ThreadRow } from "@prismalens/contracts";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { fact } from "@/components/kit/fact";
import { middleCut } from "@/components/kit/MarkBadges";
import { markLook } from "@/components/kit/marks";
import { DistinctName } from "@/components/shared/DistinctName";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { lazyPart } from "@/lib/lazy";
import { cn } from "@/lib/utils";

/**
 * The badge's code loads after first content; its stand-in is the xs mark's own box,
 * so the row does not move when the letter or logo arrives.
 */
const ProjectMarkPart = lazyPart(
	() =>
		import("@/components/shared/ProjectMarkView").then(
			(m) => m.ProjectMarkView,
		),
	() => (
		<span
			aria-hidden
			className="size-4 shrink-0 rounded-[4px] bg-surface-3"
			data-testid="project-mark-pending"
		/>
	),
	{ afterFirstContent: true },
);
const PROJECT = markLook("place", "project").word ?? "Project";

/**
 * Project logos by repository id, read once for the whole list. Empty (no provider, or
 * "Images from the git host" off) draws every badge as its monogram.
 */
export const RowProjectIcons = createContext<ReadonlyMap<string, string>>(
	new Map(),
);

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
	const iconUrl = t.repositoryId ? icons.get(t.repositoryId) : undefined;
	return (
		<>
			<ProjectMarkPart
				name={t.projectName}
				iconUrl={iconUrl}
				images={!!iconUrl}
				size="xs"
			/>
			{!named && (
				<span className="sr-only" data-testid="row-project-name">
					{`${PROJECT} ${t.projectName}, `}
				</span>
			)}
		</>
	);
}

/** The service or project a thread runs on, by its badge or icon and name; nothing for neither. */
export function RowPlace({
	t,
}: {
	t: Pick<ThreadRow, "serviceName" | "projectName" | "repositoryId">;
}) {
	const kind = t.serviceName ? "service" : t.projectName ? "project" : null;
	if (!kind) return null;
	const look = markLook("place", kind);
	const name = t.serviceName ?? t.projectName;
	// A service thread's badge is its project's, so the label names both.
	const label =
		kind === "service" && t.projectName
			? `${look.word} ${name}, ${PROJECT.toLowerCase()} ${t.projectName}`
			: `${look.word} ${name}`;
	return (
		<span
			role="img"
			aria-label={label}
			className="flex min-w-0 items-center gap-1.5 text-meta text-text-3"
			data-testid="row-place"
			data-place={kind}
			{...fact("project")}
		>
			<RowProjectMark t={t} named />
			{/* The badge already says project; a service keeps its own icon after it. */}
			{kind === "service" && (
				<look.icon aria-hidden className={cn(GLYPH, look.className)} />
			)}
			<DistinctName name={name ?? ""} />
		</span>
	);
}

/** The branch, cut in the middle; its icon turns danger while the worktree is in a conflict. */
export function RowBranch({ t }: { t: Pick<ThreadRow, "branch" | "git"> }) {
	if (!t.branch) return null;
	const conflict = t.git?.state === "conflict";
	const look = conflict
		? markLook("gitState", "conflict")
		: markLook("branch", "any");
	return (
		<span
			role="img"
			aria-label={`Branch ${t.branch}${conflict ? ", in a conflict" : ""}`}
			className="flex min-w-0 items-center gap-1"
			data-testid="row-branch"
			{...fact("branch")}
		>
			<span className={GLYPH_COL}>
				<look.icon aria-hidden className={cn(GLYPH, look.className)} />
			</span>
			<span className="truncate font-mono">{middleCut(t.branch, 20)}</span>
		</span>
	);
}

/** The row's lines in their fixed slots; every row draws all but the cause. */
export function RowLines({
	place,
	corner,
	title,
	cause,
	lead,
	badges,
}: {
	place: ReactNode;
	/** The status icon and the row's one time, top right. */
	corner: ReactNode;
	title: ReactNode;
	cause?: ReactNode;
	/** The meta line's start: the starter, then the reason or where a held row goes, then the branch. */
	lead: ReactNode;
	badges: ReactNode;
}) {
	return (
		<>
			<span
				className="flex min-h-4 min-w-0 items-center justify-between gap-2"
				data-testid="row-context"
			>
				<span className="flex min-w-0 flex-1">{place}</span>
				<span
					className="flex shrink-0 items-center gap-1.5"
					data-testid="row-corner"
				>
					{corner}
				</span>
			</span>
			{title}
			{cause}
			{/* Some agents' logos have a 20 px floor (their brand rules): every meta line keeps that height. */}
			<span
				className="flex h-5 min-w-0 items-center justify-between gap-2"
				data-testid="row-meta"
			>
				<span className="flex min-w-0 flex-1 items-center gap-1.5 text-meta text-text-3">
					{lead}
				</span>
				{badges}
			</span>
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
		timer.current = setTimeout(() => setAt(el), ms);
		// A list scroll cancels or closes the card; the pointer's next move over `el` starts a new
		// rest, since a pointer that stays inside it sends no second enter.
		const onScroll = (e: Event) => {
			if (!(e.target instanceof Node && e.target.contains(el))) return;
			leave();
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
