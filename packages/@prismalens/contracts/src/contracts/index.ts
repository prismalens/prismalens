// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export * from "./agents.js";
// Import individual contracts
export { alertsContract } from "./alerts.js";
export { attentionContract } from "./attention.js";
export { browserContract } from "./browser.js";
export { changesContract } from "./changes.js";
export { draftsContract, referencesContract } from "./composer.js";
export { eventsContract } from "./events.js";
export { fixesContract } from "./fixes.js";
export { impactContract } from "./impact.js";
export { incidentsContract } from "./incidents.js";
export { type InstanceInfo, instanceContract } from "./instance.js";
export { integrationsContract } from "./integrations.js";
export { investigationsContract } from "./investigations.js";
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
export { projectImportContract } from "./project-import.js";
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
export { recommendationsContract } from "./recommendations.js";
export { repositoriesContract } from "./repositories.js";
export { runWorkspacesContract } from "./run-workspaces.js";
export { schedulesContract } from "./schedules.js";
export { servicesContract } from "./services.js";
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
export { threadTreeContract } from "./thread-tree.js";
export { threadsContract } from "./threads.js";
export { timelineContract } from "./timeline.js";
export { usageContract } from "./usage.js";
export { webhooksContract } from "./webhooks.js";

import { agentsContract } from "./agents.js";
// Re-import for combined contract
import { alertsContract } from "./alerts.js";
import { attentionContract } from "./attention.js";
import { browserContract } from "./browser.js";
import { changesContract } from "./changes.js";
import { draftsContract, referencesContract } from "./composer.js";
import { eventsContract } from "./events.js";
import { fixesContract } from "./fixes.js";
import { impactContract } from "./impact.js";
import { incidentsContract } from "./incidents.js";
import { instanceContract } from "./instance.js";
import { integrationsContract } from "./integrations.js";
import { investigationsContract } from "./investigations.js";
import { liveContract } from "./live.js";
import { operatorContract } from "./operator.js";
import { pairingContract } from "./pairing.js";
import { prSubscriptionsContract } from "./pr-subscriptions.js";
import { projectImportContract } from "./project-import.js";
import { pushContract } from "./push.js";
import { recommendationsContract } from "./recommendations.js";
import { repositoriesContract } from "./repositories.js";
import { runWorkspacesContract } from "./run-workspaces.js";
import { schedulesContract } from "./schedules.js";
import { servicesContract } from "./services.js";
import { settingsContract } from "./settings.js";
import { setupContract } from "./setup.js";
import { sourcesContract } from "./sources.js";
import { terminalContract } from "./terminal.js";
import { threadTreeContract } from "./thread-tree.js";
import { threadsContract } from "./threads.js";
import { timelineContract } from "./timeline.js";
import { usageContract } from "./usage.js";
import { webhooksContract } from "./webhooks.js";

/**
 * Combined API contract
 * Use this for generating OpenAPI specs and client types
 */
/** Named per key so declaration emit refers to each contract instead of inlining them all. */
export type Contract = {
	alerts: typeof alertsContract;
	browser: typeof browserContract;
	attention: typeof attentionContract;
	changes: typeof changesContract;
	drafts: typeof draftsContract;
	references: typeof referencesContract;
	fixes: typeof fixesContract;
	impact: typeof impactContract;
	incidents: typeof incidentsContract;
	investigations: typeof investigationsContract;
	live: typeof liveContract;
	recommendations: typeof recommendationsContract;
	projectImport: typeof projectImportContract;
	repositories: typeof repositoriesContract;
	runWorkspaces: typeof runWorkspacesContract;
	schedules: typeof schedulesContract;
	services: typeof servicesContract;
	webhooks: typeof webhooksContract;
	events: typeof eventsContract;
	timeline: typeof timelineContract;
	integrations: typeof integrationsContract;
	agents: typeof agentsContract;
	settings: typeof settingsContract;
	sources: typeof sourcesContract;
	setup: typeof setupContract;
	operator: typeof operatorContract;
	instance: typeof instanceContract;
	pairing: typeof pairingContract;
	push: typeof pushContract;
	terminal: typeof terminalContract;
	threads: typeof threadsContract;
	prSubscriptions: typeof prSubscriptionsContract;
	threadTree: typeof threadTreeContract;
	usage: typeof usageContract;
};

export const contract: Contract = {
	alerts: alertsContract,
	browser: browserContract,
	attention: attentionContract,
	changes: changesContract,
	drafts: draftsContract,
	references: referencesContract,
	fixes: fixesContract,
	impact: impactContract,
	incidents: incidentsContract,
	investigations: investigationsContract,
	live: liveContract,
	recommendations: recommendationsContract,
	projectImport: projectImportContract,
	repositories: repositoriesContract,
	runWorkspaces: runWorkspacesContract,
	schedules: schedulesContract,
	services: servicesContract,
	webhooks: webhooksContract,
	events: eventsContract,
	timeline: timelineContract,
	integrations: integrationsContract,
	agents: agentsContract,
	settings: settingsContract,
	sources: sourcesContract,
	setup: setupContract,
	operator: operatorContract,
	instance: instanceContract,
	pairing: pairingContract,
	push: pushContract,
	terminal: terminalContract,
	threads: threadsContract,
	prSubscriptions: prSubscriptionsContract,
	threadTree: threadTreeContract,
	usage: usageContract,
};
