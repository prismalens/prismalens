// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Module } from "@nestjs/common";
import { HarnessModule } from "../../core/harness/harness.module.js";
import { CommandsModule } from "../commands/commands.module.js";
import { CronModule } from "../cron/cron.module.js";
import { THREAD_WATCHES } from "../gateway/tools/watches.js";
import { ImagesModule } from "../images/images.module.js";
import { IntegrationsModule } from "../integrations/integrations.module.js";
import { InvestigationsModule } from "../investigations/investigations.module.js";
import { WORK_ITEMS } from "../references/work-items.provider.js";
import { RepositoriesModule } from "../repositories/repositories.module.js";
import { RunWorkspacesModule } from "../run-workspaces/run-workspaces.module.js";
import { FixThreadsService } from "./fix-threads.service.js";
import { GitActionsService } from "./git-actions.service.js";
import { LinksService } from "./links.service.js";
import { PrFeedService } from "./pr-feed.service.js";
import { PrSubscriptionsService } from "./pr-subscriptions/pr-subscriptions.service.js";
import { PrSubscriptionsController } from "./pr-subscriptions.controller.js";
import { PullRequestsService } from "./pull-requests.service.js";
import { RemoteBranchesService } from "./remote-branches.service.js";
import { RewindService } from "./rewind.service.js";
import { ThreadBatchService } from "./thread-batch.service.js";
import { ThreadContextService } from "./thread-context.service.js";
import { ThreadContextSettingsController } from "./thread-context-settings.controller.js";
import { ThreadGroupsController } from "./thread-groups.controller.js";
import { ThreadGroupsService } from "./thread-groups.service.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";
import { ThreadMenuService } from "./thread-menu.service.js";
import { ThreadRootsService } from "./thread-roots.service.js";
import { ThreadStatusService } from "./thread-status.service.js";
import { ThreadWatchesService } from "./thread-watches.service.js";
import { ThreadsController } from "./threads.controller.js";
import { ThreadsService } from "./threads.service.js";

/** Project, service and no-subject threads (#1020); DispatchModule is global. */
@Module({
	imports: [
		InvestigationsModule,
		HarnessModule,
		IntegrationsModule,
		RunWorkspacesModule,
		ImagesModule,
		CronModule,
		RepositoriesModule,
		CommandsModule,
	],
	controllers: [
		ThreadsController,
		ThreadContextSettingsController,
		PrSubscriptionsController,
		ThreadGroupsController,
	],
	providers: [
		GitActionsService,
		ThreadsService,
		PullRequestsService,
		ThreadContextService,
		LinksService,
		ThreadWatchesService,
		PrFeedService,
		PrSubscriptionsService,
		RemoteBranchesService,
		ThreadLifecycleService,
		ThreadStatusService,
		ThreadGroupsService,
		ThreadMenuService,
		ThreadRootsService,
		ThreadBatchService,
		FixThreadsService,
		RewindService,
		{ provide: THREAD_WATCHES, useExisting: ThreadWatchesService },
		{ provide: WORK_ITEMS, useExisting: PullRequestsService },
	],
	exports: [
		PullRequestsService,
		ThreadsService,
		ThreadWatchesService,
		PrFeedService,
		PrSubscriptionsService,
		ThreadLifecycleService,
		ThreadBatchService,
		ThreadStatusService,
		RewindService,
		THREAD_WATCHES,
		WORK_ITEMS,
	],
})
export class ThreadsModule {}
