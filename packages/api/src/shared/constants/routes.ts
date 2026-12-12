// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Route constants shared between `main.ts` (global prefix), middleware
 * registration (`app.module.ts`) and guards.
 *
 * Guards see the *runtime* path, which includes the global prefix, so anything
 * that compares `request.path` must build it from these constants rather than
 * hardcoding the unprefixed contract path.
 */

import type { NestApplicationOptions } from "@nestjs/common";

/** Global prefix applied to every controller route (see `main.ts`). */
export const API_GLOBAL_PREFIX = "api";

/**
 * Route ordering for every `NestFactory.create`: Express matches in registration order, so
 * literal segments must register before `:id` (`/threads/feed` vs `/threads/:id`).
 * Shadows stay unreported: after the sort every one left is a static route winning as meant.
 */
export const API_ROUTE_OPTIONS = {
	routeResolutionStrategy: "specificity",
	routeConflictPolicy: { duplicate: "error", shadow: "off" },
} as const satisfies NestApplicationOptions;

/**
 * Routes excluded from the global prefix.
 *
 * `/` used to be here, which put `AppController`'s service-info JSON at the
 * site root. Under `pl up` a controller route is registered BEFORE the static
 * middleware and therefore WINS, so `http://localhost:3001/` returned
 * `{"name":"PrismaLens API",...}` instead of the dashboard. The root belongs to
 * the SPA; the service info lives at `/api`, which is where `AppController`'s
 * own `docs` field always pointed anyway.
 */
export const API_GLOBAL_PREFIX_EXCLUDE = ["health"];

/** Webhook routes as declared in the contracts, without the global prefix. */
export const WEBHOOK_ROUTES = {
	generic: "webhooks/generic",
	prometheus: "webhooks/prometheus",
	render: "webhooks/render",
	deploy: "webhooks/deploy",
	azureMonitor: "webhooks/azure-monitor",
	sentry: "webhooks/sentry",
	pagerduty: "webhooks/pagerduty",
	cloudwatch: "webhooks/cloudwatch",
} as const;

/** Express-5 wildcard matching every webhook route, without the global prefix. */
export const WEBHOOK_ROUTE_WILDCARD = "webhooks/*path";

/** Runtime path prefix shared by every webhook route, i.e. what `request.path` starts with. */
export const WEBHOOK_RUNTIME_PATH_PREFIX = `/${API_GLOBAL_PREFIX}/webhooks/`;

/** Runtime path of the Render webhook, i.e. what `request.path` reports. */
export const RENDER_WEBHOOK_PATH = `/${API_GLOBAL_PREFIX}/${WEBHOOK_ROUTES.render}`;

/** The Setting row the webhook writes and Settings, Alert sources reads as "Last delivery". */
export const WEBHOOK_LAST_DELIVERY_KEY = "WEBHOOK_LAST_DELIVERY";
