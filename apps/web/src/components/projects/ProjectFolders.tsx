// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type GitAccess,
	type ProjectMember,
	type ProjectPlace,
	type ProjectSettings,
	projectKindOf,
	type Repository,
} from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { Folder, FolderMinus, GitBranch } from "lucide-react";
import { useState } from "react";
import { ActionButton } from "@/components/kit/ActionButton";
import { Read } from "@/components/kit/Read";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { OpenFolder } from "@/components/projects/OpenFolder";
import { shortPaths } from "@/components/run-workspace/WorkspacePicker";
import { GitLogin } from "@/components/settings/GitLogin";
import { Hint } from "@/components/shared/Hint";
import { MutationError } from "@/components/shared/MutationError";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Arrive, Holds, Swap } from "@/components/shared/Stay";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useOperator } from "@/hooks/use-operator";
import {
	useProjectMembers,
	useProjectScan,
	useProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import {
	useGitAccess,
	useStartGit,
} from "@/lib/api/hooks/use-repositories-orpc";
import { useRead } from "@/lib/api/read";
import { getErrorMessage } from "@/lib/get-error-message";
import { cn } from "@/lib/utils";
import { BrowseButton } from "./AddProjectDialog";
import { CredentialPicker } from "./CredentialPicker";
import { FindFolder } from "./ProjectList";
import {
	HostLogo,
	hostName,
	LOST,
	lostOf,
	ownSlashes,
	pathOf,
	SMALL,
	WRAP,
} from "./ProjectParts";
import { MemberSettingsRows, opensSeveral } from "./ProjectSettings";
import { useOpenProject } from "./use-open-project";

const LINE =
	"relative after:pointer-events-none after:absolute after:inset-x-3 after:top-0 after:h-px after:bg-hairline first:after:hidden";

/** The folders a project holds, each as what it is now, looked for again while the page is open. */
export function ProjectFolders({ project: p }: { project: Repository }) {
	const id = p.id;
	const local = projectKindOf(p) !== "remote";
	const settings = useProjectSettings(id);
	const read = useRead("Folders", settings);
	const scan = useProjectScan(id, local && !!settings.data?.canEdit);
	const access = useGitAccess(id);
	const { add, remove, update } = useProjectMembers();
	const revision = settings.data?.revision ?? 0;
	// Each action clears the others' messages, so what shows is about the last one.
	const only = () => {
		for (const m of [add, remove, update]) m.reset();
	};
	const edit: FolderEdit = {
		add: (path) => {
			only();
			return add.mutateAsync({ id, path });
		},
		remove: (memberId) => {
			only();
			remove.mutate({ id, memberId, revision });
		},
		ignore: (memberId, ignored) => {
			only();
			update.mutate({ id, memberId, revision, ignored });
		},
		pending: add.isPending || remove.isPending || update.isPending,
		addError: add.error ? getErrorMessage(add.error) : null,
		error: remove.error ?? update.error,
	};
	return (
		<Read
			read={read}
			failed="Could not load this project's folders."
			empty={null}
		>
			{(data) => (
				<FolderList
					project={p}
					settings={data}
					access={access.data}
					onAccess={() => void access.refetch()}
					edit={data.canEdit ? edit : undefined}
					partial={!!scan.data?.partial || scan.isError}
				/>
			)}
		</Read>
	);
}

interface FolderEdit {
	/** Its promise keeps the folder dialog open, with the refusal shown there. */
	add: (path: string) => Promise<unknown>;
	remove: (memberId: string) => void;
	ignore: (memberId: string, ignored: boolean) => void;
	pending: boolean;
	addError: string | null;
	error: Error | null;
}

/** A row: a repository of the project, or the project's own folder or git URL when it holds none. */
interface FolderFacts {
	key: string;
	member?: ProjectMember;
	name: string;
	path: string;
	place?: ProjectPlace;
	/** It has a git folder, or is a git URL. */
	git: boolean;
	lost: keyof typeof LOST | null;
}

function foldersOf(p: Repository, s: ProjectSettings): FolderFacts[] {
	const short = shortPaths(s.members.map((m) => m.path));
	if (!s.members.length)
		return [
			{
				key: p.id,
				name: p.fullName,
				path: pathOf(p),
				place: p.place,
				git: !p.plain,
				lost: lostOf({ ...p, missing: s.missing }),
			},
		];
	return s.members.map((m) => ({
		key: m.id,
		member: m,
		name: short.get(m.path) ?? m.path,
		path: ownSlashes(m.path),
		place: m.place,
		git: true,
		lost: lostOf({ ...p, place: m.place, missing: m.missing }),
	}));
}

export function FolderList({
	project: p,
	settings,
	access,
	onAccess,
	partial,
	edit,
}: {
	project: Repository;
	settings: ProjectSettings;
	/** Who reaches the project's own repository. */
	access?: GitAccess;
	onAccess: () => void;
	/** Absent where this device can't change them. */
	edit?: FolderEdit;
	partial: boolean;
}) {
	const several = opensSeveral(settings.members);
	const folders = foldersOf(p, settings);
	// Those left out stand last as the page opened: a row never moves from under the pointer.
	const [last] = useState(
		() => new Set(settings.members.filter((m) => m.ignored).map((m) => m.id)),
	);
	const own =
		folders.find((f) => f.member?.relative === "") ??
		(folders.length === 1 ? folders[0] : undefined);
	return (
		<SettingGroup
			panel
			title="Folders"
			testId="project-folders"
			actions={
				edit &&
				p.sourceKind === "folder" &&
				!settings.missing && (
					<BrowseButton
						folderOnly
						size="sm"
						label="Add repository"
						disabled={edit.pending}
						pending={edit.pending}
						error={edit.addError}
						onPick={edit.add}
						testId="project-add-folder"
					/>
				)
			}
		>
			<Holds>
				{[...folders]
					.sort((a, b) => Number(last.has(a.key)) - Number(last.has(b.key)))
					.map((f) => (
						<Arrive key={f.key} className={LINE}>
							<FolderRow
								f={f}
								project={p}
								settings={settings}
								several={several}
								access={f === own ? access : undefined}
								onAccess={onAccess}
								edit={edit}
							/>
						</Arrive>
					))}
			</Holds>
			<MutationError error={edit?.error} className="px-3.5 pb-2" />
			{partial && (
				<p
					className="px-3.5 pb-2 text-meta text-text-3"
					data-testid="project-repositories-partial"
				>
					Some folders could not be read, so this list may be short.
				</p>
			)}
		</SettingGroup>
	);
}

/** What stops a push or a pull request, in a word; the server's own way out is its hint. */
const ACCESS_WORD: Partial<Record<GitAccess["state"], string>> = {
	"signed-out": "Signed out",
	denied: "No access",
	"read-only": "Read only",
};

function FolderRow({
	f,
	project: p,
	settings,
	several,
	access,
	onAccess,
	edit,
}: {
	f: FolderFacts;
	project: Repository;
	settings: ProjectSettings;
	several: boolean;
	access?: GitAccess;
	onAccess: () => void;
	edit?: FolderEdit;
}) {
	const { managesPairing: host } = useOperator();
	const [commands, setCommands] = useState(false);
	const start = useStartGit(p.id);
	const m = f.member;
	const { lost } = f;
	const quiet = !!m?.ignored;
	const remote = f.place?.remote;
	const reading = !f.place || f.place.state === "unknown";
	const barred = !lost && !quiet && access ? ACCESS_WORD[access.state] : null;
	const signIn = !!barred && access?.state === "signed-out" && host;
	const word = lost
		? LOST[lost].word
		: quiet
			? "Left out"
			: barred
				? barred
				: f.git && f.place?.empty
					? "No commits yet"
					: null;
	const branch = f.git && !lost && !quiet ? f.place?.branch : null;
	const local = p.sourceKind === "folder";
	const opener = useOpenProject(p.id, {
		memberId: m?.id,
		off: !local || !!lost,
	});
	const title = remote && !several ? remote.name : f.name;
	const Lost = lost && LOST[lost].Icon;
	const ctx = {
		path: f.path,
		...(remote
			? { web: { host: hostName(remote.host), url: remote.url } }
			: {}),
		folder: opener,
		commands: () => setCommands(!commands),
		leaveOut: (out: boolean) => m && edit?.ignore(m.id, out),
		remove: () => m && edit?.remove(m.id),
		startGit: () => start.mutateAsync({ id: p.id }),
		facts: {
			is: {
				here: !lost,
				opens: !!opener,
				terminal: !!opener?.terminal,
				hosted: !!remote,
				several: several && !!m,
				edits: !!edit && !edit.pending,
				added: !!m?.added,
				leftOut: quiet,
			},
		},
	};
	return (
		<>
			<Surface id="projectFolder.row" ctx={ctx}>
				<div
					className={cn(
						"flex min-h-14 items-center gap-3 py-1.5 pr-3 pl-3.5 hover:bg-row-hover",
						signIn && "max-md:flex-wrap",
					)}
					data-testid="project-repository"
				>
					<Hint
						label={
							remote
								? access?.account
									? `${hostName(remote.host)}, as ${access.account}`
									: hostName(remote.host)
								: f.git
									? "Git, never pushed"
									: "Folder without git"
						}
						side="left"
					>
						<span className="flex size-5 shrink-0 items-center justify-center">
							<Swap
								is={
									lost ??
									(quiet ? "out" : f.git ? (remote?.host ?? "git") : "plain")
								}
							>
								{Lost ? (
									<Lost aria-hidden className="size-4.5 text-warn" />
								) : quiet ? (
									<FolderMinus aria-hidden className="size-4.5 text-text-3" />
								) : f.git ? (
									<HostLogo host={remote?.host} size="title" />
								) : (
									<Folder aria-hidden className="size-4.5 text-text-3" />
								)}
							</Swap>
						</span>
					</Hint>
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<Hint label={title} meta={f.path}>
							<span
								className={cn(
									"max-w-full self-start text-body",
									WRAP,
									quiet ? "text-text-3" : "text-text-1",
								)}
							>
								{title}
							</span>
						</Hint>
						{reading && !lost && f.git ? (
							<Skeleton className="my-1 h-2.5 w-40" />
						) : (
							<span className="flex min-w-0 items-center gap-x-1.5 text-meta text-text-3 max-md:flex-wrap">
								{word && (
									<Hint
										label={access?.fix ?? word}
										when={!!barred && !!access?.fix}
									>
										<span
											className={cn(
												"shrink-0",
												(lost || barred) && "text-warn",
											)}
											data-testid="project-folder-word"
										>
											{word}
										</span>
									</Hint>
								)}
								{!word && branch && (
									<Hint label={branch}>
										<span
											className="flex min-w-0 items-center gap-1 text-text-2"
											data-testid="project-folder-branch"
										>
											<GitBranch aria-hidden className="size-3.5 shrink-0" />
											<span className={WRAP}>{branch}</span>
										</span>
									</Hint>
								)}
								<span
									className={cn(
										"min-w-10",
										WRAP,
										several && "max-md:hidden",
										!word && branch && "shrink-[3]",
									)}
								>
									{f.path}
								</span>
							</span>
						)}
					</span>
					{lost && edit && local && (
						<FindFolder id={p.id} memberId={m?.id} name={f.name} />
					)}
					{signIn && access && (
						// Where the command itself shows, a phone's row has no room for it beside the name.
						<span className="flex min-w-0 max-md:order-last max-md:basis-full max-md:pl-8">
							<SignIn access={access} onEnd={onAccess} />
						</span>
					)}
					{quiet && !lost && edit && m && (
						<Button
							size="sm"
							variant="secondary"
							aria-label={`Put back ${f.name}`}
							disabled={edit.pending}
							onClick={() => edit.ignore(m.id, false)}
							data-testid="project-repository-restore"
						>
							Put back
						</Button>
					)}
					{!f.git && !lost && host && (
						<ActionButton
							action="projectFolder.startGit"
							ctx={ctx}
							size="sm"
							variant="secondary"
							data-testid="project-start-git"
						>
							Start git here
						</ActionButton>
					)}
					{several && opener && !quiet && (
						<span className="flex max-md:hidden">
							<OpenFolder folder={opener} of={f.name} path={f.path} />
						</span>
					)}
					<SurfaceMore
						id="projectFolder.row"
						ctx={ctx}
						align="end"
						className={cn(SMALL, "w-7 text-text-3 touch:w-11")}
					/>
				</div>
			</Surface>
			<MutationError
				error={start.error as Error | null}
				className="px-3.5 pb-2"
			/>
			{!m && p.syncError && !lost && (
				<MutationError error={new Error(p.syncError)} className="px-3.5 pb-2" />
			)}
			{!m && (
				<div className="px-3.5 not-empty:pb-2">
					<CredentialPicker repo={p} />
				</div>
			)}
			{commands && m && !quiet && (
				<div className={cn(LINE, "bg-surface-1 first:after:block")}>
					<MemberSettingsRows data={settings} member={m} />
				</div>
			)}
		</>
	);
}

/** Signing in with the host's own tool, or where a token is kept. */
function SignIn({ access, onEnd }: { access: GitAccess; onEnd: () => void }) {
	if (access.cli) return <GitLogin cli={access.cli} onEnd={onEnd} />;
	return (
		<Button size="sm" variant="secondary" asChild>
			<Link to="/settings" search={{ tab: "gitHosts" }}>
				Sign in
			</Link>
		</Button>
	);
}
