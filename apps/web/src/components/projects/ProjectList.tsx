// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectActivity, Repository } from "@prismalens/wire";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, Search, SquarePen } from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { Surface } from "@/components/kit/Surface";
import { PageActions } from "@/components/settings/PageTop";
import { Hint } from "@/components/shared/Hint";
import { OpenFolder } from "@/components/shared/OpenFolder";
import { ProjectMarkView } from "@/components/shared/ProjectMarkView";
import { Arrive, Holds } from "@/components/shared/Stay";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { useOperator } from "@/hooks/use-operator";
import {
	useLocateProject,
	useProjectActivity,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { useAllRepositories } from "@/lib/api/hooks/use-repositories-orpc";
import { useHostImages } from "@/lib/api/hooks/use-sources-orpc";
import { confirmed } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import { shortName } from "@/lib/last-subject";
import { setListProject, showProjectThreads } from "@/lib/list-project";
import { isGitUrl } from "@/lib/project-source";
import { shortAge } from "@/lib/short-text";
import { cn } from "@/lib/utils";
import { AddWays, BrowseButton } from "./AddProjectDialog";
import { AddProjectFlow } from "./AddProjectFlow";
import {
	lostOf,
	PullSlot,
	pathOf,
	SMALL,
	SourceLine,
	WaitSlot,
	WorkSlot,
} from "./ProjectParts";
import { ProjectsProblem } from "./ProjectsProblem";
import { RemoveProject } from "./RemoveProject";
import { useOpenProject } from "./use-open-project";

/** More rows than this don't show at once, so a filter helps. */
const FILTER_FROM = 9;

const usedAt = (p: Repository, a: ProjectActivity | undefined) =>
	Math.max(Date.parse(p.createdAt), a ? Date.parse(a.lastUsedAt) : 0);

/** Settings → Projects: every project, the last used first (#1020). */
export function ProjectList({ add: openAtStart = false }: { add?: boolean }) {
	const repos = useAllRepositories();
	const activity = useProjectActivity();
	const navigate = useNavigate();
	const [open, setOpen] = useState<{ from?: string; typed?: string } | null>(
		openAtStart ? {} : null,
	);
	const [filter, setFilter] = useState("");
	const phone = useMediaQuery(PHONE);
	const [over, setOver] = useState(false);
	useEffect(() => {
		if (openAtStart) setOpen((o) => o ?? {});
	}, [openAtStart]);

	const addButton = useRef<HTMLButtonElement>(null);
	// Closing drops `?add=1`, so a reload doesn't reopen the dialog, and hands focus back to Add,
	// or on the empty page, which has no Add, to its first way to add.
	const close = () => {
		setOpen(null);
		if (openAtStart)
			void navigate({
				to: "/settings",
				search: { tab: "projects" },
				replace: true,
			});
		requestAnimationFrame(() =>
			(
				addButton.current ??
				document.querySelector<HTMLElement>('[data-testid^="add-first-"]')
			)?.focus(),
		);
	};

	const all = repos.data?.data ?? [];
	const by = new Map(activity.data?.projects.map((a) => [a.repositoryId, a]));
	const loading = repos.isLoading || (!!repos.data && activity.isLoading);
	// The empty page carries every way to add, so the bar waits for the list rather than flashing;
	// a failed list still offers it.
	const none = !!repos.data && all.length === 0 && !repos.failure;
	const words = filter.trim().toLowerCase();
	const rows = useHeldOrder(all, by, loading).filter(
		(p) =>
			!words ||
			`${p.fullName} ${pathOf(p)} ${p.place?.remote?.name ?? ""}`
				.toLowerCase()
				.includes(words),
	);
	const names = all.map((p) => ({ id: p.id, name: p.fullName }));
	const drop = {
		onDragOver: (e: DragEvent) => {
			if (!e.dataTransfer.types.includes("text/uri-list")) return;
			e.preventDefault();
			setOver(true);
		},
		onDragLeave: () => setOver(false),
		onDrop: (e: DragEvent) => {
			setOver(false);
			const url = e.dataTransfer.getData("text/uri-list").split("\n")[0] ?? "";
			if (!isGitUrl(url)) return;
			e.preventDefault();
			setOpen({ typed: url.trim() });
		},
	};
	return (
		<div
			{...drop}
			className={cn("rounded-dialog", over && "ring-2 ring-accent")}
			data-testid="projects-page"
		>
			{!loading && !none && (
				<PageActions>
					{all.length > FILTER_FROM && !phone && (
						<Filter value={filter} onChange={setFilter} className="w-52" />
					)}
					<Button
						ref={addButton}
						onClick={() => setOpen({})}
						data-testid="add-project"
					>
						<Plus />
						Add project
					</Button>
				</PageActions>
			)}
			{!loading && phone && all.length > FILTER_FROM && (
				<Filter value={filter} onChange={setFilter} className="mb-3 w-full" />
			)}
			{open && (
				<AddProjectFlow
					from={open.from}
					initialPath={open.typed}
					onOpenChange={(o) => {
						if (!o) close();
					}}
					onAdded={(id) => {
						setOpen(null);
						void navigate({ to: "/projects/$id", params: { id } });
					}}
					// The imported rows land in this list, so the dialog only closes and counts them.
					onImported={(done) => {
						close();
						confirmed({
							what:
								done.added === 1
									? "Added 1 project"
									: `Added ${done.added} projects`,
						});
					}}
				/>
			)}
			{loading ? (
				<LoadingRows />
			) : repos.failure && !repos.failure.partial ? (
				<ProjectsProblem failure={repos.failure} />
			) : none ? (
				<AddWays onPick={(from) => setOpen({ from })} />
			) : rows.length ? (
				<Holds>
					<ul className="-mx-2 grid gap-0.5" data-testid="project-rows">
						{rows.map((p) => (
							<li key={p.id} className="min-w-0">
								<Arrive>
									<ProjectRow
										p={p}
										shown={shortName(p.fullName, names)}
										activity={by.get(p.id)}
									/>
								</Arrive>
							</li>
						))}
					</ul>
				</Holds>
			) : (
				<p className="py-10 text-center text-body text-text-3">
					No project matches
				</p>
			)}
			{repos.failure?.partial && <ProjectsProblem failure={repos.failure} />}
		</div>
	);
}

/** In the bar, and on a phone above the rows, where the bar has no room for it. */
function Filter({
	value,
	onChange,
	className,
}: {
	value: string;
	onChange: (v: string) => void;
	className: string;
}) {
	return (
		<span className={cn("relative flex items-center", className)}>
			<Search
				aria-hidden
				className="pointer-events-none absolute left-2 size-3.5 text-text-3"
			/>
			<Input
				aria-label="Filter projects"
				placeholder="Filter"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				className="w-full pl-7"
				data-testid="projects-filter"
			/>
		</span>
	);
}

/** Last used first, as the page opened: a row never moves from under the pointer. */
function useHeldOrder(
	all: Repository[],
	by: ReadonlyMap<string, ProjectActivity>,
	loading: boolean,
): Repository[] {
	const order = useRef(new Map<string, number>());
	if (loading) return [];
	// A project added since has the latest time, so it comes first.
	for (const p of all)
		if (!order.current.has(p.id))
			order.current.set(p.id, usedAt(p, by.get(p.id)));
	const at = (p: Repository) => order.current.get(p.id) ?? 0;
	return [...all].sort((a, b) => at(b) - at(a));
}

const LoadingRows = () => (
	<div role="status" aria-label="Loading" className="-mx-2 grid gap-0.5">
		{[46, 30, 38, 52, 34, 42].map((w) => (
			<div key={w} className="flex h-14 items-center gap-3 px-2">
				<Skeleton className="size-9 rounded-[9px]" />
				<span className="grid flex-1 gap-2">
					<Skeleton className="h-3" style={{ width: `${w * 0.6}%` }} />
					<Skeleton className="h-2.5" style={{ width: `${w}%` }} />
				</span>
			</div>
		))}
	</div>
);

/** One project: who it is, what goes on in it, and the way to start there. */
export function ProjectRow({
	p,
	shown,
	activity,
}: {
	p: Repository;
	/** Its name, with the owner only where two would read the same. */
	shown: string;
	activity: ProjectActivity | undefined;
}) {
	const navigate = useNavigate();
	const images = useHostImages();
	const { managesPairing: host } = useOperator();
	const [removing, setRemoving] = useState(false);
	const lost = lostOf(p);
	const folder = p.sourceKind === "folder";
	const opener = useOpenProject(p.id, { off: !folder || !!lost });
	const threads = () => {
		showProjectThreads({ id: p.id, name: p.fullName });
		void navigate({ to: "/new", search: { project: p.id } });
	};
	const waits = activity?.waits ?? 0;
	const works = activity?.works ?? 0;
	return (
		<>
			<Surface
				id="project.row"
				ctx={{
					path: pathOf(p),
					newThread: () =>
						void navigate({ to: "/new", search: { project: p.id } }),
					threads,
					folder: opener,
					changeSign: () =>
						void navigate({
							to: "/projects/$id",
							params: { id: p.id },
							hash: "sign",
						}),
					remove: () => setRemoving(true),
					facts: {
						is: {
							here: !lost,
							folder,
							opens: !!opener,
							terminal: !!opener?.terminal,
						},
					},
				}}
			>
				<div
					className="group/project relative flex min-h-14 items-center gap-3 rounded-pool py-1.5 pr-1.5 pl-2 hover:bg-row-hover"
					data-testid="project-row"
				>
					<ProjectMarkView
						name={p.fullName}
						iconUrl={p.iconUrl}
						sign={p.sign}
						images={images}
						dim={!!lost}
						size="list"
					/>
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<Hint label={p.fullName} meta={pathOf(p)}>
							{/* The whole row is its press; what stands on it lies above. */}
							<Link
								to="/projects/$id"
								params={{ id: p.id }}
								className="w-fit max-w-full text-body font-medium text-text-1 outline-none wrap-anywhere after:absolute after:inset-0 after:rounded-pool focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset"
								data-testid="project-row-open"
							>
								{shown}
							</Link>
						</Hint>
						<SourceLine p={p} shown={shown} />
					</span>
					{lost ? (
						host && (
							<span className="relative z-10 flex shrink-0">
								<FindFolder id={p.id} name={shown} />
							</span>
						)
					) : (
						<>
							<span className="flex shrink-0 max-md:hidden">
								<PullSlot activity={activity} name={shown} />
							</span>
							<span className={cn("flex", !waits && "max-md:hidden")}>
								<WaitSlot n={waits} onPress={threads} />
							</span>
							<span className={cn("flex", !!waits && "max-md:hidden")}>
								<WorkSlot n={works} onPress={threads} />
							</span>
						</>
					)}
					<span
						className="w-10 shrink-0 text-right text-meta text-text-3 tabular-nums max-md:hidden"
						data-testid="project-row-used"
					>
						{shortAge(new Date(usedAt(p, activity)), Date.now())}
					</span>
					<span
						className={cn(
							"relative z-10 flex shrink-0 items-center justify-end md:w-[84px]",
							lost && "max-md:hidden",
						)}
					>
						{opener && (
							<span className="flex opacity-0 group-hover/project:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100 max-md:hidden">
								<OpenFolder folder={opener} of={shown} path={pathOf(p)} />
							</span>
						)}
						{!lost && (
							<Hint label="New thread">
								<Link
									to="/new"
									search={{ project: p.id }}
									aria-label={`New thread in ${shown}`}
									className={cn(
										SMALL,
										"w-7 text-text-2 hover:text-text-1 touch:w-11",
									)}
									data-testid="project-row-new"
								>
									<SquarePen aria-hidden className="size-4" />
								</Link>
							</Hint>
						)}
					</span>
				</div>
			</Surface>
			{removing && (
				<RemoveProject
					id={p.id}
					name={p.fullName}
					open
					onOpenChange={setRemoving}
					onRemoved={() => {
						setRemoving(false);
						setListProject(null);
					}}
				/>
			)}
		</>
	);
}

/** Shows where a project's moved folder is now; its threads and settings stay. */
export function FindFolder({
	id,
	memberId,
	name,
	link,
}: {
	id: string;
	memberId?: string;
	name: string;
	/** As a link in a sentence, with these classes. */
	link?: string;
}) {
	const locate = useLocateProject();
	return (
		<BrowseButton
			folderOnly
			size="sm"
			icon={false}
			link={link}
			label="Find folder"
			ariaLabel={`Find folder: ${name}`}
			disabled={locate.isPending}
			pending={locate.isPending}
			error={locate.error ? getErrorMessage(locate.error) : null}
			onPick={(path) => {
				locate.reset();
				return locate.mutateAsync({ id, memberId, path });
			}}
			testId="project-locate"
		/>
	);
}
