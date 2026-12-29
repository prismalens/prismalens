// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A git host token: a draft's checks, which save nothing, and its save. */
import { Injectable } from "@nestjs/common";
import { codeHostFor, fieldsOf } from "@prismalens/wire/config/code-hosts";
import type { ProbeReport, SourceDraft } from "@prismalens/wire/schemas";
import { normalizeGitHost } from "../../agents/harness/git-credential.js";
import * as clock from "../../host/clock.js";
import { HttpError } from "../../shared/utils/http-error.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import type { HostRepositoryPage } from "../index.js";
import { GitCredentialService } from "./git-credential.service.js";
import { HostRepositoriesService } from "./host-repositories.service.js";
import type { HostToken } from "./host-token.js";
import { IntegrationsService } from "./integrations.service.js";

const GIT_TOKEN_TYPE = "git-host-token";
const GIT_TOKEN_NAME = "Git host token";

/** What a draft saves: its config, the stored credential, and the host it reaches. */
interface Plan {
	host: string;
	connectionConfig: Record<string, string>;
	token: string;
}

@Injectable()
export class SourcesService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly integrations: IntegrationsService,
		private readonly gitCredentials: GitCredentialService,
		private readonly hostRepositories: HostRepositoriesService,
	) {}

	/** `POST /sources/test`: the draft's address and credential only; nothing is saved. */
	async test(draft: SourceDraft): Promise<ProbeReport> {
		return this.testGitToken(draft, planOf(draft));
	}

	/**
	 * `POST /sources/connect`: probe, then save. A failed required probe saves nothing;
	 * `testedAt` is set only when this save's probe passed (#848, OBJ-007).
	 */
	async connect(
		draft: SourceDraft,
	): Promise<{ connectionId: string | null; report: ProbeReport }> {
		const plan = planOf(draft);
		const report: ProbeReport = draft.saveUntested
			? {
					type: GIT_TOKEN_TYPE,
					host: plan.host,
					ok: false,
					probes: [],
					discovered: {},
					untested: true,
				}
			: await this.testGitToken(draft, plan);
		if (!report.ok && !report.untested) return { connectionId: null, report };
		if (draft.replaces) {
			await this.replaceToken(draft.replaces, plan, draft.label);
			// The old token's failure and expiry are not the new one's.
			await this.prisma.connection.update({
				where: { id: draft.replaces },
				data: {
					lastErrorMessage: null,
					lastErrorAt: null,
					tokenExpiresAt: null,
					...(report.ok ? { testedAt: clock.date() } : {}),
				},
			});
			return { connectionId: draft.replaces, report };
		}
		const integrationId = await this.integrationId();
		const connection = await this.integrations.createConnection({
			integrationId,
			label: draft.label ?? plan.host,
			credentials: { token: plan.token },
			connectionConfig: plan.connectionConfig,
		});
		if (report.ok)
			await this.prisma.connection.update({
				where: { id: connection.id },
				data: { testedAt: clock.date() },
			});
		return { connectionId: connection.id, report };
	}

	/**
	 * A draft token's check, needing no saved repository: the first page of the listing Add
	 * project shows, then a read of each saved repository on the host. A token that cannot
	 * list but clones every saved repository still passes.
	 */
	private async testGitToken(
		draft: SourceDraft,
		plan: Plan,
	): Promise<ProbeReport> {
		const { token } = plan;
		const { host: _host, ...fields } = plan.connectionConfig;
		const check = await this.hostRepositories.check(plan.host, token, fields);
		const listed = {
			id: "list",
			capability: `List repositories on ${plan.host}`,
			need: "required" as const,
			why: "Signs in with the token and lists what Add project would show.",
			ok: check.ok,
			detail: check.ok ? seesText(check.page) : check.message,
		};
		if (!check.ok && check.refused)
			return {
				type: GIT_TOKEN_TYPE,
				host: plan.host,
				ok: false,
				probes: [listed],
				discovered: {},
			};
		const draftToken: HostToken = {
			connectionId: draft.replaces ?? "",
			label: draft.label ?? plan.host,
			templateId: GIT_TOKEN_TYPE,
			host: plan.host,
			token,
			fingerprint: this.gitCredentials.fingerprint(plan.host, token),
			status: "ACTIVE",
			tokenExpiresAt: null,
			lastErrorMessage: null,
		};
		const result = await this.integrations.probeHostToken(draftToken);
		const cloned = result.untested
			? []
			: (result.details ?? (result.error ? [result.error] : [])).map(
					(detail, i) => ({
						id: `repository-${i + 1}`,
						capability: "Read a repository on this host",
						need: "required" as const,
						why: "Checks the token against the repositories your services name.",
						ok: detail.startsWith("ok "),
						detail,
					}),
				);
		const ok = check.ok
			? !result.rejected && cloned.every((p) => p.ok)
			: cloned.length > 0 && cloned.every((p) => p.ok);
		return {
			type: GIT_TOKEN_TYPE,
			host: plan.host,
			ok,
			probes: [listed, ...cloned],
			discovered: check.ok
				? { repositories: check.page.repositories.length }
				: {},
		};
	}

	/** Replace a saved git host token's secret and fields in place; its pins stay. */
	private async replaceToken(
		connectionId: string,
		plan: Plan,
		label?: string,
	): Promise<void> {
		const saved = await this.gitCredentials.tokenFor(
			`https://${plan.host}/_/_`,
			connectionId,
		);
		if (!saved)
			throw new HttpError(
				400,
				`Only a ${plan.host} token can be replaced here`,
			);
		// A legacy github-token row keeps its template, so its token goes where that template reads it.
		const legacy = saved.templateId !== GIT_TOKEN_TYPE;
		await this.integrations.updateConnection(connectionId, {
			credentials: legacy
				? {
						apiKey: plan.token,
						baseUrl: githubApiBase(plan.host),
					}
				: { token: plan.token },
			...(legacy ? {} : { connectionConfig: plan.connectionConfig }),
			status: "ACTIVE",
		});
		if (label && label !== saved.label)
			await this.prisma.connection.update({
				where: { id: connectionId },
				data: { label },
			});
	}

	/** The one integration every git host token is kept under, made on first use. */
	private async integrationId(): Promise<string> {
		const existing = await this.prisma.integration.findFirst({
			where: { templateId: GIT_TOKEN_TYPE },
			orderBy: { createdAt: "asc" },
			select: { id: true },
		});
		if (existing) return existing.id;
		const created = await this.integrations.createIntegration({
			templateId: GIT_TOKEN_TYPE,
			label: GIT_TOKEN_NAME,
		});
		return created.id;
	}
}

function planOf(draft: SourceDraft): Plan {
	const host = normalizeGitHost(draft.url);
	if (!host) throw new HttpError(400, "The address names no git host");
	const declared = fieldsOf(codeHostFor(host)).filter((f) => !f.secret);
	const fields = Object.fromEntries(
		declared.flatMap((f) => {
			const v = draft.fields?.[f.name]?.trim();
			return v ? [[f.name, v]] : [];
		}),
	);
	return {
		host,
		connectionConfig: { ...fields, host },
		token: draft.credential.token,
	};
}

/** What a passing listing reads as: how many repositories, and a few by name. */
function seesText(page: HostRepositoryPage): string {
	const n = page.repositories.length;
	if (n === 0)
		return "Signed in, but the token sees no repositories. Check which repositories it can read.";
	const names = page.repositories.slice(0, 3).map((r) => r.fullName);
	const count = `${n}${page.hasMore ? "+" : ""} ${n === 1 && !page.hasMore ? "repository" : "repositories"}`;
	return `Signed in. Sees ${count}, such as ${names.join(", ")}.`;
}

/** The API base a legacy github-token row stores for its host. */
function githubApiBase(host: string): string {
	return host === "github.com"
		? "https://api.github.com"
		: `https://${host}/api/v3`;
}
