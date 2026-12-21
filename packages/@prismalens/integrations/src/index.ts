// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Types
export type {
	AuthManagerDeps,
	OAuth2StoreDeps,
	RefreshableConnection,
	RefreshDeps,
	StartAuthorizationParams,
} from "./engine/index.js";
// Engine
export {
	AuthError,
	AuthManager,
	CredentialsInvalidError,
	interpolate,
	interpolateRecord,
	interpolateWithFunctions,
	OAuth2Flow,
	ProviderError,
	RateLimitError,
	TokenExpiredError,
	TokenRefreshError,
	TokenRefresher,
	TokenVault,
} from "./engine/index.js";
// Add project from a git host (#1024 E)
export {
	HOST_PAGE_SIZE,
	HostAnswerError,
	HostFieldNeeded,
	type HostGet,
	type HostListOptions,
	type HostRepositoryPage,
	type HostRepositoryRow,
	listHostRepositories,
	verifyHostToken,
} from "./providers/host-repositories.js";
export type { AuthenticatedRequestFn } from "./providers/types.js";
// Templates
export {
	getAllTemplates,
	getTemplate,
	gitHostToken,
	githubToken,
	isLegacyTemplateId,
	LEGACY_TEMPLATE_IDS,
} from "./templates/index.js";
export type {
	AuthMode,
	AuthTemplate,
	OAuth2Config,
	OAuthStateData,
	TemplateField,
	TemplateFieldOption,
	TokenResult,
} from "./types.js";
export {
	AuthModeSchema,
	TemplateFieldOptionSchema,
	TemplateFieldSchema,
} from "./types.js";
