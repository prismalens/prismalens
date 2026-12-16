// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Webhook route contracts
 */
import { oc } from "@orpc/contract";
import { z } from "zod";

/** One delivery: when, how many alerts it carried, how many were taken. */
export const WebhookDeliverySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		at: z.string(),
		received: z.number().int(),
		accepted: z.number().int(),
	}),
);
export type WebhookDelivery = z.infer<typeof WebhookDeliverySchema>;

import { lazySchema } from "../lazy-schema.js";
import {
	PrometheusWebhookResponseSchema,
	PrometheusWebhookSchema,
} from "../schemas/index.js";

export const webhooksContract = {
	/**
	 * Receive Prometheus AlertManager webhook
	 * POST /webhooks/prometheus
	 */
	prometheus: oc
		.route({
			method: "POST",
			path: "/webhooks/prometheus",
			summary: "Receive Prometheus AlertManager webhook",
			tags: ["webhooks"],
		})
		.input(PrometheusWebhookSchema)
		.output(PrometheusWebhookResponseSchema),

	/**
	 * The last Alertmanager delivery the webhook took, for Settings, Alert sources.
	 * GET /webhooks/last-delivery
	 */
	lastDelivery: oc
		.route({
			method: "GET",
			path: "/webhooks/last-delivery",
			summary: "Read when the webhook last took a delivery, and what it held",
			tags: ["webhooks"],
		})
		.input(z.object({}))
		.output(WebhookDeliverySchema.nullable()),
};
