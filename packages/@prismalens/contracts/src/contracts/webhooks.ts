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
	GenericWebhookResponseSchema,
	GenericWebhookSchema,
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
	 * Receive generic webhook
	 * POST /webhooks/generic
	 */
	generic: oc
		.route({
			method: "POST",
			path: "/webhooks/generic",
			summary: "Receive generic alert webhook",
			tags: ["webhooks"],
		})
		.input(GenericWebhookSchema)
		.output(GenericWebhookResponseSchema),

	/**
	 * The token a webhook sender presents. The operator's only (a loopback or
	 * signed-in caller, never a paired device), like managing pairing.
	 * GET /webhooks/token
	 */
	token: oc
		.route({
			method: "GET",
			path: "/webhooks/token",
			summary: "Read the token webhook senders present",
			tags: ["webhooks"],
		})
		.input(z.object({}))
		.output(z.object({ token: z.string() })),

	/**
	 * A sample alert through the generic webhook's own path, so a first-time
	 * user sees an incident start. The operator's only: it may start a run.
	 * POST /alerts/test
	 */
	sendTest: oc
		.route({
			method: "POST",
			path: "/alerts/test",
			summary: "Send a sample alert for a project",
			tags: ["webhooks"],
		})
		.input(z.object({ serviceName: z.string().trim().min(1).max(200) }))
		.output(
			z.object({
				alertId: z.string(),
				incidentId: z.string().optional(),
				incidentNumber: z.number().int().optional(),
				isNewIncident: z.boolean(),
			}),
		),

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
