// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * TanStack Query hooks exports
 *
 * All hooks use oRPC for type-safe API calls.
 */

// Re-export the oRPC client for direct usage
export { client, orpc } from "../orpc-client";
// Incident hooks
export {
	incidentKeys,
	useCreateIncident,
	useIncident,
	useIncidents,
	useInvestigateIncident,
	useResolveIncident,
	useUpdateIncident,
} from "./use-incidents-orpc";
// Integration hooks
export {
	integrationsKeys,
	useConnection,
	useConnectionDeletionImpact,
	useConnections,
	useCreateConnection,
	useCreateIntegration,
	useDeleteConnection,
	useDeleteIntegration,
	useIntegrationDeletionImpact,
	useIntegrations,
	useTemplate,
	// New names (three-layer model)
	useTemplates,
	useTestConnection,
	useUpdateConnection,
	useUpdateConnectionConfig,
	useUpdateIntegration,
} from "./use-integrations-orpc";
// Investigation hooks
export {
	investigationKeys,
	useCancelInvestigation,
	useCreateInvestigation,
	useInvestigation,
	useInvestigationStatus,
	useInvestigations,
	useInvestigationsByIncident,
	useRestartSummary,
	useResumeInvestigation,
} from "./use-investigations-orpc";
// Repository hooks
export {
	repositoryKeys,
	useAddRepositorySource,
	useAllRepositories,
	useDeleteRepository,
	useRepositories,
	useRepository,
	useSetRepositoryCredential,
	useUnlinkedRepositoryCount,
} from "./use-repositories-orpc";

// Settings hooks
export {
	harnessKeys,
	useCheckAllHarnesses,
	useCheckHarness,
	useCreateAgentInstance,
	useFactoryReset,
	useHarnesses,
	useHarnessSettings,
	useInvestigationReadiness,
	useResetData,
	useUpdateHarnessSettings,
} from "./use-settings-orpc";
// Setup hooks
export { setupKeys, useSetupStatus } from "./use-setup-orpc";
