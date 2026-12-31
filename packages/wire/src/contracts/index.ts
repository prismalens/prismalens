// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export {
	DEVICE_KEY_HEADER,
	DEVICE_KEY_REASON,
	type RouteAccess,
	type RouteMeta,
} from "./access.js";
export * from "./agents.js";
export {
	type Allowance,
	AllowanceSchema,
	allowancesContract,
} from "./allowances.js";
// Import individual contracts
export { attentionContract } from "./attention.js";
export { browserContract } from "./browser.js";
export { draftsContract, referencesContract } from "./composer.js";
export {
	HOME_HOST,
	HOST_STATES,
	type HostFrame,
	HostFrameSchema,
	HostLiveSchema,
	type HostState,
	HostStateSchema,
	hostsContract,
	type PairedHost,
	PairedHostSchema,
} from "./hosts.js";
export { type InstanceInfo, instanceContract } from "./instance.js";
export { integrationsContract } from "./integrations.js";
export {
	LIVE_CURSOR_HEADER,
	LIVE_TOPICS,
	type LiveBeat,
	LiveBeatSchema,
	type LiveChange,
	LiveChangeSchema,
	type LiveReset,
	LiveResetSchema,
	type LiveTopic,
	LiveTopicSchema,
	liveContract,
	type ThreadActivity,
	ThreadActivitySchema,
} from "./live.js";
export { STREAM_BEAT_MS, STREAM_SILENT_MS } from "./live-values.js";
export {
	type OperatorVia,
	OperatorViaEnum,
	operatorContract,
	type Whoami,
} from "./operator.js";
export { type PairedDevice, pairingContract } from "./pairing.js";
export { prSubscriptionsContract } from "./pr-subscriptions.js";
export { type Preview, PreviewSchema, previewsContract } from "./previews.js";
export { projectImportContract } from "./project-import.js";
export { projectSettingsContract } from "./project-settings.js";
export {
	ASK_LINK_STATES,
	type AskLinkState,
	type AskState,
	PUSH_KINDS,
	type PushHealth,
	PushHealthSchema,
	type PushKind,
	type PushPayload,
	PushPayloadSchema,
	pushContract,
} from "./push.js";
export { repositoriesContract } from "./repositories.js";
export { runWorkspacesContract } from "./run-workspaces.js";
export { schedulesContract } from "./schedules.js";
export { settingsContract } from "./settings.js";
export {
	SETUP_STEP_ORDER,
	type SetupStatus,
	type SetupStep,
	SetupStepEnum,
	setupContract,
} from "./setup.js";
export { sourcesContract } from "./sources.js";
export { terminalContract } from "./terminal.js";
export { threadFilesContract } from "./thread-files.js";
export { ARRANGE_THREADS, threadGroupsContract } from "./thread-groups.js";
export { threadRunsContract } from "./thread-runs.js";
export { threadTreeContract } from "./thread-tree.js";
export { threadsContract } from "./threads.js";
export * from "./tool-clients.js";
export { usageContract } from "./usage.js";

import { agentsContract } from "./agents.js";
import { allowancesContract } from "./allowances.js";
// Re-import for combined contract
import { attentionContract } from "./attention.js";
import { browserContract } from "./browser.js";
import { draftsContract, referencesContract } from "./composer.js";
import { hostsContract } from "./hosts.js";
import { instanceContract } from "./instance.js";
import { integrationsContract } from "./integrations.js";
import { liveContract } from "./live.js";
import { operatorContract } from "./operator.js";
import { pairingContract } from "./pairing.js";
import { prSubscriptionsContract } from "./pr-subscriptions.js";
import { previewsContract } from "./previews.js";
import { projectImportContract } from "./project-import.js";
import { projectSettingsContract } from "./project-settings.js";
import { pushContract } from "./push.js";
import { repositoriesContract } from "./repositories.js";
import { runWorkspacesContract } from "./run-workspaces.js";
import { schedulesContract } from "./schedules.js";
import { settingsContract } from "./settings.js";
import { setupContract } from "./setup.js";
import { sourcesContract } from "./sources.js";
import { terminalContract } from "./terminal.js";
import { threadFilesContract } from "./thread-files.js";
import { threadGroupsContract } from "./thread-groups.js";
import { threadRunsContract } from "./thread-runs.js";
import { threadTreeContract } from "./thread-tree.js";
import { threadsContract } from "./threads.js";
import { toolClientsContract } from "./tool-clients.js";
import { usageContract } from "./usage.js";

/**
 * Combined API contract
 * Use this for generating OpenAPI specs and client types
 */
/** Named per key so declaration emit refers to each contract instead of inlining them all. */
export type Contract = {
	browser: typeof browserContract;
	attention: typeof attentionContract;
	drafts: typeof draftsContract;
	references: typeof referencesContract;
	threadRuns: typeof threadRunsContract;
	threadFiles: typeof threadFilesContract;
	live: typeof liveContract;
	allowances: typeof allowancesContract;
	previews: typeof previewsContract;
	projectImport: typeof projectImportContract;
	projectSettings: typeof projectSettingsContract;
	repositories: typeof repositoriesContract;
	runWorkspaces: typeof runWorkspacesContract;
	schedules: typeof schedulesContract;
	integrations: typeof integrationsContract;
	agents: typeof agentsContract;
	settings: typeof settingsContract;
	sources: typeof sourcesContract;
	setup: typeof setupContract;
	operator: typeof operatorContract;
	hosts: typeof hostsContract;
	instance: typeof instanceContract;
	pairing: typeof pairingContract;
	push: typeof pushContract;
	terminal: typeof terminalContract;
	threads: typeof threadsContract;
	prSubscriptions: typeof prSubscriptionsContract;
	threadGroups: typeof threadGroupsContract;
	threadTree: typeof threadTreeContract;
	toolClients: typeof toolClientsContract;
	usage: typeof usageContract;
};

export const contract: Contract = {
	browser: browserContract,
	attention: attentionContract,
	drafts: draftsContract,
	references: referencesContract,
	threadRuns: threadRunsContract,
	threadFiles: threadFilesContract,
	live: liveContract,
	allowances: allowancesContract,
	previews: previewsContract,
	projectImport: projectImportContract,
	projectSettings: projectSettingsContract,
	repositories: repositoriesContract,
	runWorkspaces: runWorkspacesContract,
	schedules: schedulesContract,
	integrations: integrationsContract,
	agents: agentsContract,
	settings: settingsContract,
	sources: sourcesContract,
	setup: setupContract,
	operator: operatorContract,
	hosts: hostsContract,
	instance: instanceContract,
	pairing: pairingContract,
	push: pushContract,
	terminal: terminalContract,
	threads: threadsContract,
	prSubscriptions: prSubscriptionsContract,
	threadGroups: threadGroupsContract,
	threadTree: threadTreeContract,
	toolClients: toolClientsContract,
	usage: usageContract,
};
