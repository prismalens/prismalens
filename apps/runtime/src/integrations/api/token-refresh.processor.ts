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
 * requirement. Two sweeps never overlap, and a missed cycle is harmless: the next one picks up whatever is still expiring.
 */
import { every } from "../../agents/engine/wait.js";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import type { Prisma } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { getAllTemplates } from "../index.js";
import type { IntegrationsService } from "./integrations.service.js";

/** How often the refresh sweep runs */
export const REFRESH_INTERVAL_MS = 15 * 60 * 1000;

/** Refresh tokens expiring within this window */
const EXPIRY_BUFFER_MS = 10 * 60 * 1000;

/** Connections read at once; a sweep reads page after page. */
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

	async process(stopping?: AbortSignal): Promise<void> {
		this.logger.debug("Starting proactive token refresh scan");

		const cutoff = new Date(clock.now() + EXPIRY_BUFFER_MS);

		let refreshed = 0;
		let failed = 0;
		// Paged past each row read, so connections that keep failing never hide the rest.
		let after: Prisma.ConnectionWhereInput = {};

		for (;;) {
			const page = await this.prisma.connection.findMany({
				where: {
					status: "ACTIVE",
					tokenExpiresAt: { lt: cutoff },
					integration: { templateId: { in: OAUTH2_TEMPLATE_IDS } },
					...after,
				},
				select: { id: true, tokenExpiresAt: true },
				orderBy: [{ tokenExpiresAt: "asc" }, { id: "asc" }],
				take: BATCH_SIZE,
			});

			for (const conn of page) {
				if (stopping?.aborted) return;
				try {
					await this.integrationsService.resolveAccessToken(conn.id);
					refreshed++;
				} catch (error) {
					failed++;
					// TokenRefresher records the error and the connection's status.
					this.logger.warn(
						`Failed to refresh token for connection ${conn.id}: ${
							error instanceof Error ? error.message : "Unknown"
						}`,
					);
				}
			}

			const last = page.at(-1);
			if (page.length < BATCH_SIZE || !last?.tokenExpiresAt) break;
			after = {
				OR: [
					{ tokenExpiresAt: { gt: last.tokenExpiresAt } },
					{ tokenExpiresAt: last.tokenExpiresAt, id: { gt: last.id } },
				],
			};
		}

		this.logger.info(
			`Token refresh complete: ${refreshed} refreshed, ${failed} failed`,
		);
	}
}
