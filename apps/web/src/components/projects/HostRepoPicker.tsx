// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitHostView, 
	GitHostView,HostRepository, 
	HostRepository,
	Repository,} from "@prismalens/wire";
import {
	CODE_HOSTS,
	codeHostFor,
	memberOf,
} from "@prismalens/wire/config/code-hosts";
import { Link } from "@tanstack/react-router";
import { Archive, Lock, Search } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { Hint } from "@/components/shared/Hint";
import { ProjectMark } from "@/components/shared/ProjectMark";
import { Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useHostRepositories } from "@/lib/api/hooks/use-app-settings-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { shortAge } from "@/lib/short-text";
import { cn } from "@/lib/utils";
import { type Found, foundUrl } from "./FoundCard";
import { LISTED, LISTED_ROW, moveInList } from "./listed";

export interface HostChoice {
	host: string;
	label: string;
	/** The code host that connects it. */
	kindId: string;
	/** A credential PrismaLens can use is stored, in the environment or on the machine. */
	connected: boolean;
	access?: GitHostView["access"];
	unverified?: boolean;
	/** A token is saved for it: a second one would leave PrismaLens to guess, so Settings changes it. */
	saved?: boolean;
}

/**
 * Every code host in the registry, in its order (the projects.add entry point), then any
 * other host with a credential by name. The order never depends on which token exists.
 */
export function hostChoices(hosts: readonly GitHostView[]): HostChoice[] {
	const byHost = new Map(hosts.map((h) => [h.host.toLowerCase(), h]));
	const signIn = (h?: GitHostView) => {
		const tested = h?.stored.some((t) => t.status === "ACTIVE" && !!t.testedAt);
		return {
			access: h?.access,
			connected: h?.access ? h.access.state === "ready" : !!(tested || h?.env),
			unverified: !h?.access && !tested && h?.env ? true : undefined,
			saved: h?.stored.length ? true : undefined,
		};
	};
	const declared = CODE_HOSTS.map((c) => ({
		host: c.facts.host,
		label: c.name,
		kindId: memberOf(c),
		...signIn(byHost.get(c.facts.host)),
	}));
	const known = new Set(declared.map((d) => d.host));
	const extra = hosts
		.filter((h) => !known.has(h.host.toLowerCase()))
		.map((h) => ({
			host: h.host,
			label: h.host,
			kindId: memberOf(codeHostFor(h.host)),
			...signIn(h),
		}))
		.sort((a, b) => a.label.localeCompare(b.label));
	return [...declared, ...extra];
}

/** A host's repositories, most recently pushed first; a pick says what it is in the card below. */
export function HostRepoPicker({
	choice,
	picked,
	onPick,
	projects,
	onToken,
	autoFocus = true,
}: {
	choice: HostChoice;
	/** The clone URL picked. */
	picked: string;
	onPick: (repo: Found | null) => void;
	projects: readonly Repository[] | undefined;
	/** Asks for a token, which goes before the account in use. */
	onToken: () => void;
	autoFocus?: boolean;
}) {
	const [search, setSearch] = useState("");
	const list = useHostRepositories(
		choice.host,
		useDeferredValue(search.trim()),
		choice.access?.account,
	);
	const repos = list.data?.repositories ?? [];
	return (
		<div
			className="flex min-h-0 flex-1 flex-col gap-2"
			data-testid="host-repos"
		>
			<div className="flex shrink-0 items-center gap-2">
				<span className="relative flex min-w-0 flex-1 items-center">
					<Search
						aria-hidden
						className="pointer-events-none absolute left-2.5 size-3.5 text-text-3"
					/>
					<Input
						autoFocus={autoFocus}
						value={search}
						onChange={(e) => {
							setSearch(e.target.value);
							onPick(null);
						}}
						placeholder={`Search ${choice.label}`}
						aria-label={`Search ${choice.label} repositories`}
						className="pl-8"
						data-testid="host-repos-search"
					/>
				</span>
				{choice.access?.account && (
					<span className="max-w-40 truncate text-meta text-text-3">
						{choice.access.account}
					</span>
				)}
				{choice.saved ? (
					<Button variant="text" size="sm" asChild>
						<Link to="/settings" search={{ tab: "gitHosts" }}>
							Change account
						</Link>
					</Button>
				) : (
					<Button type="button" variant="text" size="sm" onClick={onToken}>
						Change account
					</Button>
				)}
			</div>
			{list.isLoading ? (
				<Loading rows={4} />
			) : list.error ? (
				<Problem
					text={getErrorMessage(list.error)}
					onRetry={() => void list.refetch()}
				/>
			) : repos.length === 0 ? (
				<p
					className="py-6 text-center text-body text-text-3"
					data-testid="host-repos-empty"
				>
					{search ? "No repository matches" : "No repositories"}
				</p>
			) : (
				<ul
					aria-label={`${choice.label} repositories`}
					onKeyDown={moveInList}
					className={LISTED}
					data-testid="host-repos-list"
				>
					{repos.map((r) => (
						<RepoRow
							key={r.url}
							repo={r}
							on={picked === r.url}
							onPick={() => onPick(foundUrl(r.url, projects))}
						/>
					))}
					{list.data?.hasMore && (
						<li className="px-2.5 py-2 text-meta text-text-3">
							Search to find more
						</li>
					)}
				</ul>
			)}
		</div>
	);
}

/** The most topics a row holds beside a description. */
const TOPICS = 2;

/** Two lines at most: whose it is and how fresh, then what it is; an absent fact takes no room. */
function RepoRow({
	repo,
	on,
	onPick,
}: {
	repo: HostRepository;
	on: boolean;
	onPick: () => void;
}) {
	const cut = repo.fullName.lastIndexOf("/") + 1;
	const topics = repo.topics?.slice(0, TOPICS) ?? [];
	const about = !!(repo.description || repo.language || topics.length);
	return (
		<li>
			<Hint
				label={repo.fullName}
				meta={[repo.description, repo.topics?.join(", ")]
					.filter(Boolean)
					.join(" · ")}
			>
				<button
					type="button"
					aria-pressed={on}
					onClick={onPick}
					className={cn(LISTED_ROW, "py-1.5")}
					data-testid="host-repo"
				>
					<ProjectMark
						name={repo.fullName}
						iconUrl={repo.ownerAvatarUrl}
						size="page"
					/>
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="flex min-w-0 items-center gap-1.5">
							<span className="min-w-0 truncate">
								<span className="text-text-3">
									{repo.fullName.slice(0, cut)}
								</span>
								{repo.fullName.slice(cut)}
							</span>
							{repo.private && (
								<Lock
									className="size-3.5 shrink-0 text-text-3"
									aria-label="Private"
								/>
							)}
							{repo.archived && (
								<Archive
									className="size-3.5 shrink-0 text-text-3"
									aria-label="Archived"
								/>
							)}
						</span>
						{about && (
							<span
								className="flex min-w-0 items-center gap-2 text-meta text-text-3"
								data-testid="host-repo-about"
							>
								{repo.language && (
									<span className="shrink-0 text-text-2">{repo.language}</span>
								)}
								{repo.description && (
									<span className="min-w-0 truncate">{repo.description}</span>
								)}
								{topics.map((t) => (
									<span
										key={t}
										className="min-w-0 max-w-28 shrink-0 truncate rounded-control bg-surface-3 px-1.5 max-md:hidden"
									>
										{t}
									</span>
								))}
							</span>
						)}
					</span>
					{repo.pushedAt && (
						<span className="w-8 shrink-0 text-right text-meta text-text-3">
							{shortAge(repo.pushedAt, Date.now())}
						</span>
					)}
				</button>
			</Hint>
		</li>
	);
}
