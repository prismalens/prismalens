// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { projectKindOf } from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PathTail } from "@/components/shared/PathTail";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { Blank, Loading } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useAllRepositories } from "@/lib/api/hooks/use-repositories-orpc";
import { KIND_ICON, KIND_WORD } from "@/lib/project-source";
import { AddProjectFlow } from "./AddProjectFlow";
import { ProjectsProblem } from "./ProjectsProblem";

/** Settings → Projects: every project, a folder or git URL, with or without a service (#1020). */
export function ProjectList({ add: openAtStart = false }: { add?: boolean }) {
	const repos = useAllRepositories();
	const navigate = useNavigate();
	const { toast } = useToast();
	const [open, setOpen] = useState(openAtStart);
	useEffect(() => {
		if (openAtStart) setOpen(true);
	}, [openAtStart]);

	const addButton = useRef<HTMLButtonElement>(null);
	// Closing drops `?add=1`, so a reload doesn't reopen the dialog, and hands focus back to Add.
	const close = () => {
		setOpen(false);
		if (openAtStart)
			void navigate({
				to: "/settings",
				search: { tab: "projects" },
				replace: true,
			});
		requestAnimationFrame(() => addButton.current?.focus());
	};

	const rows = repos.data?.data ?? [];
	// The empty page carries the one Add, so the bar waits for the list rather than flashing;
	// a failed list still offers it.
	const none = !!repos.data && rows.length === 0;
	return (
		<div className="grid gap-4" data-testid="projects-page">
			{!repos.isLoading && (!none || !!repos.failure) && (
				<div className="flex flex-wrap items-center gap-2">
					<Button
						ref={addButton}
						onClick={() => setOpen(true)}
						data-testid="add-project"
					>
						<Plus />
						Add project
					</Button>
					{/* Services group projects so an alert reaches its code (the places registry's hint). */}
					<Button variant="text" asChild>
						<Link to="/services" data-testid="projects-services">
							Manage services
						</Link>
					</Button>
				</div>
			)}
			{open && (
				<AddProjectFlow
					onOpenChange={(o) => (o ? setOpen(true) : close())}
					onAdded={(id) => {
						setOpen(false);
						void navigate({ to: "/projects/$id", params: { id } });
					}}
					// The imported rows land in this list, so the dialog only closes and counts them.
					onImported={(done) => {
						close();
						toast({
							title:
								done.added === 1
									? "Added 1 project"
									: `Added ${done.added} projects`,
						});
					}}
				/>
			)}
			<div className="grid gap-4">
				{repos.isLoading ? (
					<Loading rows={3} />
				) : repos.failure && !repos.failure.partial ? (
					<ProjectsProblem failure={repos.failure} />
				) : none && !repos.failure ? (
					<Blank
						title="Add your first project"
						testId="projects-none"
						className="pt-[12vh]"
					>
						<p className="-mt-2 text-body text-text-2">
							Give each thread its code.
						</p>
						<Button
							ref={addButton}
							onClick={() => setOpen(true)}
							data-testid="add-project"
						>
							<Plus />
							Add project
						</Button>
					</Blank>
				) : (
					<ul className="grid gap-1" data-testid="project-rows">
						{rows.map((r) => (
							<li key={r.id}>
								<Link
									to="/projects/$id"
									params={{ id: r.id }}
									className="flex min-h-12 items-center gap-2 rounded-control px-2 py-1.5 text-body text-text-1 hover:bg-surface-2"
									data-testid="project-row"
								>
									<ProjectMark
										name={r.fullName}
										iconUrl={r.iconUrl}
										size="sm"
									/>
									<span className="grid min-w-0 flex-1">
										<span className="truncate">{r.fullName}</span>
										<PathTail
											path={r.subPath ? `${r.url}/${r.subPath}` : r.url}
											className="font-mono text-meta text-text-3"
											testId="project-row-url"
										/>
									</span>
									{r.missing && (
										<span
											className="text-meta text-warn"
											data-testid="project-row-missing"
										>
											Folder gone
										</span>
									)}
									{r.syncBranch && !r.missing && (
										<span className="text-meta text-text-3">
											{r.syncBranch}
										</span>
									)}
									<KindMark kind={projectKindOf(r)} />
								</Link>
							</li>
						))}
					</ul>
				)}
				{repos.failure?.partial && <ProjectsProblem failure={repos.failure} />}
			</div>
		</div>
	);
}

/** A project's kind as its icon and word (#1020). */
export function KindMark({
	kind,
	className,
}: {
	kind: ReturnType<typeof projectKindOf>;
	className?: string;
}) {
	const Icon = KIND_ICON[kind];
	return (
		<span
			className={
				className ?? "flex shrink-0 items-center gap-1.5 text-meta text-text-3"
			}
			data-testid="project-kind"
			data-kind={kind}
		>
			<Icon className="size-4 shrink-0" aria-hidden />
			<span>{KIND_WORD[kind]}</span>
		</span>
	);
}
