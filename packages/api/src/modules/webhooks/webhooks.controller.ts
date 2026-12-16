// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, Logger, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { Implement, implement, ORPCError } from "@orpc/nest";
import type { PrometheusAlert } from "@prismalens/contracts";
import { webhooksContract } from "@prismalens/contracts";
import { Public } from "../../core/auth/public.decorator.js";
import { WebhookSignatureGuard } from "./webhook-signature.guard.js";
import { WebhookThrottleGuard } from "./webhook-throttle.guard.js";
import { WebhooksService } from "./webhooks.service.js";

@Public()
@Controller()
@UseGuards(WebhookThrottleGuard, WebhookSignatureGuard)
@Throttle({
	short: { ttl: 1000, limit: 20 },
	medium: { ttl: 60000, limit: 600 },
})
export class WebhooksController {
	private readonly logger = new Logger(WebhooksController.name);

	constructor(private readonly webhooksService: WebhooksService) {}

	@Implement({
		prometheus: webhooksContract.prometheus,
	})
	webhooks() {
		return {
			// POST /webhooks/prometheus - Receive Prometheus AlertManager webhook
			prometheus: implement(webhooksContract.prometheus).handler(
				async ({ input, context }) => {
					this.logger.log(
						`Received Prometheus webhook with ${input.alerts?.length ?? 0} alerts`,
					);
					const idempotencyKey = this.idempotencyKeyFrom(context);

					// Process each Prometheus alert through the Prometheus alert handler.
					// The delivery-level X-Idempotency-Key covers the whole batch, so
					// each alert gets its own derived key — reusing the batch key would
					// make alerts 2..n replay alert 1 and report duplicate alertIds.
					const alertIds: string[] = [];
					const alerts = input.alerts ?? [];
					// A failure the sender should retry: the rest of the batch still
					// runs, then the delivery answers 503 instead of 200.
					let retryable: ORPCError<string, unknown> | undefined;
					for (const [index, alert] of alerts.entries()) {
						try {
							const derivedKey =
								idempotencyKey === undefined
									? undefined
									: `${idempotencyKey}:${alert.fingerprint ?? index}`;
							const result = await this.webhooksService.processPrometheusAlert(
								alert as PrometheusAlert,
								{
									idempotencyKey: derivedKey,
								},
							);
							if (result.alertId) alertIds.push(result.alertId);
						} catch (error) {
							this.logger.error(`Failed to process Prometheus alert: ${error}`);
							if (
								error instanceof ORPCError &&
								error.code === "SERVICE_UNAVAILABLE"
							)
								retryable = error;
							// Its key is still in flight: Alertmanager retries only a 5xx, and a
							// later retry resumes the event once the grace period passes.
							if (error instanceof ORPCError && error.code === "CONFLICT")
								retryable ??= new ORPCError("SERVICE_UNAVAILABLE", {
									message: error.message,
								});
						}
					}

					if (retryable) throw retryable;

					return {
						received: alerts.length,
						processed: alertIds.length,
						alertIds,
					};
				},
			),
		};
	}

	/**
	 * Read the delivery's X-Idempotency-Key.
	 *
	 * A blank or whitespace-only header is not a key — normalising it to
	 * `undefined` here keeps every downstream branch (replay lookup, derived
	 * batch keys, P2002 handling) from treating `""` as a real key.
	 */
	private idempotencyKeyFrom(context?: {
		request?: { headers?: Record<string, unknown> };
	}): string | undefined {
		const raw = context?.request?.headers?.["x-idempotency-key"];
		if (typeof raw !== "string") return undefined;
		const key = raw.trim();
		return key.length > 0 ? key : undefined;
	}
}
