// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Proactive token refresh.
 *
 * Refreshes tokens expiring within 10 minutes, for the templates that can refresh (OAuth2).
 *
 * This used to be a BullMQ repeatable job, which meant a broker had to be running before
 * OAuth connections could stay alive. It is a fixed-interval sweep over a table in the
 * application's own database; it never needed one. Scheduling it in-process is not a
 * downgrade — it removes an external dependency from a path that has no distributed
 * requirement. Two sweeps never overlap, and a missed cycle is harmless: the next one
 * picks up whatever is still expiring.
 */
import * as clock from "../../host/clock.js";
import { every, ServiceScope } from "../../host/lifetime.js";
import { Logger } from "../../host/logger/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { getAllTemplates } from "../index.js";
import type { IntegrationsService } from "./integrations.service.js";

/** How often the refresh sweep runs */
export const REFRESH_INTERVAL_MS = 15 * 60 * 1000;

/** Refresh tokens expiring within this window */
const EXPIRY_BUFFER_MS = 10 * 60 * 1000;

/** Max consecutive failures before marking connection broken */
const MAX_CONSECUTIVE_ERRORS = 3;

/** Max connections to refresh per cycle (prevents unbounded queries) */
const BATCH_SIZE = 100;

/**
 * Only these can refresh. A pasted token's expiry, or a removed template's row,
 * would otherwise be retried every sweep and warn forever (#673).
 */
const OAUTH2_TEMPLATE_IDS = getAllTemplates()
	.filter((t) => t.authMode === "oauth2")
	.map((t) => t.id);

export class TokenRefreshProcessor {
	private readonly logger = new Logger(TokenRefreshProcessor.name);
	private readonly scope = new ServiceScope();

	constructor(
		private readonly prisma: PrismaService,
		private readonly integrationsService: IntegrationsService,
	) {}

	readonly lifetime = every(
		REFRESH_INTERVAL_MS,
		(stopping) => this.process(stopping),
		(error) =>
			this.logger.error(
				`Token refresh sweep failed: ${
					error instanceof Error ? error.message : "Unknown"
				}`,
			),
	);

	onModuleInit(): void {
		void this.scope.start(this.lifetime);
		this.logger.debug("Token refresh sweep registered (every 15 min)");
	}

	/** A provider can refuse a refresh token once it has replaced it, so the refresh under way is stored first. */
	onModuleDestroy(): Promise<void> {
		return this.scope.stop();
	}

	async process(stopping?: AbortSignal): Promise<void> {
		this.logger.debug("Starting proactive token refresh scan");

		const cutoff = new Date(clock.now() + EXPIRY_BUFFER_MS);

		const expiringConnections = await this.prisma.connection.findMany({
			where: {
				status: "ACTIVE",
				tokenExpiresAt: { lt: cutoff },
				integration: { templateId: { in: OAUTH2_TEMPLATE_IDS } },
			},
			select: { id: true },
			orderBy: { tokenExpiresAt: "asc" },
			take: BATCH_SIZE,
		});

		if (expiringConnections.length === 0) {
			this.logger.debug("No tokens expiring soon");
			return;
		}

		this.logger.info(
			`Found ${expiringConnections.length} connections with expiring tokens`,
		);

		let refreshed = 0;
		let failed = 0;

		for (const conn of expiringConnections) {
			if (stopping?.aborted) return;
			try {
				await this.integrationsService.resolveAccessToken(conn.id);
				refreshed++;
			} catch (error) {
				failed++;
				this.logger.warn(
					`Failed to refresh token for connection ${conn.id}: ${
						error instanceof Error ? error.message : "Unknown"
					}`,
				);

				// Error recording (consecutiveErrors increment, lastErrorMessage, lastErrorAt)
				// is already handled by TokenRefresher.doRefresh → deps.markConnectionError.
				// Only check threshold here to mark REFRESH_FAILED.
				const conn_updated = await this.prisma.connection.findUnique({
					where: { id: conn.id },
					select: { consecutiveErrors: true },
				});

				if (
					conn_updated &&
					conn_updated.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS
				) {
					await this.prisma.connection.update({
						where: { id: conn.id },
						data: { status: "REFRESH_FAILED" },
					});
					this.logger.warn(
						`Connection ${conn.id} marked REFRESH_FAILED after ${conn_updated.consecutiveErrors} consecutive errors`,
					);
				}
			}
		}

		this.logger.info(
			`Token refresh complete: ${refreshed} refreshed, ${failed} failed`,
		);
	}
}
