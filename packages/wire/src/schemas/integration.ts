// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Integration schemas (three-layer: Template → Integration → Connection)
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { ConnectionStatusSchema, DateStringSchema } from "./common.js";

// =============================================================================
// AUTH TEMPLATE RESPONSE SCHEMAS (from apps/runtime/src/integrations/templates)
// =============================================================================

export const TemplateFieldOptionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		label: z.string(),
		value: z.string(),
	}),
);

export const TemplateFieldSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string(),
		label: z.string(),
		type: z.enum([
			"string",
			"password",
			"select",
			"number",
			"boolean",
			"textarea",
		]),
		default: z.string().optional(),
		required: z.boolean().optional(),
		placeholder: z.string().optional(),
		description: z.string().optional(),
		example: z.string().optional(),
		pattern: z.string().optional(),
		options: z.array(TemplateFieldOptionSchema).optional(),
		sensitive: z.boolean().optional(),
		readonly: z.boolean().optional(),
		hidden: z.boolean().optional(),
	}),
);

export const AuthTemplateResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		version: z.string(),
		category: z.string(),
		authMode: z.enum(["api_key", "basic", "oauth2"]),
		icon: z.string().optional(),
		docsUrl: z.string().optional(),
		setupDocsUrl: z.string().optional(),
		connectionFields: z.array(TemplateFieldSchema).optional(),
		integrationCredentialFields: z.array(TemplateFieldSchema).optional(),
		connectionCredentialFields: z.array(TemplateFieldSchema).optional(),
		hasOAuth: z.boolean(),
		authModeLabel: z.string(),
		connectionCreationMode: z.enum(["form", "oauth_redirect"]),
		postCreationAction: z.enum(["none", "oauth_redirect", "navigate"]),
		postCreationNavigateTo: z.string().optional(),
		/** A git host token: Test runs `git ls-remote` against matching repositories (#673). */
		gitHost: z.boolean().optional(),
		/** False keeps the template out of the Add menu; saved rows still work. */
		listed: z.boolean().optional(),
	}),
);

// =============================================================================
// INTEGRATION SCHEMAS (OAuth client creds)
// =============================================================================

export const IntegrationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		templateId: z.string(),
		label: z.string(),
		scopes: z.array(z.string()),
		callbackUrl: z.string().nullable(),
		enabled: z.boolean(),
		createdAt: DateStringSchema,
		updatedAt: DateStringSchema,
	}),
);

export const CreateIntegrationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		templateId: z.string(),
		label: z.string().min(1),
		clientId: z.string().optional(),
		clientSecret: z.string().optional(),
		scopes: z.array(z.string()).optional(),
		callbackUrl: z.string().optional(),
	}),
);

export const UpdateIntegrationSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		label: z.string().min(1).optional(),
		clientId: z.string().optional(),
		clientSecret: z.string().optional(),
		scopes: z.array(z.string()).optional(),
		callbackUrl: z.string().optional(),
		enabled: z.boolean().optional(),
	}),
);

// =============================================================================
// CONNECTION SCHEMAS (user tokens / API keys)
// =============================================================================

export const ConnectionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		integrationId: z.string().uuid(),
		label: z.string(),
		status: ConnectionStatusSchema,
		tokenExpiresAt: DateStringSchema.nullable(),
		grantedScopes: z.array(z.string()),
		lastUsedAt: DateStringSchema.nullable(),
		lastRefreshedAt: DateStringSchema.nullable(),
		lastErrorMessage: z.string().nullable(),
		lastErrorAt: DateStringSchema.nullable(),
		consecutiveErrors: z.number().int(),
		createdAt: DateStringSchema,
		updatedAt: DateStringSchema,
	}),
);

export const ConnectionWithIntegrationSchema = /* @__PURE__ */ lazySchema(() =>
	ConnectionSchema.extend({
		integration: IntegrationSchema.optional(),
		templateId: z.string().optional(),
		templateName: z.string().optional(),
		template: AuthTemplateResponseSchema.nullable().optional(),
		/** Its template was removed (a 0.5.0 GitHub App row): it no longer works, only Delete applies. */
		legacy: z.literal(true).optional(),
		/** A git host token's host, `host[:port]` (#673). */
		host: z.string().optional(),
		/** `fp` of a git host token: an HMAC of host and token, never the token. */
		fingerprint: z.string().optional(),
	}),
);

export const CreateConnectionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		integrationId: z.string().uuid(),
		label: z.string().min(1),
		credentials: z.record(z.string(), z.string()),
		connectionConfig: z.record(z.string(), z.string()).optional(),
	}),
);

export const UpdateConnectionSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		label: z.string().min(1).optional(),
		credentials: z.record(z.string(), z.string()).optional(),
		connectionConfig: z.record(z.string(), z.string()).optional(),
		status: ConnectionStatusSchema.optional(),
	}),
);

export const TestConnectionResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		success: z.boolean(),
		error: z.string().optional(),
		/** A git host token: one line per repository tried, `ok owner/repo` or why not. */
		details: z.array(z.string()).optional(),
		/** Nothing could be tried yet; the status is left alone. */
		untested: z.boolean().optional(),
	}),
);
export type TestConnectionResponse = z.infer<
	typeof TestConnectionResponseSchema
>;

// =============================================================================
// INTEGRATION QUERY SCHEMAS
// =============================================================================

export const IntegrationQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		category: z.string().optional(),
		status: ConnectionStatusSchema.optional(),
		templateId: z.string().optional(),
		limit: z.coerce.number().int().min(1).max(100).default(50),
		offset: z.coerce.number().int().min(0).default(0),
	}),
);

// =============================================================================
// DELETION IMPACT SCHEMAS
// =============================================================================

export const DeletionImpactSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		connections: z.array(
			z.object({
				id: z.string().uuid(),
				label: z.string(),
			}),
		),
		repositories: z.array(
			z.object({
				id: z.string().uuid(),
				fullName: z.string(),
			}),
		),
	}),
);

// =============================================================================
// TYPE EXPORTS
// =============================================================================

export type AuthTemplateResponse = z.infer<typeof AuthTemplateResponseSchema>;
export type TemplateField = z.infer<typeof TemplateFieldSchema>;
export type Integration = z.infer<typeof IntegrationSchema>;
export type CreateIntegrationInput = z.infer<typeof CreateIntegrationSchema>;
export type UpdateIntegrationInput = z.infer<typeof UpdateIntegrationSchema>;
export type Connection = z.infer<typeof ConnectionSchema>;
export type ConnectionWithIntegration = z.infer<
	typeof ConnectionWithIntegrationSchema
>;
export type CreateConnectionInput = z.infer<typeof CreateConnectionSchema>;
export type UpdateConnectionInput = z.infer<typeof UpdateConnectionSchema>;
export type IntegrationQuery = z.infer<typeof IntegrationQuerySchema>;

// Deletion impact types
export type DeletionImpact = z.infer<typeof DeletionImpactSchema>;
