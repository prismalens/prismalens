// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type Investigation,
	projectKindOf,
	type Repository,
	type ThreadStatus,
} from "@prismalens/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, GitBranchPlus, MessageSquare } from "lucide-react";
import { useState } from "react";
import { Status } from "@/components/kit/Status";
import { TickDot } from "@/components/schedules/TickDot";
import { PrDefaults } from "@/components/settings/SourceDisplaySettings";
import { PathTail } from "@/components/shared/PathTail";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { Empty, Loading, NotFound, Problem } from "@/components/shared/State";
import { LayoutToggles } from "@/components/shell/LayoutToggles";
import { NewThread } from "@/components/thread/NewThread";
import { Button } from "@/components/ui/button";
import { useLandOnHash } from "@/hooks/use-land-on-hash";
import { useOperator } from "@/hooks/use-operator";
import { usePageTitle } from "@/hooks/use-page-title";
import { useProjectSettings } from "@/lib/api/hooks/use-project-settings-orpc";
import {
	repositoryKeys,
	runBaseLabel,
	useGitAccess,
	useRepository,
	useRunBase,
} from "@/lib/api/hooks/use-repositories-orpc";
import {
	useThreadAskState,
	useThreads,
} from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { getErrorMessage } from "@/lib/get-error-message";
import { useTerminalPlace } from "@/lib/terminal/store";
import { isAskStatus, runStatusInfo } from "@/lib/thread-status";
import { CredentialPicker } from "./CredentialPicker";
import { ProjectGone } from "./ProjectGone";
import { ProjectIdentity, RemoveProjectSection } from "./ProjectIdentity";
import { KindMark } from "./ProjectList";
import { ProjectRepositories } from "./ProjectRepositories";
import { ProjectSettingsSection } from "./ProjectSettings";
import { RemoveProject } from "./RemoveProject";

const TONE = {
	pending: "live",
	running: "live",
	completed: "ok",
	failed: "bad",
	cancelled: "muted",
} as const;

/**
 * A project's page (#1020): its name and code, a new thread on it and its threads.
 * Thread titles are the user's own first lines, plain text.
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
	const threads = useThreads({ repositoryId: id });
	const { statusFor } = useThreadAskState();
	const runBase = useRunBase(id);
	const [removing, setRemoving] = useState(false);
	const navigate = useNavigate();
	const frame = useLandOnHash();
	const kind = projectKindOf(p);
	const rows = threads.data?.data ?? [];
	const gone = settings.data ? settings.data.missing : !!p.missing;
	return (
		<div className="flex h-full flex-col bg-canvas" data-testid="project-page">
			<header
				data-title-row
				className="flex min-h-(--header-h) shrink-0 items-center gap-2 bg-surface-1 py-1.5 pr-3 pl-2"
			>
				<Button
					variant="ghost"
					size="icon-lg"
					aria-label="Back to projects"
					asChild
				>
					<Link to="/settings" search={{ tab: "projects" }}>
						<ChevronLeft />
					</Link>
				</Button>
				<ProjectMark name={p.fullName} iconUrl={p.iconUrl} />
				<h1
					className="min-w-0 flex-1 truncate text-title"
					data-testid="project-name"
				>
					{p.fullName}
				</h1>
				<LayoutToggles />
			</header>
			<RemoveProject
				id={p.id}
				name={p.fullName}
				open={removing}
				onOpenChange={setRemoving}
				onRemoved={() => void navigate({ to: "/" })}
			/>
			<div ref={frame} className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
				<div className="mx-auto grid max-w-(--reading-w) grid-cols-1 gap-5 pt-4 [&_section]:mt-0">
					<section
						aria-label="Code"
						className="grid gap-1 rounded-pool bg-surface-2 px-3.5 py-3 text-body"
						data-testid="project-code"
					>
						<PathTail
							path={p.subPath ? `${p.url}/${p.subPath}` : p.url}
							className="text-text-1"
							testId="project-path"
						/>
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
							<div className="flex flex-wrap items-center gap-2 text-meta text-text-2">
								{check.isPending ? (
									<Loading rows={1} className="w-32" />
								) : check.isError ? (
									<Problem
										text="Could not check Git access."
										onRetry={() => void check.refetch()}
									/>
								) : (
									<>
										<span className="min-w-0 wrap-anywhere" aria-live="polite">
											{[
												check.data.host,
												check.data.account &&
													check.data.account + " via " + check.data.via,
												check.data.state === "public"
													? "Public repository"
													: null,
												check.data.fix,
											]
												.filter(Boolean)
												.join(" \u00b7 ")}
										</span>
										{check.data.state !== "local" && (
											<Button
												variant="text"
												size="sm"
												disabled={check.isFetching}
												onClick={() => void check.refetch()}
											>
												Refresh
											</Button>
										)}
									</>
								)}
								{check.data?.host && (
									<Link
										className="underline"
										to="/settings"
										search={{ tab: "gitHosts" }}
									>
										Git hosts
									</Link>
								)}
							</div>
						)}
						<CredentialPicker repo={p} />
						{kind === "folder" && <StartGit id={id} />}
					</section>
					{gone ? (
						<ProjectGone
							id={id}
							path={p.url}
							canLocate={!!settings.data?.canEdit}
							onRemove={() => setRemoving(true)}
						/>
					) : (
						<NewThread
							subject={{ kind: "project", repositoryId: id }}
							branch={runBaseLabel(runBase.data)}
							runBase={runBase.data ?? undefined}
							runBaseLoading={kind === "repo" && runBase.isPending}
							onRetryRunBase={
								runBase.isError ? () => void runBase.refetch() : undefined
							}
							onFocusBox={() => void runBase.refetch()}
						/>
					)}
					<section aria-label="Threads" data-testid="project-threads">
						<h2 className="mb-1.5 ml-1 text-heading text-text-2">Threads</h2>
						{threads.isLoading ? (
							<Loading rows={2} />
						) : threads.error ? (
							<Problem
								text={getErrorMessage(threads.error)}
								onRetry={() => void threads.refetch()}
							/>
						) : rows.length === 0 ? (
							<Empty text="No threads yet" />
						) : (
							<ul className="grid gap-1">
								{rows.map((t) => (
									<ThreadRow
										key={t.id}
										thread={t}
										status={statusFor(t.id, runStatusInfo(t.status)).status}
									/>
								))}
							</ul>
						)}
					</section>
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

/** Start git here (#1020): host only; the project becomes a Repo after the first commit. */
function StartGit({ id }: { id: string }) {
	const { managesPairing: host } = useOperator();
	const queryClient = useQueryClient();
	const start = useMutation({
		...orpc.repositories.startGit.mutationOptions(),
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

function ThreadRow({
	thread,
	status,
}: {
	thread: Investigation;
	status: ThreadStatus;
}) {
	return (
		<li>
			<Link
				to="/threads/$id"
				params={{ id: thread.id }}
				className="flex h-10 items-center gap-2 rounded-control px-2 text-body text-text-1 hover:bg-surface-2"
				data-testid="project-thread-row"
			>
				<MessageSquare className="size-4 shrink-0 text-text-3" />
				<span className="min-w-0 flex-1 truncate">
					{thread.title ?? "Thread"}
				</span>
				{isAskStatus(status) ? (
					<Status kind={status} />
				) : (
					<TickDot tone={TONE[thread.status]} />
				)}
			</Link>
		</li>
	);
}
