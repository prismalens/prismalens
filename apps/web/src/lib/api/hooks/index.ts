// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * TanStack Query hooks exports
 *
 * All hooks use oRPC for type-safe API calls.
 */

// Re-export the oRPC client for direct usage
export { client, orpc } from "../orpc-client";
// Integration hooks
export {
	useConnectionDeletionImpact,
	useDeleteConnection,
	useTestConnection,
} from "./use-integrations-orpc";
// Repository hooks
export {
	repositoryKeys,
	useAddRepositorySource,
	useAllRepositories,
	useDeleteRepository,
	useRepositories,
	useRepository,
	useSetRepositoryCredential,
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
	useRemoveAgentInstance,
	useResetData,
	useThreadReadiness,
	useUpdateAgentInstance,
	useUpdateHarnessSettings,
} from "./use-settings-orpc";
// Setup hooks
export { setupKeys, useSetupStatus } from "./use-setup-orpc";
// Thread hooks
export {
	threadRunKeys,
	useCancelThread,
	useRestartSummary,
	useResumeThread,
	useThread,
	useThreadRuns,
	useThreadStatus,
} from "./use-thread-runs-orpc";
