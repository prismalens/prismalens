// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	BadRequestException,
	Injectable,
	NotFoundException,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import {
	GIT_HOST_RULE,
	GitCredential,
	normalizeGitHost,
	repoPath,
	shownRepoName,
	urlHost,
} from "../../agents/harness/git-credential.js";
import {
	diagnoseGitFailure,
	type GitErrorKind,
	gitErrorKind,
	gitErrorSentence,
} from "../../agents/harness/git-failure.js";
import {
	effectiveGitUrl,
	GIT_LS_REMOTE_TIMEOUT_MS,
	GitSpawnError,
	outsideRepository,
	remoteGitEnv,
	spawnGit,
} from "../../agents/harness/git-spawn.js";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import {
	integrationKindFor,
	TelemetryService,
} from "../../host/telemetry/telemetry.service.js";
import type { Connection, Integration } from "../../store/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import {
	type AuthenticatedRequestFn,
	AuthManager,
	type AuthManagerDeps,
	type AuthTemplate,
	getAllTemplates,
	getTemplate,
	isLegacyTemplateId,
} from "../index.js";
import { CredentialsService } from "./crypto/credentials.service.js";
import type {
	CreateConnectionDto,
	CreateIntegrationDto,
} from "./dto/create-connection.dto.js";
import type {
	UpdateConnectionDto,
	UpdateIntegrationDto,
} from "./dto/update-connection.dto.js";
import { type HostToken, pickOf, readHostToken } from "./host-token.js";
import { errorMarker } from "./source-query.js";

export interface ConnectionWithIntegration extends Connection {
	integration: Integration;
}

export interface TestConnectionResult {
	success: boolean;
	error?: string;
	details?: string[];
	untested?: boolean;
	/** The host refused the token itself, so the row reads "rejected", not "error" (#831 w6-9). */
	rejected?: boolean;
	/** The code a git token's failure is stored as; not part of the API answer (#848). */
	errorKind?: GitErrorKind;
}

/** The status a failed git host token lands in: a refused token reads "rejected". */
function failedTokenStatus(code: string): string {
	if (code === "token-expired") return "TOKEN_EXPIRED";
	return code === "token-rejected" ? "CREDENTIALS_INVALID" : "ERROR";
}

/** Repositories a git host token's Test tries, and how many at once (a proxied request must not outlive them). */
const TEST_REPO_LIMIT = 10;
const TEST_CONCURRENCY = 3;

const EXPIRY_HEADER = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2}) UTC$/;

/** GitHub's `github-authentication-token-expiration` header, e.g. `2026-10-17 09:30:00 UTC`; null when absent or another shape. */
export function parseTokenExpiration(raw: string | null): Date | null {
	const m = raw ? EXPIRY_HEADER.exec(raw.trim()) : null;
	if (!m) return null;
	const at = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`);
	return Number.isNaN(at.getTime()) ? null : at;
}

/** `host` of a git host token form, normalised; the API stores `host[:port]` only. */
function normalizedConfig(
	templateId: string,
	config: Record<string, string> | undefined,
): Record<string, string> | undefined {
	if (templateId !== "git-host-token" || !config) return config;
	const host = normalizeGitHost(config.host ?? "");
	if (!host) throw new BadRequestException(GIT_HOST_RULE);
	return { ...config, host };
}

@Injectable()
export class IntegrationsService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(IntegrationsService.name);
	private authManager!: AuthManager;
	private authManagerInitialized = false;

	constructor(
		private readonly prisma: PrismaService,
		private readonly credentialsService: CredentialsService,
		private readonly telemetry: TelemetryService,
	) {}

	onModuleInit(): void {
		this.initAuthManager();
	}

	/** A provider that replaced a refresh token refuses the old one, so the new one is stored before the database closes. */
	async onModuleDestroy(): Promise<void> {
		await this.authManager.stop();
	}

	private initAuthManager(): void {
		if (this.authManagerInitialized) return;
		const vault = this.credentialsService.getVault();

		const deps: AuthManagerDeps = {
			getConnection: async (connectionId: string) => {
				const conn = await this.prisma.connection.findUnique({
					where: { id: connectionId },
					include: { integration: true },
				});
				if (!conn) return null;
				return {
					id: conn.id,
					integrationId: conn.integrationId,
					credentialsEnc: Buffer.from(conn.credentialsEnc),
					tokenExpiresAt: conn.tokenExpiresAt,
				};
			},
			getTemplate: async (integrationId: string) => {
				const integration = await this.prisma.integration.findUnique({
					where: { id: integrationId },
				});
				if (!integration) return null;
				const template = getTemplate(integration.templateId);
				if (!template) return null;
				const clientId = integration.clientIdEnc
					? vault.decrypt(Buffer.from(integration.clientIdEnc))
					: "";
				const clientSecret = integration.clientSecretEnc
					? vault.decrypt(Buffer.from(integration.clientSecretEnc))
					: "";
				return { template, clientId, clientSecret };
			},
			updateConnectionTokens: async (connectionId, data) => {
				await this.prisma.connection.update({
					where: { id: connectionId },
					data: {
						credentialsEnc: new Uint8Array(
							data.credentialsEnc,
						) as Uint8Array<ArrayBuffer>,
						tokenExpiresAt: data.tokenExpiresAt,
						lastRefreshedAt: data.lastRefreshedAt,
						status: data.status,
						consecutiveErrors: data.consecutiveErrors,
					},
				});
			},
			markConnectionError: async (connectionId, error, status) => {
				await this.prisma.connection.update({
					where: { id: connectionId },
					data: {
						status,
						lastErrorMessage: error,
						lastErrorAt: clock.date(),
						consecutiveErrors: { increment: 1 },
					},
				});
			},
			getTemplateForConnection: async (connectionId: string) => {
				const conn = await this.prisma.connection.findUnique({
					where: { id: connectionId },
					include: { integration: true },
				});
				if (!conn) return null;
				return getTemplate(conn.integration.templateId) ?? null;
			},
			getConnectionCredentials: async (connectionId: string) => {
				const conn = await this.prisma.connection.findUnique({
					where: { id: connectionId },
				});
				if (!conn) return null;
				return this.credentialsService.decrypt<Record<string, unknown>>(
					Buffer.from(conn.credentialsEnc),
				);
			},
		};

		this.authManager = new AuthManager(vault, deps);
		this.authManagerInitialized = true;
	}

	private getAuthManager(): AuthManager {
		return this.authManager;
	}

	/**
	 * Create a bound authenticated request function for a connection.
	 * This replaces raw accessToken passing — the git provider calls
	 * request(method, path) and AuthManager handles auth headers + token refresh.
	 */
	public createRequestFn(connectionId: string): AuthenticatedRequestFn {
		const authManager = this.getAuthManager();
		return (method, path, opts) =>
			authManager.request(connectionId, method, path, opts);
	}

	// =========================================================================
	// TEMPLATES (from @prismalens/integrations package)
	// =========================================================================

	findAllTemplates(): AuthTemplate[] {
		return getAllTemplates();
	}

	findTemplateById(id: string): AuthTemplate | undefined {
		return getTemplate(id);
	}

	// =========================================================================
	// INTEGRATIONS (OAuth client creds / provider instances)
	// =========================================================================

	async createIntegration(dto: CreateIntegrationDto): Promise<Integration> {
		const template = getTemplate(dto.templateId);
		if (!template) {
			throw new NotFoundException(`Template '${dto.templateId}' not found`);
		}

		const clientIdEnc = dto.clientId
			? this.credentialsService.encrypt(dto.clientId)
			: null;
		const clientSecretEnc = dto.clientSecret
			? this.credentialsService.encrypt(dto.clientSecret)
			: null;

		// For api_key/basic templates: only one integration per template allowed
		// (multiple connections go under the single integration)
		if (template.authMode === "api_key" || template.authMode === "basic") {
			const existingForTemplate = await this.prisma.integration.findFirst({
				where: { templateId: dto.templateId },
			});
			if (existingForTemplate) {
				throw new BadRequestException(
					`A ${template.name} integration already exists. Add connections to it instead.`,
				);
			}
		}

		// Enforce unique label per template
		const existingLabel = await this.prisma.integration.findFirst({
			where: { templateId: dto.templateId, label: dto.label },
		});
		if (existingLabel) {
			throw new BadRequestException(
				`An integration named "${dto.label}" already exists for this provider`,
			);
		}

		return this.prisma.integration.create({
			data: {
				templateId: dto.templateId,
				templateVersion: template.version,
				label: dto.label,
				clientIdEnc,
				clientSecretEnc,
				scopes: JSON.stringify(dto.scopes ?? template.oauth2?.scopes ?? []),
				callbackUrl: dto.callbackUrl,
			},
		});
	}

	async findAllIntegrations(options?: {
		templateId?: string;
	}): Promise<Integration[]> {
		return this.prisma.integration.findMany({
			where: {
				...(options?.templateId && { templateId: options.templateId }),
				enabled: true,
			},
			orderBy: { createdAt: "desc" },
		});
	}

	async findIntegrationById(id: string): Promise<Integration | null> {
		return this.prisma.integration.findUnique({ where: { id } });
	}

	async updateIntegration(
		id: string,
		dto: UpdateIntegrationDto,
	): Promise<Integration | null> {
		const existing = await this.findIntegrationById(id);
		if (!existing) return null;

		const updateData: Record<string, unknown> = {};

		if (dto.label !== undefined) updateData.label = dto.label;
		if (dto.scopes !== undefined)
			updateData.scopes = JSON.stringify(dto.scopes);
		if (dto.callbackUrl !== undefined) updateData.callbackUrl = dto.callbackUrl;
		if (dto.enabled !== undefined) updateData.enabled = dto.enabled;
		if (dto.clientId !== undefined) {
			updateData.clientIdEnc = this.credentialsService.encrypt(dto.clientId);
		}
		if (dto.clientSecret !== undefined) {
			updateData.clientSecretEnc = this.credentialsService.encrypt(
				dto.clientSecret,
			);
		}

		return this.prisma.integration.update({
			where: { id },
			data: updateData,
		});
	}

	async deleteIntegration(id: string): Promise<boolean> {
		try {
			await this.prisma.$transaction(async (tx) => {
				const connections = await tx.connection.findMany({
					where: { integrationId: id },
					select: { id: true },
				});
				await releaseRepositories(
					tx,
					connections.map((c) => c.id),
				);
				await tx.integration.delete({ where: { id } });
			});
			return true;
		} catch {
			return false;
		}
	}

	getClientCredentials(integration: Integration): {
		clientId: string;
		clientSecret: string;
	} {
		const vault = this.credentialsService.getVault();
		if (!integration.clientIdEnc || !integration.clientSecretEnc) {
			throw new BadRequestException(
				"Integration does not have OAuth credentials configured",
			);
		}
		return {
			clientId: vault.decrypt(Buffer.from(integration.clientIdEnc)),
			clientSecret: vault.decrypt(Buffer.from(integration.clientSecretEnc)),
		};
	}

	// =========================================================================
	// CONNECTIONS (user tokens / API keys)
	// =========================================================================

	async createConnection(dto: CreateConnectionDto): Promise<Connection> {
		const integration = await this.findIntegrationById(dto.integrationId);
		if (!integration) {
			throw new NotFoundException("Integration not found");
		}

		// Enforce unique label per integration
		const existing = await this.prisma.connection.findFirst({
			where: { integrationId: dto.integrationId, label: dto.label },
		});
		if (existing) {
			throw new BadRequestException(
				`A connection named "${dto.label}" already exists for this integration`,
			);
		}

		const connectionConfig = normalizedConfig(
			integration.templateId,
			dto.connectionConfig,
		);
		const connection = await this.prisma.connection.create({
			data: {
				integrationId: dto.integrationId,
				label: dto.label,
				credentialsEnc: this.credentialsService.encrypt(dto.credentials),
				connectionConfigEnc: connectionConfig
					? this.credentialsService.encrypt(connectionConfig)
					: null,
				status: "ACTIVE",
			},
		});
		// The vendor only. Not the label, the template id, or anything encrypted.
		await this.telemetry.capture("integration_configured", {
			kind: integrationKindFor(integration.templateId, connectionConfig?.host),
		});
		return connection;
	}

	async findAllConnections(options?: {
		status?: string;
		integrationId?: string;
	}): Promise<ConnectionWithIntegration[]> {
		return this.prisma.connection.findMany({
			where: {
				...(options?.status && { status: options.status }),
				...(options?.integrationId && {
					integrationId: options.integrationId,
				}),
			},
			include: { integration: true },
			orderBy: { createdAt: "desc" },
		});
	}

	async findConnectionById(
		id: string,
	): Promise<ConnectionWithIntegration | null> {
		return this.prisma.connection.findFirst({
			where: { id },
			include: { integration: true },
		});
	}

	async updateConnection(
		id: string,
		dto: UpdateConnectionDto,
	): Promise<Connection | null> {
		const connection = await this.findConnectionById(id);
		if (!connection) return null;

		const updateData: Record<string, unknown> = {};

		if (dto.status !== undefined) updateData.status = dto.status;
		if (dto.credentials) {
			updateData.credentialsEnc = this.credentialsService.encrypt(
				dto.credentials,
			);
		}
		if (dto.connectionConfig) {
			updateData.connectionConfigEnc = this.credentialsService.encrypt(
				normalizedConfig(
					connection.integration.templateId,
					dto.connectionConfig,
				),
			);
		}
		// A new address or credential has not passed a Test yet (#848).
		if (dto.credentials || dto.connectionConfig) updateData.testedAt = null;

		return this.prisma.connection.update({
			where: { id },
			data: updateData,
		});
	}

	/**
	 * Repositories found through the connection keep their URL and resolve Auto, and
	 * picks of it are cleared, in one transaction; nothing a user typed is deleted (#673).
	 * A removed template's Integration row goes too: it holds that app's private key.
	 */
	async deleteConnection(id: string): Promise<boolean> {
		const connection = await this.findConnectionById(id);
		if (!connection) return false;

		try {
			await this.prisma.$transaction(async (tx) => {
				await releaseRepositories(tx, [id]);
				await tx.connection.delete({ where: { id } });
				if (isLegacyTemplateId(connection.integration.templateId)) {
					const others = await tx.connection.count({
						where: { integrationId: connection.integrationId },
					});
					if (others === 0)
						await tx.integration.delete({
							where: { id: connection.integrationId },
						});
				}
			});
			return true;
		} catch {
			return false;
		}
	}

	/** A git host connection's host and fingerprint, for Settings; null for any other connection. */
	gitHostInfo(
		conn: ConnectionWithIntegration,
	): { host: string; fingerprint: string } | null {
		const t = readHostToken(conn, this.credentialsService);
		return t ? { host: t.host, fingerprint: t.fingerprint } : null;
	}

	/**
	 * A token git refused (or found expired) during a save, a run or a follow-up: the
	 * connection shows it in Settings. Written once per distinct message.
	 */
	async recordGitFailure(
		connectionId: string,
		failure: { code: string },
	): Promise<void> {
		const status = failedTokenStatus(failure.code);
		const message = errorMarker(gitErrorKind(failure.code));
		const conn = await this.prisma.connection.findUnique({
			where: { id: connectionId },
			select: { status: true, lastErrorMessage: true },
		});
		if (!conn || (conn.status === status && conn.lastErrorMessage === message))
			return;
		await this.prisma.connection.update({
			where: { id: connectionId },
			data: {
				status,
				lastErrorMessage: message,
				lastErrorAt: clock.date(),
				consecutiveErrors: { increment: 1 },
			},
		});
	}

	async testConnection(id: string): Promise<TestConnectionResult> {
		const connection = await this.findConnectionById(id);
		if (!connection) {
			throw new NotFoundException("Connection not found");
		}
		if (isLegacyTemplateId(connection.integration.templateId))
			return {
				success: false,
				error:
					"This connection no longer works: GitHub App connections were removed. Delete it.",
			};

		try {
			const template = getTemplate(connection.integration.templateId);
			let testResult: TestConnectionResult;
			let kind: string = "failed";

			if (template?.gitHost) {
				testResult = await this.testGitHostToken(connection);
				if (testResult.untested) return testResult;
				kind = testResult.errorKind ?? "failed";
			} else {
				const verified = await this.getAuthManager().verifyConnection(id);
				testResult = verified.error
					? { ...verified, error: "the check failed" }
					: verified;
			}

			await this.prisma.connection.update({
				where: { id },
				data: {
					status: testResult.success
						? "ACTIVE"
						: testResult.rejected
							? "CREDENTIALS_INVALID"
							: "ERROR",
					lastUsedAt: clock.date(),
					lastErrorMessage: testResult.success ? null : errorMarker(kind),
					lastErrorAt: testResult.success ? null : clock.date(),
					consecutiveErrors: testResult.success
						? 0
						: connection.consecutiveErrors + 1,
					...(testResult.success ? { testedAt: clock.date() } : {}),
				},
			});

			const { errorKind: _kind, ...answer } = testResult;
			return answer;
		} catch {
			await this.prisma.connection.update({
				where: { id },
				data: {
					status: "ERROR",
					lastErrorMessage: errorMarker("failed"),
					lastErrorAt: clock.date(),
					consecutiveErrors: connection.consecutiveErrors + 1,
				},
			});
			return { success: false, error: "the check failed" };
		}
	}

	/**
	 * A git host token's Test: `git ls-remote` against each saved repository on its host,
	 * three at a time, and for github.com its expiry and a 401 check. With no repository
	 * to try it says so and leaves the status alone, rather than showing a mistyped token green.
	 * A repository that does not pin this token and that it cannot see does not fail it (#848).
	 */
	private async testGitHostToken(
		connection: ConnectionWithIntegration,
	): Promise<TestConnectionResult> {
		const token = readHostToken(connection, this.credentialsService);
		if (!token)
			return {
				success: false,
				error: gitErrorSentence("no-token", { host: null, label: "" }) ?? "",
				errorKind: "no-token",
			};
		return this.probeHostToken(token, connection.id);
	}

	/** A git host token's Test, saved or a draft; only a saved one records its expiry. */
	async probeHostToken(
		token: HostToken,
		connectionId?: string,
	): Promise<TestConnectionResult> {
		const { details, rejected, failures } = await this.lsRemoteMatching(token);
		const who = { host: token.host, label: token.label };
		const said = (kind: GitErrorKind) => gitErrorSentence(kind, who) ?? "";
		const api =
			token.host === "github.com" ? await this.githubUser(token) : null;
		if (connectionId && api?.expiresAt !== undefined)
			await this.prisma.connection.update({
				where: { id: connectionId },
				data: { tokenExpiresAt: api.expiresAt },
			});
		if (api?.rejected) {
			const message = said("token-rejected");
			// git's own refusal of the same token reads word for word the same.
			const rest = details.filter((d) => d !== message);
			return {
				success: false,
				rejected: true,
				error: message,
				details: [message, ...rest],
				errorKind: "token-rejected",
			};
		}
		if (details.length === 0)
			return {
				success: false,
				untested: true,
				details: [
					`No repository on ${token.host} yet. Add one to a service, then test again.`,
				],
			};
		if (rejected)
			return {
				success: false,
				rejected: true,
				error: said("token-rejected"),
				details,
				errorKind: "token-rejected",
			};
		const [failed] = failures;
		return failed
			? { success: false, error: said(failed), details, errorKind: failed }
			: { success: true, details };
	}

	private async lsRemoteMatching(token: HostToken): Promise<{
		details: string[];
		rejected: boolean;
		failures: GitErrorKind[];
	}> {
		const rows = await this.prisma.repository.findMany({
			where: { sourceKind: "url" },
			select: { url: true, metadata: true },
			orderBy: { updatedAt: "desc" },
		});
		const targets: string[] = [];
		const pinned = new Set<string>();
		for (const { url, metadata } of rows) {
			if (targets.length >= TEST_REPO_LIMIT) break;
			const effective = await effectiveGitUrl(url);
			if (/^https:\/\//i.test(effective) && urlHost(effective) === token.host) {
				targets.push(effective);
				if (pickOf(metadata) === token.connectionId) pinned.add(effective);
			}
		}
		const display = {
			source: "connection" as const,
			label: `token ${token.label}`,
			via: token.templateId,
			fingerprint: token.fingerprint,
		};
		const cred = new GitCredential(display, token.token, { host: token.host });
		const details: string[] = [];
		const failures: GitErrorKind[] = [];
		let rejected = false;
		for (let i = 0; i < targets.length; i += TEST_CONCURRENCY) {
			const batch = targets.slice(i, i + TEST_CONCURRENCY);
			details.push(
				...(await Promise.all(
					batch.map(async (url) => {
						try {
							await spawnGit(
								["ls-remote", "--exit-code", "--heads", "--", url],
								{
									...outsideRepository(await remoteGitEnv(cred.envInput(url))),
									timeoutMs: GIT_LS_REMOTE_TIMEOUT_MS,
								},
							);
							return `ok ${repoPath(url)}`;
						} catch (err) {
							// --exit-code answers 2 for a reachable repository with no branches yet.
							if (
								err instanceof GitSpawnError &&
								err.exitCode === 2 &&
								!err.stderr.trim()
							)
								return `ok ${repoPath(url)}`;
							const failure = diagnoseGitFailure({
								stderr:
									err instanceof GitSpawnError
										? err.stderr || err.message
										: String(err),
								credential: display,
								host: token.host,
								repo: repoPath(url),
								tokenExpiresAt: token.tokenExpiresAt,
								sshAuthSockSet: !!process.env.SSH_AUTH_SOCK,
							});
							const kind = gitErrorKind(failure.code);
							// Any host's refusal reads CREDENTIALS_INVALID, not only github.com's API one.
							if (kind === "token-rejected") rejected = true;
							if (kind !== "no-access" || pinned.has(url)) failures.push(kind);
							return (
								gitErrorSentence(kind, {
									host: token.host,
									label: token.label,
								}) ?? ""
							);
						}
					}),
				)),
			);
		}
		return { details, rejected, failures };
	}

	/** github.com's view of the token: refused, or when it expires (undefined when the call failed). */
	private async githubUser(
		token: HostToken,
	): Promise<{ rejected: boolean; expiresAt?: Date | null }> {
		try {
			const res = await fetch("https://api.github.com/user", {
				headers: {
					Authorization: `Bearer ${token.token}`,
					Accept: "application/vnd.github+json",
				},
				signal: AbortSignal.timeout(10_000),
			});
			if (res.status === 401) return { rejected: true };
			const raw = res.headers.get("github-authentication-token-expiration");
			const expiresAt = parseTokenExpiration(raw);
			if (raw && !expiresAt)
				this.logger.debug(`Unparsed token expiration header: ${raw}`);
			return { rejected: false, expiresAt };
		} catch (err) {
			this.logger.debug(
				`github.com token check failed: ${err instanceof Error ? err.message : String(err)}`,
			);
			return { rejected: false };
		}
	}

	// =========================================================================
	// TOKEN RESOLUTION (auth-mode-aware)
	// =========================================================================

	async resolveAccessToken(connectionId: string): Promise<string> {
		return this.getAuthManager().resolveAccessToken(connectionId);
	}

	async updateConnectionConfig(
		connectionId: string,
		config: Record<string, unknown>,
	): Promise<Connection> {
		const connection = await this.findConnectionById(connectionId);
		if (!connection) {
			throw new NotFoundException("Connection not found");
		}

		const existingConfig = connection.connectionConfigEnc
			? this.credentialsService.decrypt<Record<string, unknown>>(
					Buffer.from(connection.connectionConfigEnc),
				)
			: {};
		const mergedConfig = { ...existingConfig, ...config };

		return this.prisma.connection.update({
			where: { id: connectionId },
			data: {
				connectionConfigEnc: this.credentialsService.encrypt(mergedConfig),
				// A changed address has not passed a Test (#848).
				testedAt: null,
			},
		});
	}

	// =========================================================================
	// DELETION IMPACT PREVIEW
	// =========================================================================

	async getIntegrationDeletionImpact(integrationId: string) {
		const integration = await this.prisma.integration.findUnique({
			where: { id: integrationId },
			include: {
				connections: {
					include: {
						repositories: { select: { id: true, fullName: true } },
					},
				},
			},
		});

		if (!integration) return null;

		return this.buildDeletionImpact(integration.connections);
	}

	async getConnectionDeletionImpact(connectionId: string) {
		const connection = await this.prisma.connection.findFirst({
			where: { id: connectionId },
			include: {
				repositories: { select: { id: true, fullName: true } },
			},
		});

		if (!connection) return null;

		return this.buildDeletionImpact([connection]);
	}

	/** Repositories found through or pinned to the connections: after a delete they keep their URL and use Auto. */
	private async buildDeletionImpact(
		connections: Array<{
			id: string;
			integration?: { label: string } | null;
			repositories: Array<{ id: string; fullName: string }>;
		}>,
	) {
		const repos = new Map<string, { id: string; fullName: string }>();
		for (const conn of connections) {
			for (const repo of [
				...conn.repositories,
				...(await pinnedRepositories(this.prisma, conn.id)),
			])
				repos.set(repo.id, {
					id: repo.id,
					fullName: shownRepoName("url", repo.fullName),
				});
		}

		return {
			connections: connections.map((c) => ({
				id: c.id,
				label: c.integration?.label ?? String(c.id).slice(0, 8),
			})),
			repositories: [...repos.values()],
		};
	}
}

type RepositoryClient = Pick<PrismaService, "repository">;

/** Repositories whose `metadata.credentialConnectionId` is this connection. */
async function pinnedRepositories(
	db: RepositoryClient,
	connectionId: string,
): Promise<Array<{ id: string; fullName: string; metadata: string | null }>> {
	const rows = await db.repository.findMany({
		where: { metadata: { contains: connectionId } },
		select: { id: true, fullName: true, metadata: true },
	});
	return rows.filter((r) => pickOf(r.metadata) === connectionId);
}

/** Before connections go: their discovered repositories become typed URL rows, and picks of them are cleared. */
async function releaseRepositories(
	tx: RepositoryClient,
	connectionIds: string[],
): Promise<void> {
	if (connectionIds.length === 0) return;
	await tx.repository.updateMany({
		where: { connectionId: { in: connectionIds } },
		data: { connectionId: null },
	});
	for (const id of connectionIds)
		for (const row of await pinnedRepositories(tx, id)) {
			const meta = JSON.parse(row.metadata as string) as Record<
				string,
				unknown
			>;
			delete meta.credentialConnectionId;
			await tx.repository.update({
				where: { id: row.id },
				data: { metadata: JSON.stringify(meta) },
			});
		}
}
