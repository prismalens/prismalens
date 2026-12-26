// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One payload per kind of thread for the right panel (#1024 decision 1). Reads
 * only what PrismaLens stored and the run's own workspace; it never calls a git host.
 */
import { access } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import { unblockedBranch } from "@prismalens/agent-host";
import type { RunWorkspace, ThreadContext } from "@prismalens/contracts";
import {
	AgentPlanSchema,
	HelperPlaceSchema,
	RecurrenceSchema,
	RunUsageSchema,
	RunWorkspaceSchema,
	SessionOpeningSchema,
} from "@prismalens/contracts";
import { repoPath, urlHost } from "../../core/harness/git-credential.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	spawnGit,
} from "../../core/harness/git-spawn.js";
import {
	ownBranch,
	projectSlug,
	settingsFor,
} from "../../core/harness/run-worktree.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { originOf, supported } from "../integrations/git-access.js";
import { newsOf, workspaceGitState } from "../investigations/git-state.js";
import { shownWorkspace } from "../investigations/investigations.controller.js";
import { gitDirOf, workspaceBranches } from "../investigations/remote-heads.js";
import { runScope, threadSubject } from "../investigations/run-scope.js";
import {
	baseEnv,
	readWorktreeChanges,
} from "../investigations/worktree-changes.js";
import {
	detectScripts,
	storedScripts,
} from "../repositories/project-scripts.js";
import { shownFullName } from "../repositories/serialize-repository.js";
import { RunWorkspacesService } from "../run-workspaces/run-workspaces.service.js";
import { addTurn, emptyBucket, readTurnUsage } from "../usage/usage.js";
import { HeadWatch } from "./head-watch.js";
import { destinationOf, remoteOf } from "./pr-url.js";
import { PullRequestsService } from "./pull-requests.service.js";

/** Layouts whose kept worktree is the thread's own copy; a folder or in-place run has nothing to undo. */
const UNDO_LAYOUTS: ReadonlySet<string> = new Set([
	"single",
	"multi",
	"unmapped",
]);
/** The changes read gives up after this; the panel then shows no counts. */
const CHANGES_DEADLINE_MS = 5_000;
/** Layouts whose worktree is the thread's own, made from the project's folder or a clone. */
const OWN_LAYOUTS: ReadonlySet<string> = new Set(["single", "multi"]);

const probe = async (dir: string, args: string[]): Promise<string | null> => {
	try {
		const { stdout } = await spawnGit(
			["-C", dir, "-c", "core.fsmonitor=false", ...args],
			{ timeoutMs: GIT_PROBE_TIMEOUT_MS, env: baseEnv() },
		);
		return stdout.trim();
	} catch {
		return null;
	}
};

/** Whether a folder is off the disk; one that can't be read for another reason still counts as there. */
const isGone = (dir: string): Promise<boolean> =>
	access(dir).then(
		() => false,
		(e: NodeJS.ErrnoException) => e.code === "ENOENT" || e.code === "ENOTDIR",
	);

/** PR A's strict ref charset (#1176 §4 safeRef): nothing a shell or git reads specially. */
const SAFE_REF =
	/^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/**
 * The branch a detached worktree is offered: the thread's title as a short slug and six
 * characters of its id, at most 50 long, checked by git before it goes into a command.
 */
export async function newBranchName(
	dir: string,
	runId: string,
	title: string | null,
	prefix = "",
): Promise<string | null> {
	const id = runId
		.replace(/[^a-z0-9]/gi, "")
		.slice(0, 6)
		.toLowerCase();
	const words = projectSlug(title ?? "");
	const slug =
		words.length <= 32
			? words
			: words.slice(0, Math.max(0, words.lastIndexOf("-", 32)));
	const name = await unblockedBranch(
		ownBranch(`${slug || "thread"}-${id}`, prefix),
		async (ref) => (await probe(dir, ["show-ref", "--verify", ref])) !== null,
	);
	if (!SAFE_REF.test(name) || name.endsWith(".lock")) return null;
	const ok = await probe(dir, ["check-ref-format", "--branch", name]);
	return ok === name ? name : null;
}

/**
 * A worktree's live tip, whether it is on no branch, and whether a branch made there can be
 * pushed: a worktree (not a clone, whose origin is a mirror) with one push URL, the project's (#1176 F2).
 */
export async function worktreeTip(
	dir: string,
	own: boolean,
): Promise<{
	tip?: string;
	detached?: boolean;
	pushable?: boolean;
}> {
	const [tip, ref] = await Promise.all([
		probe(dir, ["rev-parse", "--verify", "-q", "HEAD"]),
		probe(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
	]);
	if (!tip) return {};
	// `--abbrev-ref` prints HEAD on no branch; a failed or timed-out probe leaves it unknown.
	const out: { tip: string; detached?: boolean } =
		ref === null ? { tip } : { tip, detached: ref === "HEAD" };
	if (!own) return out;
	const gitDir = await gitDirOf(dir);
	if (!gitDir || gitDir === join(dir, ".git"))
		return { ...out, pushable: false };
	const [push, fetch] = await Promise.all([
		probe(dir, ["remote", "get-url", "--push", "--all", "origin"]),
		probe(dir, ["remote", "get-url", "origin"]),
	]);
	const urls = push?.split(/\r?\n/).filter(Boolean) ?? [];
	const a = urls.length === 1 && urls[0] ? remoteOf("", urls[0]) : null;
	const b = fetch ? remoteOf("", fetch) : null;
	return {
		...out,
		pushable: !!a && !!b && destinationOf(a) === destinationOf(b),
	};
}

export function osName(
	platform: NodeJS.Platform = process.platform,
): ThreadContext["machine"]["os"] {
	return platform === "win32"
		? "windows"
		: platform === "darwin"
			? "macos"
			: platform === "linux"
				? "linux"
				: "other";
}

function parseJson(text: string | null): unknown {
	if (!text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

@Injectable()
export class ThreadContextService implements OnModuleDestroy {
	private readonly heads = new HeadWatch((id) =>
		liveChanges.noteNow("threads", id),
	);

	constructor(
		private readonly prisma: PrismaService,
		private readonly pullRequests: PullRequestsService,
		private readonly workspaces: RunWorkspacesService,
	) {}

	onModuleDestroy(): void {
		this.heads.stop();
	}

	async inboundOriginal(id: string, messageId: string) {
		const message = await this.prisma.threadMessage.findFirst({
			where: { id: messageId, toId: id },
			select: { text: true },
		});
		if (message) return message;
		const wake = await this.prisma.threadWake.findFirst({
			where: {
				id: messageId,
				investigationId: id,
				kind: { in: ["agent", "pr_watch", "pr_status", "cron"] },
			},
			select: { payload: true, reason: true },
		});
		const summary = safeParseJsonObject(wake?.payload ?? null)?.summary;
		return {
			text: typeof summary === "string" ? summary : (wake?.reason ?? null),
		};
	}

	async context(id: string, isHost: boolean): Promise<ThreadContext> {
		const run = await this.prisma.investigation.findUnique({
			where: { id },
			include: {
				repository: true,
			},
		});
		if (!run) throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
		const ws =
			RunWorkspaceSchema.safeParse(safeParseJsonObject(run.workspace)).data ??
			null;
		await this.heads.follow(
			run.id,
			ws && ws.layout !== "folder" && ws.layout !== "unmapped"
				? ws.repos.map((r) => r.dir)
				: [],
		);
		// Side by side: one after another, their git calls hold a moved branch off the page for seconds.
		const [pullRequests, workspace, git, lineage, usage, session, harness] =
			await Promise.all([
				this.pullRequests.stored(run.id),
				this.workspace(run.id, ws, run.title, run.repositoryId),
				workspaceGitState(ws),
				this.lineage(run),
				this.usage(run.id, run.usage),
				this.session(run.id),
				run.harness ?? this.askedAgent(run.id),
			]);
		const base = {
			threadId: run.id,
			title: run.title,
			// The controller passes isOwner(request) as isHost: the host is the owner's computer.
			machine: { hostName: hostname(), os: osName(), isHost, isOwner: isHost },
			agent: { harness, model: run.model, effort: run.effort },
			workspace,
			git: newsOf(git, pullRequests),
			lineage,
			plan: AgentPlanSchema.safeParse(parseJson(run.agentPlan)).data ?? null,
			pullRequests,
			usage,
			session,
			ownPrIds: await this.pullRequests
				.ownPrIds(run.id, pullRequests)
				.catch(() => []),
		};
		const kind = threadSubject(run);
		if (kind === "schedule" && run.scheduleId) {
			const s = await this.prisma.schedule.findUnique({
				where: { id: run.scheduleId },
			});
			const last = await this.prisma.investigation.findMany({
				where: { scheduleId: run.scheduleId },
				orderBy: { createdAt: "desc" },
				take: 5,
				select: { id: true, status: true, createdAt: true },
			});
			return {
				kind,
				...base,
				schedule: {
					id: run.scheduleId,
					name: s?.name ?? "Deleted schedule",
					recurrence:
						RecurrenceSchema.safeParse(parseJson(s?.recurrence ?? null)).data ??
						null,
					nextRunAt: s?.enabled ? (s.nextRunAt?.toISOString() ?? null) : null,
					lastRuns: last.map((r) => ({
						id: r.id,
						status: r.status,
						at: r.createdAt.toISOString(),
					})),
				},
			};
		}
		if (kind === "project" && run.repository) {
			const repo = run.repository;
			const folder =
				ws?.cwd ?? (repo.sourceKind === "folder" ? repo.url : null);
			return {
				kind,
				...base,
				project: { id: repo.id, name: shownFullName(repo) },
				scripts: [
					...storedScripts(repo.metadata),
					...(folder ? await detectScripts(folder) : []),
				],
			};
		}
		return {
			kind: "none",
			...base,
			helperPlace: HelperPlaceSchema.safeParse(run.helperPlace).data ?? null,
		};
	}

	private async workspace(
		runId: string,
		raw: RunWorkspace | null,
		title: string | null,
		ownerId: string | null,
	): Promise<ThreadContext["workspace"]> {
		const ws = shownWorkspace(raw);
		if (!ws || !raw) return null;
		const own = OWN_LAYOUTS.has(ws.layout);
		const inGit = ws.layout !== "folder" && ws.layout !== "unmapped";
		const [
			suggestedBranch,
			dirty,
			missing,
			remotes,
			tips,
			branches,
			changes,
			kept,
		] = await Promise.all([
			own && raw.repos[0]
				? newBranchName(
						raw.repos[0].dir,
						runId,
						title,
						settingsFor(ownerId).branchPrefix,
					)
				: null,
			Promise.all(
				raw.repos.map((r) =>
					inGit
						? probe(r.dir, [
								"--no-optional-locks",
								"status",
								"--porcelain",
								"-z",
							])
						: null,
				),
			),
			Promise.all(raw.repos.map((r) => isGone(r.dir))),
			Promise.all(
				raw.repos.map((r) =>
					r.sourceKind === "url" ? r.url : originOf(r.dir).catch(() => ""),
				),
			),
			Promise.all(
				raw.repos.map((r) =>
					inGit ? worktreeTip(r.dir, own || ws.layout === "in_place") : {},
				),
			),
			workspaceBranches(raw),
			// Counts only: no patch, so the diff's read and this one share a kept result.
			readWorktreeChanges(raw, {
				deadlineMs: CHANGES_DEADLINE_MS,
				patch: "none",
			}).catch(() => null),
			UNDO_LAYOUTS.has(ws.layout)
				? this.workspaces.listForRun(runId).catch(() => [])
				: [],
		]);
		const hosts = remotes.map((url) => {
			if (urlHost(url) === "bitbucket.org") return "bitbucket" as const;
			const cli = supported(url);
			return cli === "gh"
				? ("github" as const)
				: cli === "glab"
					? ("gitlab" as const)
					: url
						? ("other" as const)
						: null;
		});
		return {
			layout: ws.layout,
			cwd: ws.cwd,
			repos: ws.repos.map((r, i) => {
				const c = changes?.repos[i];
				const ok = c?.state === "ok" ? c : null;
				const tip: Awaited<ReturnType<typeof worktreeTip>> = tips[i] ?? {};
				return {
					name: r.name,
					branch: branches[i] ?? null,
					gitHost: hosts[i],
					gitRepo:
						hosts[i] === "github" ||
						hosts[i] === "gitlab" ||
						hosts[i] === "bitbucket"
							? repoPath(remotes[i] ?? "")
							: undefined,
					dirty: dirty[i] == null ? undefined : !!dirty[i],
					...(missing[i] ? { missing: true } : {}),
					head: r.head,
					...(r.from ? { from: r.from } : {}),
					additions: ok ? ok.additions : null,
					deletions: ok ? ok.deletions : null,
					ahead: ok?.sync?.ahead ?? null,
					behind: ok?.sync?.behind ?? null,
					...tip,
				};
			}),
			kept: kept.map((k) => ({ dir: k.dir })),
			...(suggestedBranch ? { suggestedBranch } : {}),
		};
	}

	/** The runs of the thread's unit: a schedule's, else the thread alone. */
	private async lineage(run: {
		id: string;
		scheduleId: string | null;
		repositoryId: string | null;
	}): Promise<ThreadContext["lineage"]> {
		const rows = await this.prisma.investigation.findMany({
			where: runScope(run),
			orderBy: { createdAt: "asc" },
			take: 50,
			select: {
				id: true,
				kind: true,
				harness: true,
				model: true,
				status: true,
				lastTurnOutcome: true,
				endReason: true,
				createdAt: true,
			},
		});
		return rows.map((r) => ({
			id: r.id,
			kind: "chat" as const,
			harness: r.harness,
			model: r.model,
			status: r.status,
			outcome: r.lastTurnOutcome ?? r.endReason,
			at: r.createdAt.toISOString(),
		}));
	}

	/** From stored rows only: the last usage_update and every turn_usage (#1176 D10). */
	/** The agent a thread was started with, until its session says which one runs. */
	private async askedAgent(id: string): Promise<string | null> {
		const job = await this.prisma.job.findUnique({
			where: { investigationId: id },
			select: { payload: true },
		});
		const harness = safeParseJsonObject(job?.payload ?? null)?.harness;
		return typeof harness === "string" ? harness : null;
	}

	private async usage(
		id: string,
		raw: string | null,
	): Promise<ThreadContext["usage"]> {
		const rows = await this.prisma.investigationEvent.findMany({
			where: {
				foldedBy: null,
				investigationId: id,
				event: { contains: '"kind":"turn_usage"' },
			},
			select: { event: true },
		});
		const tokens = emptyBucket().tokens;
		const costs = new Map<string, number>();
		let turns = 0;
		let unpricedTurns = 0;
		for (const r of rows) {
			const usage = readTurnUsage(r.event);
			if (!usage) continue;
			const bucket = { ...emptyBucket(), tokens };
			addTurn(bucket, usage);
			turns += 1;
			if (usage.cost)
				costs.set(
					usage.cost.currency,
					(costs.get(usage.cost.currency) ?? 0) + usage.cost.amount,
				);
			else unpricedTurns += 1;
		}
		return {
			context: RunUsageSchema.safeParse(parseJson(raw)).data ?? null,
			turns,
			tokens,
			costs: [...costs].slice(0, 10).map(([currency, amount]) => ({
				amount,
				currency,
			})),
			unpricedTurns,
		};
	}

	/** The newest `session_opened`, by seq; null when the thread recorded none (#1176 D11). */
	private async session(id: string): Promise<ThreadContext["session"]> {
		const row = await this.prisma.investigationEvent.findFirst({
			where: {
				foldedBy: null,
				investigationId: id,
				event: { contains: '"kind":"session_opened"' },
			},
			orderBy: { seq: "desc" },
			select: { event: true },
		});
		return row
			? (SessionOpeningSchema.safeParse(parseJson(row.event)).data ?? null)
			: null;
	}
}
