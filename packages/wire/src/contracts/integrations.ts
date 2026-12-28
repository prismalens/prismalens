// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	AuthTemplateResponseSchema,
	ConnectionSchema,
	ConnectionWithIntegrationSchema,
	CreateConnectionSchema,
	CreateIntegrationSchema,
	DeletionImpactSchema,
	IdParamSchema,
	IntegrationQuerySchema,
	IntegrationSchema,
	TestConnectionResponseSchema,
	UpdateConnectionSchema,
	UpdateIntegrationSchema,
} from "../schemas/index.js";
/**
 * Integration route contracts
 */
import { oc } from "./access.js";

const OWNER = {
	access: "owner",
	refusal: "Only the owner can change git host credentials.",
} as const;

export const integrationsContract = {
	// =========================================================================
	// TEMPLATES (from apps/runtime/src/integrations package)
	// =========================================================================

	listTemplates: oc
		.route({
			method: "GET",
			path: "/integrations/templates",
			summary: "List available integration templates",
			tags: ["integrations"],
		})
		.input(z.object({}))
		.output(z.array(AuthTemplateResponseSchema)),

	getTemplate: oc
		.route({
			method: "GET",
			path: "/integrations/templates/{id}",
			summary: "Get integration template by ID",
			tags: ["integrations"],
		})
		.input(z.object({ id: z.string() }))
		.output(AuthTemplateResponseSchema),

	// =========================================================================
	// INTEGRATIONS — static paths first to avoid {id} param collision
	// =========================================================================

	createIntegration: oc
		.route({
			method: "POST",
			path: "/integrations",
			summary: "Create a new integration",
			tags: ["integrations"],
		})
		.meta(OWNER)
		.input(CreateIntegrationSchema)
		.output(IntegrationSchema),

	listIntegrations: oc
		.route({
			method: "GET",
			path: "/integrations",
			summary: "List integrations",
			tags: ["integrations"],
		})
		.input(IntegrationQuerySchema)
		.output(z.array(IntegrationSchema)),

	// =========================================================================
	// CONNECTIONS (user tokens / API keys)
	// Must be defined before /integrations/{id} to avoid route collision
	// =========================================================================

	createConnection: oc
		.route({
			method: "POST",
			path: "/integrations/connections",
			summary: "Create a new connection",
			tags: ["integrations"],
		})
		.meta(OWNER)
		.input(CreateConnectionSchema)
		.output(ConnectionSchema),

	listConnections: oc
		.route({
			method: "GET",
			path: "/integrations/connections",
			summary: "List connections",
			tags: ["integrations"],
		})
		.input(IntegrationQuerySchema)
		.output(z.array(ConnectionWithIntegrationSchema)),

	getConnection: oc
		.route({
			method: "GET",
			path: "/integrations/connections/{id}",
			summary: "Get connection by ID",
			tags: ["integrations"],
		})
		.input(IdParamSchema)
		.output(ConnectionWithIntegrationSchema),

	updateConnection: oc
		.route({
			method: "PATCH",
			path: "/integrations/connections/{id}",
			summary: "Update connection",
			tags: ["integrations"],
		})
		.meta(OWNER)
		.input(IdParamSchema.merge(UpdateConnectionSchema))
		.output(ConnectionSchema),

	deleteConnection: oc
		.route({
			method: "DELETE",
			path: "/integrations/connections/{id}",
			summary: "Delete connection",
			tags: ["integrations"],
		})
		.meta(OWNER)
		.input(IdParamSchema)
		.output(z.void()),

	testConnection: oc
		.route({
			method: "POST",
			path: "/integrations/connections/{id}/test",
			summary: "Test connection health",
			tags: ["integrations"],
		})
		.meta({ access: "operate" })
		.input(IdParamSchema)
		.output(TestConnectionResponseSchema),

	updateConnectionConfig: oc
		.route({
			method: "PATCH",
			path: "/integrations/connections/{id}/config",
			summary: "Update connection configuration",
			tags: ["integrations"],
		})
		.meta(OWNER)
		.input(
			IdParamSchema.extend({
				config: z.record(z.string(), z.unknown()),
			}),
		)
		.output(ConnectionSchema),

	// =========================================================================
	// INTEGRATION by ID (parameterized — must be LAST to avoid collisions)
	// =========================================================================

	getIntegration: oc
		.route({
			method: "GET",
			path: "/integrations/{id}",
			summary: "Get integration by ID",
			tags: ["integrations"],
		})
		.input(IdParamSchema)
		.output(IntegrationSchema),

	updateIntegration: oc
		.route({
			method: "PATCH",
			path: "/integrations/{id}",
			summary: "Update integration",
			tags: ["integrations"],
		})
		.meta(OWNER)
		.input(IdParamSchema.merge(UpdateIntegrationSchema))
		.output(IntegrationSchema),

	deleteIntegration: oc
		.route({
			method: "DELETE",
			path: "/integrations/{id}",
			summary: "Delete integration",
			tags: ["integrations"],
		})
		.meta(OWNER)
		.input(IdParamSchema)
		.output(z.void()),

	// =========================================================================
	// DELETION IMPACT PREVIEW
	// =========================================================================

	getIntegrationDeletionImpact: oc
		.route({
			method: "GET",
			path: "/integrations/{id}/deletion-impact",
			summary: "Preview what would be deleted if this integration is removed",
			tags: ["integrations"],
		})
		.input(IdParamSchema)
		.output(DeletionImpactSchema),

	getConnectionDeletionImpact: oc
		.route({
			method: "GET",
			path: "/integrations/connections/{id}/deletion-impact",
			summary: "Preview what would be deleted if this connection is removed",
			tags: ["integrations"],
		})
		.input(IdParamSchema)
		.output(DeletionImpactSchema),
};
