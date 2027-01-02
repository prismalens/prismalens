// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Repository } from "@prismalens/wire";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { MessagesSquare, Pencil, SquarePen } from "lucide-react";
import { useState } from "react";
import { Status } from "@/components/kit/Status";
import { OpenFolder } from "@/components/projects/OpenFolder";
import { BackMark, PageTop } from "@/components/settings/PageTop";
import { Hint } from "@/components/shared/Hint";
import { MutationError } from "@/components/shared/MutationError";
import { Press } from "@/components/shared/Press";
import { Loading, NotFound, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLandOnHash } from "@/hooks/use-land-on-hash";
import { usePageTitle } from "@/hooks/use-page-title";
import {
	useProjectActivity,
	useProjectSettings,
	useRenameProject,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { useRepository } from "@/lib/api/hooks/use-repositories-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { setListProject, showProjectThreads } from "@/lib/list-project";
import { useTerminalPlace } from "@/lib/terminal/store";
import { ProjectFolders } from "./ProjectFolders";
import { lostOf, pathOf } from "./ProjectParts";
import { ProjectScripts } from "./ProjectScripts";
import { ProjectSettingsSection } from "./ProjectSettings";
import { RemoveProject } from "./RemoveProject";
import { SignPicker } from "./SignPicker";
import { useOpenProject } from "./use-open-project";

/**
 * A project's page (#1020): what it is, the folders it holds and what its new threads start
 * with. Its threads are in the thread list; the head opens both.
 */
export function ProjectPage({ id }: { id: string }) {
	const repo = useRepository(id);
	useTerminalPlace({ project: id });
	usePageTitle(repo.data ? `${repo.data.fullName}, Projects` : "Projects");
	const back = (
		<Button variant="text" size="sm" asChild>
			<Link to="/settings" search={{ tab: "projects" }}>
				Back to projects
			</Link>
		</Button>
	);
	if (repo.isLoading) return <Loading />;
	if (repo.error || !repo.data) {
		const gone =
			!repo.error || (repo.error as { status?: number }).status === 404;
		return gone ? (
			<NotFound text="No project here." back={back} />
		) : (
			<Problem
				text={getErrorMessage(repo.error)}
				onRetry={() => void repo.refetch()}
				back={back}
			/>
		);
	}
	return <LoadedProject project={repo.data} />;
}

function LoadedProject({ project: p }: { project: Repository }) {
	const id = p.id;
	const settings = useProjectSettings(id);
	const activity = useProjectActivity().data?.projects.find(
		(a) => a.repositoryId === id,
	);
	const navigate = useNavigate();
	const frame = useLandOnHash();
	// "Change its sign…" in the list lands here with the sign's panel open.
	const asked = useLocation({ select: (l) => l.hash === "sign" });
	const [picking, setPicking] = useState(asked);
	const [removing, setRemoving] = useState(false);
	// The settings are read again on focus; the project's own row may be older.
	const lost = !!lostOf({
		...p,
		missing: settings.data?.missing ?? p.missing,
	});
	const opener = useOpenProject(id, {
		off: lost || p.sourceKind !== "folder",
	});
	const waits = activity?.waits ?? 0;
	const works = activity?.works ?? 0;
	return (
		<div className="flex h-full flex-col bg-canvas" data-testid="project-page">
			<RemoveProject
				id={id}
				name={p.fullName}
				open={removing}
				onOpenChange={setRemoving}
				onRemoved={() => {
					setListProject(null);
					void navigate({ to: "/" });
				}}
			/>
			<div
				ref={frame}
				className="min-h-0 flex-1 overflow-y-auto pr-4 pb-12 pl-[calc(1rem+var(--page-shift))]"
			>
				<div className="mx-auto flex max-w-(--lane-w) flex-col gap-6 [&_section]:mt-0">
					<PageTop
						className="max-md:mb-0 md:mb-0 md:gap-3"
						title={<ProjectName key={id} project={p} />}
						titleTestId="project-name"
						mark={
							<SignPicker
								project={p}
								open={picking}
								onOpenChange={setPicking}
							/>
						}
						back={
							<Link to="/settings" search={{ tab: "projects" }}>
								<BackMark />
							</Link>
						}
					>
						{opener && (
							<span className="flex max-md:hidden">
								<OpenFolder
									wide
									folder={opener}
									of={p.fullName}
									path={pathOf(p)}
								/>
							</span>
						)}
						<Hint
							label={
								[waits && `${waits} for you`, works && `${works} working`]
									.filter(Boolean)
									.join(", ") || "Its threads, in the sidebar"
							}
						>
							<Button
								variant="secondary"
								aria-label="Threads"
								className="max-md:px-2"
								onClick={() => {
									showProjectThreads({ id, name: p.fullName });
									void navigate({ to: "/new", search: { project: id } });
								}}
								data-testid="project-go-threads"
							>
								{waits ? (
									<Status kind="question" showWord={false} fact={null} />
								) : works ? (
									<Status kind="working" showWord={false} fact={null} />
								) : (
									<MessagesSquare />
								)}
								<span className="max-md:hidden">Threads</span>
							</Button>
						</Hint>
						{!lost && (
							<Button asChild className="max-md:px-2">
								<Link
									to="/new"
									search={{ project: id }}
									aria-label="New thread"
									data-testid="project-go-new"
								>
									<SquarePen />
									<span className="max-md:hidden">New thread</span>
								</Link>
							</Button>
						)}
					</PageTop>
					<ProjectFolders project={p} />
					<ProjectScripts project={p} />
					<ProjectSettingsSection project={p} />
					<div className="flex justify-end px-1">
						<Hint label="Its files stay where they are" side="left">
							<Button
								variant="text"
								onClick={() => setRemoving(true)}
								data-testid="project-remove"
							>
								Remove project
							</Button>
						</Hint>
					</div>
				</div>
			</div>
		</div>
	);
}

/** The name in the page's head; a press turns it into a field, Enter keeps it, Escape leaves it. */
function ProjectName({
	project: p,
}: {
	project: Pick<Repository, "id" | "fullName">;
}) {
	const rename = useRenameProject();
	const [draft, setDraft] = useState<string | null>(null);
	const keep = () => {
		const name = draft?.trim();
		if (!name || name === p.fullName) return setDraft(null);
		// A refused name stays in its field with the reason under it, and so does one typed since.
		rename.mutate(
			{ id: p.id, name },
			{
				onSuccess: () => setDraft((now) => (now?.trim() === name ? null : now)),
			},
		);
	};
	if (draft !== null)
		return (
			<span className="flex min-w-0 flex-col gap-1">
				<Input
					autoFocus
					aria-label="Project name"
					value={draft}
					maxLength={200}
					onChange={(e) => setDraft(e.target.value)}
					onFocus={(e) => e.target.select()}
					onBlur={keep}
					onKeyDown={(e) => {
						if (e.key === "Enter") keep();
						if (e.key === "Escape") {
							rename.reset();
							setDraft(null);
						}
					}}
					className="-ml-2 w-64 max-w-full"
					data-testid="project-name-field"
				/>
				<MutationError error={rename.error} />
			</span>
		);
	return (
		<Hint label={p.fullName} meta="Press to rename">
			<Press
				onClick={() => setDraft(p.fullName)}
				className="group/name -ml-1 flex min-w-0 items-center gap-1.5 rounded-control px-1 text-left outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent"
				data-testid="project-rename"
			>
				<span className="min-w-0 truncate">{p.fullName}</span>
				<Pencil
					aria-hidden
					className="size-3.5 shrink-0 text-text-3 opacity-0 group-hover/name:opacity-100 group-focus-visible/name:opacity-100 max-md:hidden"
				/>
			</Press>
		</Hint>
	);
}
