// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Implement, implement, ORPCError } from "@orpc/nest";
import { integrationsContract, sourcesContract } from "@prismalens/contracts";
import type {
	AuthTemplateResponse,
	Connection as ConnectionResponse,
	ConnectionWithIntegration as ConnectionWithIntegrationResponse,
	Integration as IntegrationResponse,
	ServiceIntegration as ServiceIntegrationResponse,
} from "@prismalens/contracts/schemas";
import type {
	Connection,
	Integration,
	ServiceIntegration,
} from "@prismalens/database";
import {
	type AuthTemplate,
	getTemplate,
	isLegacyTemplateId,
} from "@prismalens/integrations";
import { requireOwner } from "../../core/auth/owner.js";
import * as clock from "../../core/clock.js";
import { AlertPullService } from "../alerts/alert-pull.service.js";
import { ImagesService } from "../images/images.service.js";
import { GitCredentialService } from "./git-credential.service.js";
import {
	HostListingError,
	HostRepositoriesService,
} from "./host-repositories.service.js";
import type { ConnectionWithIntegration } from "./integrations.service.js";
import { IntegrationsService } from "./integrations.service.js";
import { redactAddress, shownError, withShownAddress } from "./source-query.js";
import { SourcesService } from "./sources.service.js";
import { TelemetrySnapshotService } from "./telemetry-snapshot.service.js";

/** Source credentials are instance-wide: only the owner sets them. */
export const CREDENTIALS_OWNER_ONLY =
	"Only the owner can change source credentials.";
@Controller()
export class IntegrationsController {
	private readonly logger = new Logger(IntegrationsController.name);

	constructor(
		private readonly integrationsService: IntegrationsService,
		private readonly gitCredentials: GitCredentialService,
		private readonly moduleRef: ModuleRef,
		@Optional() private readonly telemetrySnapshot?: TelemetrySnapshotService,
		@Optional() private readonly sources?: SourcesService,
		@Optional() private readonly hostRepositories?: HostRepositoriesService,
		@Optional() private readonly images?: ImagesService,
	) {}

	private sourcesOrThrow(): SourcesService {
		if (!this.sources)
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: "Sources are not available here",
			});
		return this.sources;
	}

	@Implement(sourcesContract.overview)
	sourcesOverview() {
		return implement(sourcesContract.overview).handler(async () => ({
			...(await this.sourcesOrThrow().overview()),
			hostImages: this.images?.enabled ?? true,
		}));
	}

	@Implement(sourcesContract.test)
	sourcesTest() {
		return implement(sourcesContract.test).handler(({ input }) =>
			this.sourcesOrThrow().test(input),
		);
	}

	@Implement(sourcesContract.connect)
	sourcesConnect() {
		return implement(sourcesContract.connect).handler(
			async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const saved = await this.sourcesOrThrow().connect(input);
				if (saved.connectionId) this.gitCredentials.invalidate();
				return saved;
			},
		);
	}

	@Implement(sourcesContract.gitHosts)
	sourcesGitHosts() {
		return implement(sourcesContract.gitHosts).handler(() =>
			this.gitCredentials.hosts(),
		);
	}

	/** Add project → From a git host (#1024 E). */
	@Implement(sourcesContract.hostRepositories)
	sourcesHostRepositories() {
		return implement(sourcesContract.hostRepositories).handler(
			async ({ input }) => {
				if (!this.hostRepositories)
					throw new ORPCError("SERVICE_UNAVAILABLE", {
						message: "Listing a git host's repositories is not available here",
					});
				try {
					const listing = await this.hostRepositories.list(input);
					// Avatars go through the image proxy; one it cannot serve is dropped, never sent raw.
					return {
						...listing,
						repositories: listing.repositories.map((repo) => ({
							...repo,
							ownerAvatarUrl: this.images?.urlFor(
								repo.ownerAvatarUrl,
								"avatar",
								{
									fromHostApi: true,
								},
							),
						})),
					};
				} catch (error) {
					if (error instanceof HostListingError)
						throw new ORPCError("BAD_GATEWAY", { message: error.message });
					throw error;
				}
			},
		);
	}

	/** Sources → "Images from the git host" (#1024 E). */
	@Implement(sourcesContract.setHostImages)
	sourcesSetHostImages() {
		return implement(sourcesContract.setHostImages).handler(
			async ({ input }) => {
				if (!this.images)
					throw new ORPCError("SERVICE_UNAVAILABLE", {
						message: "Images are not available here",
					});
				return { enabled: await this.images.setEnabled(input.enabled) };
			},
		);
	}

	@Implement(sourcesContract.preRun)
	sourcesPreRun() {
		return implement(sourcesContract.preRun).handler(({ input }) => {
			if (!this.telemetrySnapshot)
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: "The pre-run preview is not available here",
				});
			return this.telemetrySnapshot.preview(input.serviceId, input.deployment);
		});
	}

	@Implement(integrationsContract)
	integrations() {
		return {
			// =========================================================================
			// TEMPLATES
			// =========================================================================

			listTemplates: implement(integrationsContract.listTemplates).handler(
				async () => {
					const templates = this.integrationsService.findAllTemplates();
					return templates.map((t) => this.serializeTemplate(t));
				},
			),

			getTemplate: implement(integrationsContract.getTemplate).handler(
				async ({ input }) => {
					const template = this.integrationsService.findTemplateById(input.id);
					if (!template) {
						throw new ORPCError("NOT_FOUND", {
							message: `Template ${input.id} not found`,
						});
					}
					return this.serializeTemplate(template);
				},
			),

			// =========================================================================
			// INTEGRATIONS (OAuth client creds / provider instances)
			// =========================================================================

			createIntegration: implement(
				integrationsContract.createIntegration,
			).handler(async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const integration =
					await this.integrationsService.createIntegration(input);
				this.logger.log(`Created integration: ${integration.id}`);
				return this.serializeIntegration(integration);
			}),

			listIntegrations: implement(
				integrationsContract.listIntegrations,
			).handler(async ({ input }) => {
				const integrations = await this.integrationsService.findAllIntegrations(
					{
						templateId: input.templateId,
					},
				);
				return integrations.map((i) => this.serializeIntegration(i));
			}),

			getIntegration: implement(integrationsContract.getIntegration).handler(
				async ({ input }) => {
					const integration =
						await this.integrationsService.findIntegrationById(input.id);
					if (!integration) {
						throw new ORPCError("NOT_FOUND", {
							message: `Integration ${input.id} not found`,
						});
					}
					return this.serializeIntegration(integration);
				},
			),

			updateIntegration: implement(
				integrationsContract.updateIntegration,
			).handler(async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const { id, ...updateData } = input;
				const integration = await this.integrationsService.updateIntegration(
					id,
					updateData,
				);
				if (!integration) {
					throw new ORPCError("NOT_FOUND", {
						message: "Integration not found",
					});
				}
				this.logger.log(`Updated integration: ${id}`);
				return this.serializeIntegration(integration);
			}),

			deleteIntegration: implement(
				integrationsContract.deleteIntegration,
			).handler(async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const deleted = await this.integrationsService.deleteIntegration(
					input.id,
				);
				if (!deleted) {
					throw new ORPCError("NOT_FOUND", {
						message: "Integration not found",
					});
				}
				this.gitCredentials.invalidate();
				this.logger.log(`Deleted integration: ${input.id}`);
			}),

			// =========================================================================
			// CONNECTIONS (user tokens / API keys)
			// =========================================================================

			createConnection: implement(
				integrationsContract.createConnection,
			).handler(async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const connection =
					await this.integrationsService.createConnection(input);
				this.gitCredentials.invalidate();
				this.logger.log(`Created connection: ${connection.id}`);
				// An alert that fired by webhook before this connection existed is
				// listed now, so it can later resolve by absence (walk f17).
				void this.moduleRef
					.get(AlertPullService, { strict: false })
					.onWebhook();
				return this.serializeConnection(connection);
			}),

			listConnections: implement(integrationsContract.listConnections).handler(
				async ({ input, context }) => {
					const connections = await this.integrationsService.findAllConnections(
						{
							status: input.status,
						},
					);
					return connections.map((c) =>
						this.serializeConnectionWithIntegration(c),
					);
				},
			),

			getConnection: implement(integrationsContract.getConnection).handler(
				async ({ input, context }) => {
					const connection = await this.integrationsService.findConnectionById(
						input.id,
					);
					if (!connection) {
						throw new ORPCError("NOT_FOUND", {
							message: "Connection not found",
						});
					}
					return this.serializeConnectionWithIntegration(connection);
				},
			),

			updateConnection: implement(
				integrationsContract.updateConnection,
			).handler(async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const { id, ...updateData } = input;
				const connection = await this.integrationsService.updateConnection(
					id,
					updateData,
				);
				if (!connection) {
					throw new ORPCError("NOT_FOUND", {
						message: "Connection not found",
					});
				}
				this.gitCredentials.invalidate();
				this.logger.log(`Updated connection: ${id}`);
				return this.serializeConnection(connection);
			}),

			deleteConnection: implement(
				integrationsContract.deleteConnection,
			).handler(async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const deleted = await this.integrationsService.deleteConnection(
					input.id,
				);
				if (!deleted) {
					throw new ORPCError("NOT_FOUND", {
						message: "Connection not found",
					});
				}
				this.gitCredentials.invalidate();
				this.logger.log(`Deleted connection: ${input.id}`);
			}),

			testConnection: implement(integrationsContract.testConnection).handler(
				async ({ input, context }) => {
					const result = await this.integrationsService.testConnection(
						input.id,
					);
					this.gitCredentials.invalidate();
					return {
						success: result.success,
						...(result.error ? { error: result.error } : {}),
						...(result.details ? { details: result.details } : {}),
						...(result.untested ? { untested: true } : {}),
					};
				},
			),

			// =========================================================================
			// DELETION IMPACT PREVIEW
			// =========================================================================

			getIntegrationDeletionImpact: implement(
				integrationsContract.getIntegrationDeletionImpact,
			).handler(async ({ input, context }) => {
				const impact =
					await this.integrationsService.getIntegrationDeletionImpact(input.id);
				if (!impact) {
					throw new ORPCError("NOT_FOUND", {
						message: "Integration not found",
					});
				}
				return impact;
			}),

			getConnectionDeletionImpact: implement(
				integrationsContract.getConnectionDeletionImpact,
			).handler(async ({ input }) => {
				const impact =
					await this.integrationsService.getConnectionDeletionImpact(input.id);
				if (!impact) {
					throw new ORPCError("NOT_FOUND", {
						message: "Connection not found",
					});
				}
				return impact;
			}),

			updateConnectionConfig: implement(
				integrationsContract.updateConnectionConfig,
			).handler(async ({ input, context }) => {
				requireOwner(context.request, CREDENTIALS_OWNER_ONLY);
				const connection =
					await this.integrationsService.updateConnectionConfig(
						input.id,
						input.config,
					);
				this.logger.log(`Updated config for connection: ${input.id}`);
				return this.serializeConnection(connection);
			}),

			// =========================================================================
			// SERVICE INTEGRATION ENDPOINTS
			// =========================================================================

			getServiceIntegrations: implement(
				integrationsContract.getServiceIntegrations,
			).handler(async ({ input }) => {
				return this.integrationsService.getServiceIntegrationsWithStatus(
					input.serviceId,
				);
			}),

			setServiceIntegrationOrder: implement(
				integrationsContract.setServiceIntegrationOrder,
			).handler(async ({ input }) => {
				const rows = await this.integrationsService.setServiceIntegrationOrder(
					input.serviceId,
					input.overrideIds,
				);
				if (!rows)
					throw new ORPCError("BAD_REQUEST", {
						message: "Every id must be a mapping of this service, listed once",
					});
				return rows.map((si) => this.serializeServiceIntegration(si));
			}),

			createServiceIntegration: implement(
				integrationsContract.createServiceIntegration,
			).handler(async ({ input }) => {
				const serviceIntegration =
					await this.integrationsService.createServiceIntegration(input);
				this.logger.log(
					`Created service integration: ${serviceIntegration.id}`,
				);
				return this.serializeServiceIntegration(serviceIntegration);
			}),

			updateServiceIntegration: implement(
				integrationsContract.updateServiceIntegration,
			).handler(async ({ input }) => {
				const { id, ...updateData } = input;
				const serviceIntegration =
					await this.integrationsService.updateServiceIntegrationById(
						id,
						updateData,
					);
				if (!serviceIntegration) {
					throw new ORPCError("NOT_FOUND", {
						message: "Service integration not found",
					});
				}
				this.logger.log(`Updated service integration: ${id}`);
				return this.serializeServiceIntegration(serviceIntegration);
			}),

			deleteServiceIntegration: implement(
				integrationsContract.deleteServiceIntegration,
			).handler(async ({ input }) => {
				const deleted =
					await this.integrationsService.deleteServiceIntegrationById(input.id);
				if (!deleted) {
					throw new ORPCError("NOT_FOUND", {
						message: "Service integration not found",
					});
				}
				this.logger.log(`Deleted service integration: ${input.id}`);
			}),
		};
	}

	private serializeTemplate(template: AuthTemplate): AuthTemplateResponse {
		return {
			id: template.id,
			name: template.name,
			version: template.version,
			category: template.category,
			authMode: template.authMode,
			icon: template.icon,
			docsUrl: template.docsUrl,
			setupDocsUrl: template.setupDocsUrl,
			connectionFields: template.connectionFields as
				| AuthTemplateResponse["connectionFields"]
				| undefined,
			integrationCredentialFields: template.integrationCredentialFields as
				| AuthTemplateResponse["integrationCredentialFields"]
				| undefined,
			connectionCredentialFields: template.connectionCredentialFields as
				| AuthTemplateResponse["connectionCredentialFields"]
				| undefined,
			hasOAuth: template.connectionCreation.mode === "oauth_redirect",
			authModeLabel: template.display.authModeLabel,
			connectionCreationMode: template.connectionCreation.mode,
			postCreationAction: template.postIntegrationCreation.action,
			postCreationNavigateTo: template.postIntegrationCreation.navigateTo,
			...(template.gitHost ? { gitHost: true } : {}),
			...(template.credentialKinds
				? { credentialKinds: [...template.credentialKinds] }
				: {}),
			...(template.display.listed === false ? { listed: false } : {}),
		};
	}

	private serializeIntegration(integration: Integration): IntegrationResponse {
		return {
			id: integration.id,
			templateId: integration.templateId,
			label: integration.label,
			scopes: this.parseStringArray(integration.scopes),
			callbackUrl: integration.callbackUrl ?? null,
			enabled: integration.enabled,
			createdAt: integration.createdAt.toISOString(),
			updatedAt: integration.updatedAt.toISOString(),
		};
	}

	private serializeConnection(connection: Connection): ConnectionResponse {
		return {
			id: connection.id,
			integrationId: connection.integrationId,
			label: connection.label ?? "",
			status: connection.status as ConnectionResponse["status"],
			tokenExpiresAt: connection.tokenExpiresAt?.toISOString() ?? null,
			grantedScopes: this.parseStringArray(connection.grantedScopes),
			lastUsedAt: connection.lastUsedAt?.toISOString() ?? null,
			lastRefreshedAt: connection.lastRefreshedAt?.toISOString() ?? null,
			lastErrorMessage: connection.lastErrorMessage
				? "Connection error occurred. Check logs for details."
				: null,
			lastErrorAt: connection.lastErrorAt?.toISOString() ?? null,
			consecutiveErrors: connection.consecutiveErrors ?? 0,
			createdAt: connection.createdAt.toISOString(),
			updatedAt: connection.updatedAt.toISOString(),
		};
	}

	private serializeConnectionWithIntegration(
		connection: ConnectionWithIntegration,
	): ConnectionWithIntegrationResponse {
		const serialized = this.serializeConnection(connection);
		const { integration } = connection;
		const legacy = isLegacyTemplateId(integration.templateId);
		const template = legacy ? undefined : getTemplate(integration.templateId);
		// A URL-only source holds no secret: its URL and its network error are what
		// Settings, Alert sources shows (study-v3 §7). A git host token's errors are
		// git's scrubbed taxonomy messages (#673); other token errors stay redacted.
		const urlOnly = template?.urlOnly === true;
		const base = urlOnly
			? this.integrationsService.baseUrlOf(connection)
			: null;
		const git = template?.gitHost
			? this.integrationsService.gitHostInfo(connection)
			: null;
		const expired =
			serialized.status === "ACTIVE" &&
			!!connection.tokenExpiresAt &&
			connection.tokenExpiresAt < clock.date();

		return {
			...serialized,
			...(expired ? { status: "TOKEN_EXPIRED" as const } : {}),
			...(urlOnly
				? {
						baseUrl: base === null ? null : redactAddress(base),
						lastErrorMessage: shownError(connection.lastErrorMessage, {
							address: base,
						}),
					}
				: {}),
			...(template?.gitHost
				? {
						lastErrorMessage: shownError(connection.lastErrorMessage, {
							git: { host: git?.host ?? null, label: connection.label ?? "" },
						}),
					}
				: {}),
			...(git ? { host: git.host, fingerprint: git.fingerprint } : {}),
			...(legacy ? { legacy: true as const } : {}),
			integration: this.serializeIntegration(integration),
			templateId: integration.templateId,
			templateName: legacy
				? "GitHub App (removed in 0.5.1)"
				: (template?.name ?? integration.templateId),
			template: template ? this.serializeTemplate(template) : null,
		};
	}

	private serializeServiceIntegration(
		si: ServiceIntegration,
	): ServiceIntegrationResponse {
		return {
			id: si.id,
			serviceId: si.serviceId,
			connectionId: si.connectionId,
			priority: si.priority ?? 0,
			config: si.config
				? withShownAddress(this.safeParseJson(si.config))
				: null,
			isEnabled: si.isEnabled,
			createdAt: si.createdAt.toISOString(),
			updatedAt: si.updatedAt.toISOString(),
		};
	}

	private parseStringArray(value: string | string[] | null): string[] {
		if (!value) return [];
		if (Array.isArray(value)) return value;
		try {
			return JSON.parse(value) as string[];
		} catch {
			return [];
		}
	}

	private safeParseJson(value: string): Record<string, unknown> | null {
		try {
			return JSON.parse(value) as Record<string, unknown>;
		} catch {
			this.logger.warn("Failed to parse JSON config");
			return null;
		}
	}
}
