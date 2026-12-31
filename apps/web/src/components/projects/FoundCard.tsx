// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What stands behind a folder, an address or a repository before it becomes a project. */
import type {
	BrowseFoldersResult,
	ProjectSign,
	Repository,
} from "@prismalens/wire";
import { Folder, Folders, FolderX, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { Status } from "@/components/kit/Status";
import { MutationError } from "@/components/shared/MutationError";
import { ProjectMarkView } from "@/components/shared/ProjectMarkView";
import { Ring } from "@/components/shared/Ring";
import { Swap } from "@/components/shared/Stay";
import { BROWSE_ERROR, isGitUrl } from "@/lib/project-source";
import { cn } from "@/lib/utils";
import { HostLogo } from "./ProjectParts";

export interface Found {
	is:
		| "looking"
		| "repo"
		| "local"
		| "plain"
		| "several"
		| "inside"
		| "missing"
		| "denied"
		| "linked"
		| "unreadable";
	/** What Add is given. */
	source: string;
	name: string;
	/** Add can take it. */
	adds: boolean;
	host?: string;
	repository?: string;
	branch?: string | null;
	/** How many repositories stand directly in it. */
	repositories?: number;
	/** The project it is already, and its sign. */
	already?: string;
	sign?: ProjectSign;
	/** Why it could not be read. */
	why?: string;
}

const lastOf = (path: string) =>
	path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const samePath = (a: string, b: string) =>
	/^[A-Za-z]:|\\/.test(a)
		? a.toLowerCase().replaceAll("/", "\\") ===
			b.toLowerCase().replaceAll("/", "\\")
		: a === b;

const isAlready = (p: Repository | undefined) =>
	p ? { already: p.id, sign: p.sign } : {};

/** A folder, from what its listing says; null until there is something to say. */
export function foundAt(
	source: string,
	read: BrowseFoldersResult | undefined,
	failed: boolean,
	{
		typing,
		projects,
	}: { typing: boolean; projects: readonly Repository[] | undefined },
): Found | null {
	const base = { source, name: lastOf(source), adds: false };
	if (failed) return { ...base, is: "unreadable", why: "Could not be read" };
	if (!read) return typing ? null : { ...base, is: "looking" };
	if (!read.ok) {
		if (typing) return null;
		// Add saves a linked folder by its name on disk; only this listing stops at links.
		if (read.error === "link")
			return { ...base, is: "linked", why: BROWSE_ERROR.link, adds: true };
		return read.error === "missing"
			? { ...base, is: "missing" }
			: read.error === "denied"
				? { ...base, is: "denied" }
				: { ...base, is: "unreadable", why: BROWSE_ERROR[read.error] };
	}
	const already = projects?.find(
		(p) =>
			p.sourceKind === "folder" &&
			samePath(p.subPath ? `${p.url}/${p.subPath}` : p.url, read.path),
	);
	const remote = read.place?.remote;
	const inside = read.entries.filter((e) => e.git).length;
	const what = {
		...base,
		adds: !already,
		...isAlready(already),
		...(remote ? { host: remote.host, repository: remote.name } : {}),
	};
	if (read.root)
		return {
			...what,
			is: "inside",
			repository: remote?.name ?? lastOf(read.root),
		};
	if (read.git)
		return {
			...what,
			is: remote ? "repo" : "local",
			branch: read.place?.branch,
		};
	return inside
		? { ...what, is: "several", repositories: inside }
		: { ...what, is: "plain" };
}

/** A git URL, read from its own words; Add asks the host. */
export function foundUrl(
	typed: string,
	projects: readonly Repository[] | undefined,
): Found | null {
	const source = typed.trim();
	if (!isGitUrl(source)) return null;
	const m = source
		.replace(/\/+$/, "")
		.replace(/\.git$/i, "")
		.match(/^(?:[a-z]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](.+)$/i);
	const host = m?.[1]?.toLowerCase();
	const repository = m?.[2];
	if (!host || !repository?.includes("/")) return null;
	const already = projects?.find(
		(p) =>
			p.sourceKind === "url" &&
			!p.subPath &&
			p.place?.remote?.host === host &&
			p.place.remote.name.toLowerCase() === repository.toLowerCase(),
	);
	return {
		is: "repo",
		source,
		name: lastOf(repository),
		host,
		repository,
		adds: !already,
		...isAlready(already),
	};
}

const SMALL_ICON = "size-3.5 shrink-0";
function lineOf(
	f: Found,
): [icon: ReactNode, says: string, rest?: string | null] {
	const host = <HostLogo host={f.host} />;
	if (f.already) return [f.host ? host : null, "Already a project"];
	switch (f.is) {
		case "repo":
			return [host, f.repository ?? "", f.branch];
		case "local":
			return [host, "Git, never pushed", f.branch];
		case "inside":
			return [host, `Inside ${f.repository}`];
		case "several":
			return [
				<Folders key="i" aria-hidden className={SMALL_ICON} />,
				`${f.repositories} ${f.repositories === 1 ? "repository" : "repositories"}`,
				f.source,
			];
		case "plain":
			return [
				<Folder key="i" aria-hidden className={SMALL_ICON} />,
				"No git",
				f.source,
			];
		default:
			return [null, f.why ?? f.source];
	}
}
const TITLE: Partial<Record<Found["is"], string>> = {
	looking: "Looking",
	missing: "Not found",
	denied: "No access here",
	unreadable: "No answer",
};

/** Its place and height are there from the start, so nothing moves when a pick is read. */
export function FoundCard({
	found: f,
	tone,
	error,
	act,
}: {
	found: Found | null;
	/** The tone its letter will have. */
	tone: number;
	/** Why Add did not take it. */
	error: string | null;
	act: ReactNode;
}) {
	const [icon, says, rest] = f ? lineOf(f) : [];
	const is = error ? "refused" : (f?.is ?? "nothing");
	return (
		<div
			aria-live="polite"
			className={cn(
				"flex h-17 shrink-0 items-center gap-3 rounded-pool px-3",
				(f || error) && "bg-surface-3/60",
			)}
			data-testid="add-project-found"
			data-found={is}
		>
			{(f || error) && (
				<Swap is={`${is}${f?.name}`}>
					<span className="flex size-9 items-center justify-center">
						{error || f?.is === "unreadable" ? (
							<Status kind="failed" showWord={false} fact={null} />
						) : f?.is === "looking" ? (
							<Ring className="size-4 text-accent" />
						) : f?.is === "missing" ? (
							<FolderX aria-hidden className="size-5 text-warn" />
						) : f?.is === "denied" ? (
							<Lock aria-hidden className="size-5 text-warn" />
						) : (
							<ProjectMarkView
								name={f?.name ?? ""}
								sign={
									f?.sign?.kind === "icon" || f?.sign?.kind === "emoji"
										? f.sign
										: { kind: "letter", tone: f?.sign?.tone ?? tone }
								}
								images={false}
								size="list"
							/>
						)}
					</span>
				</Swap>
			)}
			{error ? (
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					{f && (
						<span className="truncate text-body font-medium text-text-1">
							{f.name}
						</span>
					)}
					<MutationError
						error={error}
						className="wrap-anywhere"
						testId="add-project-error"
					/>
				</span>
			) : (
				f && (
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="truncate text-body font-medium text-text-1">
							{TITLE[f.is] ?? f.name}
						</span>
						<span className="flex min-w-0 items-center gap-1.5 text-meta text-text-2">
							{icon}
							<span className={cn("truncate", rest && "shrink-0")}>{says}</span>
							{rest && (
								<span className="min-w-0 truncate text-text-3">{rest}</span>
							)}
						</span>
					</span>
				)
			)}
			<span className="ml-auto shrink-0">{act}</span>
		</div>
	);
}
