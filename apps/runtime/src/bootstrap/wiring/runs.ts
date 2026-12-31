// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ManagedAgentsService } from "../../agents/harness/managed-agents.service.js";
import { CronService } from "../../automation/cron/cron.service.js";
import { SchedulesService } from "../../automation/schedules/schedules.service.js";
import { InboxService } from "../../automation/wakes/inbox.service.js";
import { SessionLifecycleService } from "../../automation/wakes/session-lifecycle.service.js";
import { WakesService } from "../../automation/wakes/wakes.service.js";
import { SettingsService } from "../../host/settings/settings.service.js";
import { UpdateService } from "../../host/settings/update.service.js";
import { GitCredentialService } from "../../integrations/api/git-credential.service.js";
import { HostRepositoriesService } from "../../integrations/api/host-repositories.service.js";
import { IntegrationsService } from "../../integrations/api/integrations.service.js";
import { SourcesService } from "../../integrations/api/sources.service.js";
import { TokenRefreshProcessor } from "../../integrations/api/token-refresh.processor.js";
import { RunWorkspacesService } from "../../projects/run-workspaces/run-workspaces.service.js";
import { AllowancesService } from "../../threads/asks/allowances.service.js";
import { AsksService } from "../../threads/asks/asks.service.js";
import { DraftsService } from "../../threads/composer/drafts.service.js";
import { DispatchService } from "../../threads/dispatch/dispatch.service.js";
import { ThreadQueue } from "../../threads/queue/thread-queue.js";
import { AttachmentsService } from "../../threads/runs/attachments.service.js";
import { StreamRelayService } from "../../threads/runs/stream-relay.service.js";
import { ThreadRunsService } from "../../threads/runs/thread-runs.service.js";
import { ThreadSearchService } from "../../threads/runs/thread-window/thread-search.service.js";
import { ThreadWindowService } from "../../threads/runs/thread-window/thread-window.service.js";
import { ToolAsksService } from "../../threads/runs/tool-asks.service.js";
import {
	type GatewayLinks,
	GatewayService,
} from "../../transport/gateway/gateway.service.js";
import { ToolServersService } from "../../transport/tool-servers/tool-servers.service.js";
import type { Agents } from "./agents.js";
import type { Host } from "./host.js";

/** What starts a thread's run and carries it: settings, git sign-ins, the queue and its wakes. */
export function buildRuns(
	{
		prisma,
		about,
		admission,
		bus,
		credentials,
		telemetry,
		http,
		instanceIdentity,
		previews,
		runtimeLifecycle,
	}: Host,
	{
		agentChannels,
		agentInstalls,
		harness,
		usage,
		repoSource,
		threadNamer,
		agentSetup,
	}: Agents,
	/** Built after the runs, so looked up per call. */
	later: Pick<GatewayLinks, "browser" | "watches">,
) {
	const settings = new SettingsService(prisma, () => dispatch);
	const managedAgents = new ManagedAgentsService(
		agentChannels,
		agentInstalls,
		harness,
		prisma,
		settings,
	);
	const update = new UpdateService(
		prisma,
		about,
		admission,
		agentInstalls,
		managedAgents,
	);
	const wakes = new WakesService(prisma);
	const threadRuns = new ThreadRunsService(prisma, settings);
	const streamRelay = new StreamRelayService(bus);
	const integrations = new IntegrationsService(prisma, credentials, telemetry);
	const tokenRefresh = new TokenRefreshProcessor(prisma, integrations);
	const gitCredentials = new GitCredentialService(
		prisma,
		credentials,
		integrations,
	);
	const hostRepositories = new HostRepositoriesService(gitCredentials);
	const sources = new SourcesService(
		prisma,
		integrations,
		gitCredentials,
		hostRepositories,
	);
	const gateway = new GatewayService(
		prisma,
		http,
		{
			toolAsks: () => toolAsks,
			cron: () => cron,
			usage: () => usage,
			...later,
		},
		previews,
	);
	const toolServers = new ToolServersService(
		agentSetup,
		gateway,
		instanceIdentity,
		prisma,
		credentials,
	);
	const runWorkspaces = new RunWorkspacesService(prisma, bus);
	const threadQueue = new ThreadQueue(prisma);
	const dispatch: DispatchService = new DispatchService(
		bus,
		streamRelay,
		threadRuns,
		harness,
		repoSource,
		prisma,
		gitCredentials,
		telemetry,
		gateway,
		runWorkspaces,
		runtimeLifecycle,
		admission,
		credentials,
		threadNamer,
		agentSetup,
		threadQueue,
	);
	const inbox = new InboxService(prisma, threadRuns, streamRelay);
	const sessions = new SessionLifecycleService(
		prisma,
		wakes,
		dispatch,
		harness,
		threadRuns,
		inbox,
	);
	const cron: CronService = new CronService(prisma, wakes, sessions);
	const schedules = new SchedulesService(
		prisma,
		dispatch,
		harness,
		runtimeLifecycle,
		sessions,
		cron,
	);
	const asks = new AsksService(prisma, dispatch, threadRuns, bus);
	const toolAsks: ToolAsksService = new ToolAsksService(
		prisma,
		asks,
		dispatch,
		threadRuns,
		credentials,
	);
	const allowances = new AllowancesService(prisma, dispatch);
	const threadWindow = new ThreadWindowService(prisma, asks);
	const threadSearch = new ThreadSearchService(prisma, threadWindow);
	const attachments = new AttachmentsService(prisma);
	const drafts = new DraftsService(prisma);
	return {
		settings,
		managedAgents,
		update,
		wakes,
		threadRuns,
		streamRelay,
		integrations,
		tokenRefresh,
		gitCredentials,
		hostRepositories,
		sources,
		gateway,
		toolServers,
		runWorkspaces,
		threadQueue,
		dispatch,
		inbox,
		sessions,
		cron,
		schedules,
		asks,
		toolAsks,
		allowances,
		threadWindow,
		threadSearch,
		attachments,
		drafts,
	};
}

export type Runs = ReturnType<typeof buildRuns>;
