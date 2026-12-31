// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type GitAccess,
	projectKindOf,
	type Repository,
} from "@prismalens/wire";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { GitBranchPlus, MessagesSquare, SquarePen } from "lucide-react";
import { useState } from "react";
import { BackMark, PageTop } from "@/components/settings/PageTop";
import { PrDefaults } from "@/components/settings/SourceDisplaySettings";
import { PathWhole } from "@/components/shared/PathTail";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { Loading, NotFound, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useLandOnHash } from "@/hooks/use-land-on-hash";
import { useOperator } from "@/hooks/use-operator";
import { usePageTitle } from "@/hooks/use-page-title";
import { useProjectSettings } from "@/lib/api/hooks/use-project-settings-orpc";
import {
	repositoryKeys,
	useGitAccess,
	useRepository,
	useRunBase,
} from "@/lib/api/hooks/use-repositories-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { getErrorMessage } from "@/lib/get-error-message";
import { setListProject, showProjectThreads } from "@/lib/list-project";
import { useTerminalPlace } from "@/lib/terminal/store";
import { CredentialPicker } from "./CredentialPicker";
import { ProjectGone } from "./ProjectGone";
import { ProjectIdentity, RemoveProjectSection } from "./ProjectIdentity";
import { KindMark } from "./ProjectList";
import { ProjectRepositories } from "./ProjectRepositories";
import { ProjectSettingsSection } from "./ProjectSettings";
import { RemoveProject } from "./RemoveProject";

/**
 * A project's page (#1020): its name, code and settings. Its threads are in the thread
 * list and a new one starts on New thread; the header opens both.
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
	const check = useGitAccess(id);
	const runBase = useRunBase(id);
	const [removing, setRemoving] = useState(false);
	const navigate = useNavigate();
	const frame = useLandOnHash();
	const kind = projectKindOf(p);
	const gone = settings.data ? settings.data.missing : !!p.missing;
	return (
		<div className="flex h-full flex-col bg-canvas" data-testid="project-page">
			<RemoveProject
				id={p.id}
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
				className="min-h-0 flex-1 overflow-y-auto pr-4 pb-6 pl-[calc(1rem+var(--page-shift))]"
			>
				<div className="mx-auto grid max-w-(--lane-w) grid-cols-1 gap-8 [&_section]:mt-0">
					<PageTop
						className="md:-mb-6"
						title={p.fullName}
						titleTestId="project-name"
						mark={
							<ProjectMark name={p.fullName} iconUrl={p.iconUrl} size="title" />
						}
						back={
							<Link to="/settings" search={{ tab: "projects" }}>
								<BackMark />
							</Link>
						}
					>
						<Button
							variant="secondary"
							onClick={() => {
								showProjectThreads({
									id,
									name: p.fullName,
								});
								void navigate({ to: "/new", search: { project: id } });
							}}
							data-testid="project-go-threads"
						>
							<MessagesSquare className="max-sm:hidden" />
							Threads
						</Button>
						{!gone && (
							<Button variant="secondary" asChild>
								<Link
									to="/new"
									search={{ project: id }}
									data-testid="project-go-new"
								>
									<SquarePen className="max-sm:hidden" />
									New thread
								</Link>
							</Button>
						)}
					</PageTop>
					<section
						aria-label="Code"
						className="grid gap-1 text-body"
						data-testid="project-code"
					>
						{/* A folder's path is its Folder row below. */}
						{(p.sourceKind !== "folder" || p.subPath) && (
							<span
								className="text-text-1 wrap-anywhere"
								data-testid="project-path"
							>
								<PathWhole path={p.subPath ? `${p.url}/${p.subPath}` : p.url} />
							</span>
						)}
						<span className="flex flex-wrap items-center gap-2 text-meta text-text-3">
							<KindMark kind={kind} className="flex items-center gap-1.5" />
							{p.syncError
								? p.syncError
								: // The run base read now, so a branch switched since adding never shows stale.
									[
										runBase.data ? runBase.data.branch : p.syncBranch,
										(runBase.data?.head || p.syncHead)?.slice(0, 7),
									]
										.filter(Boolean)
										.join(" ")}
						</span>
						{!p.plain && (
							<GitAccessLine
								pending={check.isPending}
								failed={check.isError}
								fetching={check.isFetching}
								access={check.data}
								onRefresh={() => void check.refetch()}
							/>
						)}
						<CredentialPicker repo={p} />
						{kind === "folder" && <StartGit id={id} />}
					</section>
					{gone && (
						<ProjectGone
							id={id}
							path={p.url}
							canLocate={!!settings.data?.canEdit}
							onRemove={() => setRemoving(true)}
						/>
					)}
					<ProjectIdentity project={p} gone={gone} />
					<ProjectSettingsSection id={id} kind={kind} />
					<PrDefaults projectId={id} />
					<ProjectRepositories id={id} kind={kind} />
					<RemoveProjectSection onRemove={() => setRemoving(true)} />
				</div>
			</div>
		</div>
	);
}

/** Who reaches the project's remote, and how; the gallery renders it from fixtures. */
export function GitAccessLine({
	pending,
	failed,
	fetching,
	access,
	onRefresh,
}: {
	pending: boolean;
	failed: boolean;
	fetching: boolean;
	access: GitAccess | undefined;
	onRefresh: () => void;
}) {
	return (
		<div className="flex flex-wrap items-center gap-2 text-meta text-text-2">
			{pending ? (
				<Loading rows={1} className="w-32" />
			) : failed || !access ? (
				<Problem text="Could not check Git access." onRetry={onRefresh} />
			) : (
				<>
					<span className="min-w-0 wrap-anywhere" aria-live="polite">
						{[
							access.host,
							access.account && `${access.account} via ${access.via}`,
							access.state === "public" ? "Public repository" : null,
							access.fix,
						]
							.filter(Boolean)
							.join(" \u00b7 ")}
					</span>
					{access.state !== "local" && (
						<Button
							variant="text"
							size="sm"
							disabled={fetching}
							onClick={onRefresh}
						>
							Refresh
						</Button>
					)}
				</>
			)}
			{access?.host && (
				<Link className="underline" to="/settings" search={{ tab: "gitHosts" }}>
					Git hosts
				</Link>
			)}
		</div>
	);
}

/** Start git here (#1020): host only; the project becomes a Repo after the first commit. */
function StartGit({ id }: { id: string }) {
	const { managesPairing: host } = useOperator();
	const queryClient = useQueryClient();
	const start = useMutation({
		...orpc.repositories.startGit.mutationOptions({
			meta: { ownError: "The line beside its button" },
		}),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: repositoryKeys.detail(id),
			});
			void queryClient.invalidateQueries({
				queryKey: orpc.repositories.runBase.key({ input: { id } }),
			});
			void queryClient.invalidateQueries({ queryKey: repositoryKeys.lists() });
		},
	});
	if (!host) return null;
	return (
		<div className="flex flex-wrap items-center gap-2 pt-1">
			<Button
				size="sm"
				variant="secondary"
				disabled={start.isPending}
				onClick={() => start.mutate({ id })}
				data-testid="project-start-git"
			>
				<GitBranchPlus />
				Start git here
			</Button>
			{start.error && (
				<span
					className="text-meta text-danger"
					role="alert"
					data-testid="project-start-git-error"
				>
					{getErrorMessage(start.error)}
				</span>
			)}
		</div>
	);
}
