// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Logger } from "@nestjs/common";
import { ORPCError } from "@orpc/nest";
import type {
	IssueLink,
	IssueLinkProblem,
	ThreadIssues,
} from "@prismalens/contracts";
import {
	IssueLinkProblemSchema,
	IssueLinkReasonSchema,
	IssueLinkStateSchema,
} from "@prismalens/contracts";
import type { IssueLink as IssueLinkRow } from "@prismalens/database";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { TooManyRedirects } from "../integrations/source-request.js";
import { type IssueUrl, parseIssueUrl, readIssue } from "./issue-host.js";
import { type EtagCache, HostReadError } from "./pr-hosts.js";
import { trustedRemote } from "./pr-url.js";
import {
	PR_CACHE_MS,
	PullRequestsService,
	type Remote,
} from "./pull-requests.service.js";
import { readThreadContextSettings } from "./thread-context-settings.js";
import { workApiBase } from "./work-items.js";

/** Hosts limit how many requests may run at once, so a long list is read a few at a time. */
const AT_ONCE = 6;

type Requests = Map<string, Promise<AuthenticatedRequestFn>>;

/**
 * Issues linked to a thread: stored once per thread and address, and read from GitHub or GitLab
 * only while someone looks, with the credential their repository clones with.
 */
@Injectable()
export class IssueLinksService {
	private readonly logger = new Logger(IssueLinksService.name);
	/** When a row's host last failed to answer: it rests as long as a good read (see PullRequestsService). */
	private readonly failedAt = new Map<string, number>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly pulls: PullRequestsService,
	) {}

	async list(
		investigationId: string,
		opts: { force?: boolean } = {},
	): Promise<ThreadIssues> {
		await this.requireThread(investigationId);
		const { prStatus } = await readThreadContextSettings(this.prisma);
		let rows = await this.rows(investigationId);
		if (prStatus && rows.length) {
			await this.refresh(rows, opts.force ?? false);
			rows = await this.rows(investigationId);
		}
		return {
			issues: rows.map((r) => this.view(r)),
			statusEnabled: prStatus,
		};
	}

	/** An address the user pasted: refused unless it is an issue on a configured repository. */
	async link(investigationId: string, raw: string): Promise<IssueLink> {
		await this.requireThread(investigationId);
		const at = parseIssueUrl(raw);
		if (!at)
			throw new ORPCError("BAD_REQUEST", {
				message: "That is not a GitHub or GitLab issue URL.",
			});
		const remote = trustedRemote(at, await this.pulls.remotes());
		if (!remote)
			throw new ORPCError("BAD_REQUEST", {
				message:
					"That issue is not on a repository PrismaLens knows. Add the repository first.",
			});
		const where = {
			investigationId_url: { investigationId, url: at.url },
		};
		const known = await this.prisma.issueLink.findUnique({ where });
		// The link is stored either way; only "Follow pull requests" lets it reach the host.
		const { prStatus } = await readThreadContextSettings(this.prisma);
		const read = prStatus ? await this.read(at, remote, known) : null;
		if (read?.pull)
			throw new ORPCError("BAD_REQUEST", {
				message: `#${at.number} is a pull request. Link its pull request URL instead.`,
			});
		const data = read?.data ?? {};
		const row = await this.prisma.issueLink.upsert({
			where,
			create: {
				investigationId,
				repositoryId: remote.repositoryId,
				host: at.kind,
				repo: at.repo,
				url: at.url,
				number: at.number,
				source: "user",
				...data,
			},
			update: data,
		});
		this.note(row.id, read?.failed ?? false);
		return this.view(row);
	}

	async unlink(investigationId: string, issueId: string): Promise<boolean> {
		const { count } = await this.prisma.issueLink.deleteMany({
			where: { id: issueId, investigationId },
		});
		this.failedAt.delete(issueId);
		return count > 0;
	}

	private rows(investigationId: string): Promise<IssueLinkRow[]> {
		return this.prisma.issueLink.findMany({
			where: { investigationId },
			orderBy: { createdAt: "asc" },
		});
	}

	private async refresh(rows: IssueLinkRow[], force: boolean): Promise<void> {
		const now = clock.now();
		const recent = (at: number | undefined) =>
			at !== undefined && now - at < PR_CACHE_MS;
		const due = rows.filter(
			(r) =>
				force ||
				!(recent(r.fetchedAt?.getTime()) || recent(this.failedAt.get(r.id))),
		);
		if (!due.length) return;
		const remotes = await this.pulls.remotes();
		// One credential per repository: resolving it starts git.
		const requests: Requests = new Map();
		for (let i = 0; i < due.length; i += AT_ONCE)
			await Promise.all(
				due.slice(i, i + AT_ONCE).map(async (row) => {
					const at = parseIssueUrl(row.url);
					const remote = at && trustedRemote(at, remotes);
					if (!remote) return;
					const read = await this.read(at, remote, row, requests);
					this.note(row.id, read.failed);
					// Not `update`: the row may have been unlinked while its host answered.
					if (read.data)
						await this.prisma.issueLink.updateMany({
							where: { id: row.id, investigationId: row.investigationId },
							data: read.data,
						});
				}),
			);
	}

	/** What the host says now, as columns; without `data` the row keeps what it had. */
	private async read(
		at: IssueUrl,
		remote: Remote,
		row: Pick<IssueLinkRow, "etag"> | null,
		requests: Requests = new Map(),
	) {
		const cache = (safeParseJsonObject(row?.etag ?? null) ?? {}) as EtagCache;
		try {
			const base = workApiBase(remote.host, at.kind);
			const asked =
				requests.get(remote.repositoryId + at.repo) ??
				this.pulls.requestFn(base, remote);
			requests.set(remote.repositoryId + at.repo, asked);
			const issue = await readIssue(await asked, at, cache);
			return {
				failed: false,
				pull: issue.pull,
				data: {
					title: issue.title,
					state: issue.state,
					stateReason: issue.reason,
					problem: null,
					etag: JSON.stringify(cache),
					fetchedAt: clock.date(),
				},
			};
		} catch (e) {
			const problem = await this.problemOf(e, remote);
			if (problem)
				return {
					failed: false,
					pull: false,
					data: { problem, fetchedAt: clock.date() },
				};
			this.logger.warn(
				`Could not read ${at.host} ${at.repo}#${at.number}: ${e instanceof Error ? e.message : String(e)}`,
			);
			return { failed: true, pull: false, data: null };
		}
	}

	/** What a refusal says about the issue itself; null when the host only failed to answer. */
	private async problemOf(
		e: unknown,
		remote: Remote,
	): Promise<IssueLinkProblem | null> {
		if (e instanceof TooManyRedirects) return "moved";
		if (!(e instanceof HostReadError) || e.retryAt) return null;
		if (e.status === 401 || e.status === 403) return "signin";
		if (e.status === 410) return "gone";
		// Both hosts answer 404 for a private issue the request may not read.
		if (e.status === 404)
			return (await this.pulls.signedIn(remote).catch(() => true))
				? "gone"
				: "signin";
		return null;
	}

	private note(id: string, failed: boolean): void {
		if (failed) this.failedAt.set(id, clock.now());
		else this.failedAt.delete(id);
	}

	private async requireThread(id: string): Promise<void> {
		const run = await this.prisma.investigation.findUnique({
			where: { id },
			select: { id: true },
		});
		if (!run) throw new ORPCError("NOT_FOUND", { message: "Thread not found" });
	}

	private view(row: IssueLinkRow): IssueLink {
		return {
			id: row.id,
			url: row.url,
			host: row.host === "gitlab" ? "gitlab" : "github",
			...(row.repositoryId ? { repositoryId: row.repositoryId } : {}),
			repo: row.repo,
			number: row.number,
			title: row.title,
			state: IssueLinkStateSchema.safeParse(row.state).data ?? "unknown",
			stateReason:
				IssueLinkReasonSchema.safeParse(row.stateReason).data ?? null,
			problem: IssueLinkProblemSchema.safeParse(row.problem).data ?? null,
			stale: this.failedAt.has(row.id),
			source: row.source === "agent" ? "agent" : "user",
			fetchedAt: row.fetchedAt?.toISOString() ?? null,
		};
	}
}
