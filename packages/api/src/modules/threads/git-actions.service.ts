// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { codeHostNamed, memberOf } from "@prismalens/config/code-hosts";
import {
	type CreatePr,
	type GitCommand,
	type GitResult,
	PrHostSchema,
	type RunWorkspaceRepo,
	RunWorkspaceSchema,
} from "@prismalens/contracts";
import { workspaceRepoName } from "../../core/harness/git-credential.js";
import { GitSpawnError } from "../../core/harness/git-spawn.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import {
	busyAt,
	FOLDER_TX,
	holdConversion,
} from "../../infrastructure/dispatch/folder-lock.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { within } from "../../shared/utils/within.js";
import type { ToOpen } from "../gateway/tools/watches.js";
import { originOf, supported } from "../integrations/git-access.js";
import { GitCredentialService } from "../integrations/git-credential.service.js";
import { forgetGitState } from "../investigations/git-state.js";
import { branchFacts } from "./branch-facts.js";
import {
	CreateUnconfirmed,
	fetchBranch,
	GitActionError,
	markReady,
	openRequest,
	publishRepository,
	pushHead,
	WriteDenied,
} from "./git-host-write.js";
import {
	abortUpdate,
	commitFiles,
	compareTips,
	conflictsOf,
	createBranch,
	gitPreview,
	LocalRefusal,
	localGit,
	mergeBase,
} from "./git-local.js";
import { FACTS_MS } from "./pr-ask.js";
import { destinationOf, remoteOf } from "./pr-url.js";
import { PullRequestsService } from "./pull-requests.service.js";
import {
	effectivePrSettings,
	readThreadContextSettings,
} from "./thread-context-settings.js";
import { tryExclusive } from "./thread-gate.js";

const busy =
	"A turn or another action is running. Wait for it to finish or stop the turn.";
const missing =
	"Repository missing, renamed or inaccessible. Check its URL and account.";
const failure = (message: string): GitResult => ({ error: true, message });
const noRemote = "Add a GitHub, GitLab or Bitbucket remote first.";
const sameBranch = "Choose a different base branch.";
const branchChanged = "The checked-out branch changed. Review it again.";

/** The one repository a command names, or why there is none. */
function pick(
	repos: RunWorkspaceRepo[],
	name?: string,
): RunWorkspaceRepo | string {
	const matches = name
		? repos.filter((r, i) => workspaceRepoName(r, i) === name)
		: repos;
	const [repo, more] = matches;
	if (repo && !more) return repo;
	return repos.length
		? "Choose the repository by name."
		: "This thread has no Git worktree. Open a project thread.";
}

/** What the user reads for an error git or a host threw. */
const reasonOf = (e: unknown): string =>
	e instanceof LocalRefusal
		? e.reason
		: e instanceof GitSpawnError
			? "Git could not complete the action. Check the worktree and branch name."
			: e instanceof GitActionError
				? e.message
				: "Could not complete the action. Check the worktree and retry.";
const urlOf = async (repo: RunWorkspaceRepo) =>
	repo.sourceKind === "url" ? repo.url : originOf(repo.dir).catch(() => "");

@Injectable()
export class GitActionsService {
	/** Creates that reached the host but not the thread, with their request's link once known: a retry that finds it still opened it here. */
	private readonly unlinked = new Map<string, string | null>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly credentials: GitCredentialService,
		private readonly prs: PullRequestsService,
		private readonly dispatch: DispatchService,
	) {}
	private async workspace(id: string) {
		const run = await this.prisma.investigation.findUnique({
			where: { id },
			select: {
				repositoryId: true,
				workspace: true,
				status: true,
				titleSetBy: true,
				title: true,
			},
		});
		const ws = RunWorkspaceSchema.safeParse(
			safeParseJsonObject(run?.workspace ?? null),
		).data;
		return {
			repositoryId: run?.repositoryId ?? undefined,
			borrowed: ws?.layout === "in_place",
			draft: run?.titleSetBy === "agent" ? run.title : null,
			status: run?.status,
			repos: ws?.repos ?? [],
		};
	}
	async supported(id: string, resolved?: RunWorkspaceRepo[]) {
		const repos = resolved ?? (await this.workspace(id)).repos;
		return (await Promise.all(repos.map(urlOf))).some(
			(url) => !!supported(url),
		);
	}

	/** The commit and repository a pull request would push now, which an approval is held to, and what its card shows. */
	async toOpen(
		id: string,
		input: CreatePr,
	): Promise<ToOpen | { message: string }> {
		try {
			const repo = pick((await this.workspace(id)).repos, input.repository);
			if (typeof repo === "string") return { message: repo };
			const url = await urlOf(repo);
			const remote = remoteOf("", url);
			if (!remote || !supported(url)) return { message: noRemote };
			const [tip, branch] = await Promise.all([
				localGit(repo.dir, ["rev-parse", "--verify", "HEAD"]),
				localGit(repo.dir, ["branch", "--show-current"]),
			]);
			if (branch.trim() !== input.head) return { message: branchChanged };
			if (input.head === input.base) return { message: sameBranch };
			const commit = tip.trim();
			const host = codeHostNamed(remote.host);
			return {
				pins: { commit, destination: destinationOf(remote) },
				action: {
					kind: "open_pr",
					host: PrHostSchema.safeParse(host && memberOf(host)).data ?? "other",
					repository: remote.repo,
					repositoryUrl: `https://${remote.host}/${remote.repo}`,
					title: input.title,
					head: input.head,
					base: input.base,
					...(await within(
						FACTS_MS,
						branchFacts(repo.dir, commit, input.base),
					)),
				},
			};
		} catch (e) {
			return { message: reasonOf(e) };
		}
	}

	/** `approved`: an agent's call the person allowed, which may outlive the turn that made it. */
	async execute(
		id: string,
		command: GitCommand,
		repository?: string,
		source: "user" | "agent" | "approved" = "user",
		signal?: AbortSignal,
	): Promise<GitResult> {
		let releaseCheckout: (() => void) | undefined;
		const release = tryExclusive(id);
		if (!release) return failure(busy);
		try {
			return await this.dispatch.withAdmission(id, async () => {
				const { repos, status, draft, borrowed, repositoryId } =
					await this.workspace(id);
				const repo = pick(repos, repository);
				if (typeof repo === "string") return failure(repo);
				// In its own turn an agent's branch is its to push; after it, the checkout is anyone's.
				const inTurn = source !== "user" && status === "running";
				if (
					!inTurn &&
					source !== "agent" &&
					(status === "pending" ||
						status === "running" ||
						(await this.prisma.job.count({
							where: {
								investigationId: id,
								status: { in: ["pending", "running"] },
							},
						})))
				)
					return failure(busy);
				if (
					source !== "user" &&
					((source === "agent" && !inTurn) || command.action !== "createPr")
				)
					return failure("This turn ended.");
				const cwd = repo.dir;
				// A different thread can borrow the same checkout. Hold admission across threads, even during preview.
				if (borrowed && !inTurn) {
					await this.prisma.$transaction(async (tx) => {
						if (!(await busyAt(tx, cwd))) releaseCheckout = holdConversion(cwd);
					}, FOLDER_TX);
					if (!releaseCheckout) return failure(busy);
				}
				if (command.action === "commit") {
					await commitFiles(cwd, command);
					return { message: "Committed the selected files." };
				}
				const url = await urlOf(repo);
				const remote = remoteOf("", url);
				const matchedRemote = async () =>
					remote &&
					(await this.prs.remotes(repo, repositoryId)).find(
						(r) => r.repo === remote.repo && r.host === remote.host,
					);
				const destination = remote ? destinationOf(remote) : "";
				if (
					command.expectedDestination !== undefined &&
					command.expectedDestination !== destination
				)
					return failure(
						source === "user"
							? "The destination changed. Close this dialog and review the repository again."
							: "The repository's remote changed after the user was asked.",
					);
				if (command.action === "preview") {
					const preview = await gitPreview(cwd);
					const [title, ...body] = preview.head
						? (await localGit(cwd, ["log", "-1", "--format=%s%n%b"]))
								.trim()
								.split("\n")
						: [];
					const base =
						(
							await localGit(cwd, [
								"symbolic-ref",
								"--short",
								"refs/remotes/origin/HEAD",
							]).catch(() => "")
						)
							.trim()
							.replace(/^origin\//, "") ||
						repo.from ||
						"main";
					return {
						message: "",
						preview: {
							...preview,
							prDraft:
								command.createPr &&
								effectivePrSettings(
									await readThreadContextSettings(this.prisma),
									repositoryId ?? (await matchedRemote())?.repositoryId,
								).prDraft,
							message: draft || preview.message,
							base,
							title: title ?? "",
							body: body.join("\n") || draft || title || "",
							host: supported(url),
							destination,
							accounts: command.publish
								? (await this.credentials.hosts(undefined, true)).flatMap(
										({ host, access }) =>
											(host === "github.com" || host === "gitlab.com") &&
											access?.account
												? [
														{
															host: host as "github.com" | "gitlab.com",
															account: access.account,
														},
													]
												: [],
									)
								: undefined,
						},
					};
				}
				const tip = async () =>
					(await localGit(cwd, ["rev-parse", "--verify", "HEAD"])).trim();
				const current = async () =>
					(await localGit(cwd, ["branch", "--show-current"])).trim();
				const tipChanged =
					source === "user"
						? "The branch tip changed. Close this dialog and review the new commits."
						: "The branch changed after the user was asked.";
				const sha = await tip();
				if (command.expectedHead !== undefined && command.expectedHead !== sha)
					return failure(tipChanged);
				let branch = await current();
				let progress = "";
				if (command.action === "publish") {
					if (!branch || branch !== command.head)
						return failure("Create or review the current branch first.");
					const { host, account, name } = command;
					const ref = {
						sourceKind: "url" as const,
						url: "https://" + host + "/",
						connectionId: null,
						pick: null,
					};
					const { access, credential } = await this.credentials.checkAccess(
						ref,
						true,
					);
					if (access.account !== account)
						return failure("Account changed. Review Git hosts and retry.");
					if (url || (await localGit(cwd, ["remote"])).trim())
						return failure("A remote already exists. Check it and use Push.");
					try {
						const target = await publishRepository(
							host,
							account,
							name,
							command.private,
							credential,
						);
						progress = "Created " + target + ". Add it as origin and push.";
						await localGit(cwd, ["remote", "add", "origin", target]);
						this.prs.forgetRemotes();
						progress =
							"Created " + target + " and added origin. Use Push to finish.";
						await pushHead(cwd, target, branch, sha, credential);
						return { message: "Published " + account + "/" + name + "." };
					} catch (e) {
						return failure(
							progress ||
								(e instanceof GitActionError
									? e.message
									: "Check " +
										account +
										" for a new repository and allow repository creation before retrying."),
						);
					}
				}
				if (command.action === "conflicts") {
					if (command.head && branch !== command.head)
						return failure("The checked-out branch changed. Review it again.");
					return conflictsOf(cwd);
				}
				if (command.action === "branch") {
					if (branch !== command.branch) {
						await createBranch(cwd, command.branch);
						branch = command.branch;
						progress = "Created " + branch + ". ";
					}
					if (!command.push) return { message: "On branch " + branch + "." };
				} else if (!branch || command.head !== branch)
					return failure(branchChanged);
				if (command.action === "abort")
					return abortUpdate(cwd, sha, command.mergeHead, command.mergeAttempt);

				if (command.action === "createPr" && branch === command.base)
					return failure(sameBranch);
				if (!remote || !supported(url)) return failure(progress + noRemote);
				const known = await matchedRemote();
				if (!known) return failure(progress + missing);
				const prDraft =
					command.action === "createPr"
						? (command.draft ??
							effectivePrSettings(
								await readThreadContextSettings(this.prisma),
								known.repositoryId,
							).prDraft)
						: false;
				if (
					known.host === "bitbucket.org" &&
					command.action === "createPr" &&
					command.labels.length
				)
					return failure(
						"Bitbucket does not support pull request labels. Remove the labels and retry.",
					);

				const excluded = new Set<string>();
				let denied = "";
				for (;;) {
					if (signal?.aborted) return failure(progress + "This turn ended.");
					const { credential, access } = await this.credentials.checkAccess(
						known.ref,
						true,
						command.action === "markReady" && known.host === "bitbucket.org"
							? "api"
							: "repository",
						excluded,
					);
					if (
						access.state !== "ready" ||
						(command.action !== "compare" &&
							command.action !== "update" &&
							access.canPush === false) ||
						(command.action === "createPr" && access.canOpenPr === false)
					)
						return failure(
							progress +
								(denied ||
									(access.state === "denied"
										? missing
										: (access.fix ??
											"Sign in with write access in Git hosts."))),
						);
					const account = access.account ?? remote.host;
					try {
						if (signal?.aborted) return failure(progress + "This turn ended.");
						if (command.action === "markReady") {
							if (command.prId) {
								const linked = await this.prs.one(id, command.prId);
								if (
									!linked ||
									linked.number !== command.number ||
									linked.repo.toLowerCase() !== remote.repo ||
									linked.host !==
										(known.host === "bitbucket.org"
											? "bitbucket"
											: known.host === "gitlab.com"
												? "gitlab"
												: "github")
								)
									return failure(
										"The request changed. Refresh the thread and check its repository.",
									);
							}
							await markReady(url, branch, command.number, credential);
							if (command.prId)
								await this.prs.refreshOne(id, command.prId).catch(() => null);
							return { message: "Marked ready for review." };
						}
						if (command.action === "compare" || command.action === "update") {
							const target =
								command.action === "update" ? command.base : branch;
							const fetched = await fetchBranch(cwd, url, target, credential);
							return command.action === "compare"
								? await compareTips(cwd, sha, fetched)
								: await mergeBase(cwd, branch, sha, target, fetched);
						}
						if (command.action === "restore") {
							const restored = await pushHead(
								cwd,
								url,
								branch,
								sha,
								credential,
								signal,
								true,
								command.upstream,
							);
							return { message: "Restored " + restored + "." };
						}
						// Finding an account waits on its host; the checkout can move meanwhile.
						if (
							command.expectedHead !== undefined &&
							((await tip()) !== sha || (await current()) !== branch)
						)
							return failure(progress + tipChanged);
						await pushHead(cwd, url, branch, sha, credential, signal);
						progress = "Pushed " + branch + ". ";
						if (command.action !== "createPr") return { message: progress };
						if (signal?.aborted) return failure(progress + "This turn ended.");
						progress += "Request not confirmed. ";
						const openedBy = source === "user" ? "user" : "agent";
						const opening = JSON.stringify([
							id,
							destination,
							branch,
							command.base,
						]);
						const pr = await openRequest(
							url,
							{ ...command, draft: prDraft },
							credential,
							signal,
						).catch((e: unknown) => {
							if (e instanceof CreateUnconfirmed)
								this.unlinked.set(opening, null);
							throw e;
						});
						if (pr.created || this.unlinked.get(opening) === null)
							this.unlinked.set(opening, pr.link);
						progress = "Opened " + pr.link + ". Retry to link it. ";
						if (signal?.aborted) return failure(progress + "This turn ended.");
						const linked = await this.prs.linkFromUser(id, pr.link, openedBy, {
							...known,
							openedHere: this.unlinked.get(opening) === pr.link,
						});
						this.unlinked.delete(opening);
						progress = "Linked " + pr.link + ". Retry to add labels. ";
						if (signal?.aborted) return failure(progress + "This turn ended.");
						await pr.applyLabels();
						return {
							message:
								(pr.notice ? "Linked " : "Opened ") +
								pr.link +
								(pr.notice ?? "") +
								// The host opens a branch, not a commit: someone else may have pushed to it.
								(linked.headSha && !linked.stale && linked.headSha !== sha
									? ` Its newest commit there is ${linked.headSha.slice(0, 7)}, not the ${sha.slice(0, 7)} just pushed.`
									: ""),
							url: pr.link,
						};
					} catch (e) {
						if (signal?.aborted) return failure(progress + "This turn ended.");
						if (e instanceof LocalRefusal) throw e;
						if (e instanceof WriteDenied && !progress.startsWith("Linked")) {
							denied =
								account +
								" needs write access. Update the token in Git hosts and retry.";
							if (!excluded.has(credential.key)) {
								excluded.add(credential.key);
								continue;
							}
						}
						return failure(
							progress +
								account +
								": " +
								(e instanceof GitActionError
									? e.message
									: "Could not finish. Check access and retry."),
						);
					}
				}
			});
		} catch (e) {
			return failure(reasonOf(e));
		} finally {
			if (command.action !== "preview") forgetGitState();
			releaseCheckout?.();
			release();
		}
	}
}
