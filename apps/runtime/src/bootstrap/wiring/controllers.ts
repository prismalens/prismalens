// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ManagedAgentsController } from "../../agents/harness/managed-agents.controller.js";
import { UsageController } from "../../agents/usage/usage.controller.js";
import { SchedulesController } from "../../automation/schedules/schedules.controller.js";
import { InstanceController } from "../../host/access/instance.controller.js";
import { OperatorController } from "../../host/access/operator.controller.js";
import {
	PairingController,
	PairingRedeemController,
} from "../../host/access/pairing.controller.js";
import { BrowserController } from "../../host/browser/browser.controller.js";
import {
	HostRelayController,
	PairedHostsController,
} from "../../host/paired-hosts/paired-hosts.controller.js";
import { PreviewsController } from "../../host/previews/previews.controller.js";
import { PushController } from "../../host/push/push.controller.js";
import { SettingsController } from "../../host/settings/settings.controller.js";
import { SetupController } from "../../host/setup/setup.controller.js";
import { IntegrationsController } from "../../integrations/api/integrations.controller.js";
import { ProjectImportController } from "../../projects/repositories/import/project-import.controller.js";
import { ProjectSettingsController } from "../../projects/repositories/project-settings.controller.js";
import { RepositoriesController } from "../../projects/repositories/repositories.controller.js";
import { RunWorkspacesController } from "../../projects/run-workspaces/run-workspaces.controller.js";
import { AllowancesController } from "../../threads/asks/allowances.controller.js";
import { AttentionController } from "../../threads/attention/attention.controller.js";
import {
	DraftsController,
	ReferencesController,
} from "../../threads/composer/composer.controller.js";
import { ThreadFilesController } from "../../threads/files/thread-files.controller.js";
import { ImagesController } from "../../threads/images/images.controller.js";
import { PrSubscriptionsController } from "../../threads/pr-subscriptions.controller.js";
import { ThreadRunsController } from "../../threads/runs/thread-runs.controller.js";
import { ThreadStreamController } from "../../threads/runs/thread-stream.controller.js";
import { ThreadContextSettingsController } from "../../threads/thread-context-settings.controller.js";
import { ThreadGroupsController } from "../../threads/thread-groups.controller.js";
import { ThreadsController } from "../../threads/threads.controller.js";
import { ThreadTreeController } from "../../threads/tree/thread-tree.controller.js";
import { GatewayController } from "../../transport/gateway/gateway.controller.js";
import { HealthController } from "../../transport/health/health.controller.js";
import { LiveController } from "../../transport/live/live.controller.js";
import { OpenAPIController } from "../../transport/openapi/openapi.controller.js";
import { TerminalController } from "../../transport/terminal/terminal.controller.js";
import {
	ToolClientsController,
	ToolClientsSignInController,
} from "../../transport/tool-clients/tool-clients.controller.js";
import {
	ToolServersController,
	ToolServersOpenController,
} from "../../transport/tool-servers/tool-servers.controller.js";
import { AppController } from "../app.controller.js";
import type { Services } from "./services.js";

/**
 * Every controller. Of two routes that rank alike Express tries the one declared first here, so the
 * order is behaviour.
 */
export function buildControllers(s: Services): readonly object[] {
	return [
		new AppController(),
		new InstanceController(s.instanceIdentity),
		new OperatorController(s.operators, s.instanceIdentity),
		new PairingController(s.prisma, s.deviceConnections),
		new PairingRedeemController(s.prisma, s.instanceIdentity),
		new PairedHostsController(s.pairedHosts),
		new HostRelayController(s.pairedHosts, s.operators),
		new SetupController(s.prisma, s.harness),
		new ManagedAgentsController(s.managedAgents, s.harness),
		new SettingsController(
			s.settings,
			s.harness,
			s.telemetry,
			s.update,
			s.diagnostics,
			s.harnessRefresh,
			s.agentSetup,
			s.previews,
		),
		new UsageController(s.usage, s.prisma),
		new IntegrationsController(
			s.integrations,
			s.gitCredentials,
			s.sources,
			s.hostRepositories,
			s.images,
		),
		new ImagesController(s.images),
		new PreviewsController(s.previews),
		new HealthController(s.telemetry, s.prisma),
		new ThreadRunsController(
			s.threadRuns,
			s.dispatch,
			s.telemetry,
			s.attachments,
			s.harness,
			s.asks,
			s.drafts,
			s.references,
			s.sessions,
			s.toolAsks,
			s.threadWindow,
			s.threadSearch,
			s.allowances,
		),
		new ThreadStreamController(s.streamRelay, s.threadRuns, s.threadWindow),
		new ThreadFilesController(s.prisma),
		new AllowancesController(s.allowances),
		new DraftsController(s.drafts),
		new ReferencesController(s.references),
		new GatewayController(s.gateway),
		new RunWorkspacesController(s.runWorkspaces),
		new LiveController(),
		new SchedulesController(s.schedules),
		new RepositoriesController(s.repositories, s.repositoryIcons),
		new ProjectSettingsController(s.projectSettings),
		new ProjectImportController(s.projectImport),
		new TerminalController(s.terminal, s.prisma),
		new ThreadsController(
			s.threads,
			s.attachments,
			s.threadContext,
			s.pullRequests,
			s.links,
			s.prFeed,
			s.cron,
			s.threadLifecycle,
			s.threadSearch,
			s.threadMenu,
			s.threadStatus,
			s.threadNamer,
			s.fixThreads,
			s.rewind,
			s.gitActions,
			s.threadRoots,
			s.issueLinks,
			s.cronMessages,
		),
		new ThreadContextSettingsController(s.prisma),
		new PrSubscriptionsController(s.prSubscriptions),
		new ThreadGroupsController(s.threadGroups),
		new ThreadTreeController(s.threadTree, s.proposals, s.treeSettings),
		new ToolClientsController(
			s.connectedApps,
			s.outsideApps,
			s.toolClients,
			s.outsideAdmission,
		),
		new ToolClientsSignInController(s.connectedApps, s.operators),
		new ToolServersController(s.toolServers),
		new ToolServersOpenController(s.toolServers),
		new BrowserController(s.browser, s.operators),
		new PushController(s.push),
		new AttentionController(s.attention),
		new OpenAPIController(),
	];
}
