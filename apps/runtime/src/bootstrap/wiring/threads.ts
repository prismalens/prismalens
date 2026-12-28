// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { BrowserHostService } from "../../host/browser/browser-host.service.js";
import { DesktopBrowser } from "../../host/browser/desktop-browser.js";
import { ProjectImportService } from "../../projects/repositories/import/project-import.service.js";
import { ProjectSettingsService } from "../../projects/repositories/project-settings.service.js";
import { RepositoriesService } from "../../projects/repositories/repositories.service.js";
import { RepositoryIconService } from "../../projects/repositories/repository-icon.service.js";
import { AttentionService } from "../../threads/attention/attention.service.js";
import { CronMessagesService } from "../../threads/cron-messages.service.js";
import { FixThreadsService } from "../../threads/fix-threads.service.js";
import { GitActionsService } from "../../threads/git-actions.service.js";
import { IssueLinksService } from "../../threads/issue-links.service.js";
import { LinksService } from "../../threads/links.service.js";
import { PrFeedService } from "../../threads/pr-feed.service.js";
import { PrSubscriptionsService } from "../../threads/pr-subscriptions/pr-subscriptions.service.js";
import { PullRequestsService } from "../../threads/pull-requests.service.js";
import { MessagesProvider } from "../../threads/references/citations.js";
import { ReferencesService } from "../../threads/references/references.service.js";
import { WorkItemsProvider } from "../../threads/references/work-items.provider.js";
import { RemoteBranchesService } from "../../threads/remote-branches.service.js";
import { RewindService } from "../../threads/rewind.service.js";
import { ThreadBatchService } from "../../threads/thread-batch.service.js";
import { ThreadContextService } from "../../threads/thread-context.service.js";
import { ThreadGroupsService } from "../../threads/thread-groups.service.js";
import { ThreadLifecycleService } from "../../threads/thread-lifecycle.service.js";
import { ThreadMenuService } from "../../threads/thread-menu.service.js";
import { ThreadRootsService } from "../../threads/thread-roots.service.js";
import { ThreadStatusService } from "../../threads/thread-status.service.js";
import { ThreadWatchesService } from "../../threads/thread-watches.service.js";
import { ThreadsService } from "../../threads/threads.service.js";
import { InsideCallers } from "../../threads/tools/inside-callers.service.js";
import { ProjectAdding } from "../../threads/tools/project-adding.service.js";
import { ThreadBatching } from "../../threads/tools/thread-batching.service.js";
import { ThreadCatalog } from "../../threads/tools/thread-catalog.service.js";
import { ThreadFacts } from "../../threads/tools/thread-facts.service.js";
import { ThreadListing } from "../../threads/tools/thread-listing.service.js";
import { ThreadReading } from "../../threads/tools/thread-reading.service.js";
import { ThreadStarting } from "../../threads/tools/thread-starting.service.js";
import { ThreadStopping } from "../../threads/tools/thread-stopping.service.js";
import { ThreadTools } from "../../threads/tools/thread-tools.service.js";
import { ThreadWaits } from "../../threads/tools/thread-waits.service.js";
import { PendingActionsService } from "../../threads/tree/pending-actions.service.js";
import { ProposalsService } from "../../threads/tree/proposals.service.js";
import { ThreadTreeService } from "../../threads/tree/thread-tree.service.js";
import { TreeGateway } from "../../threads/tree/tree-gateway.service.js";
import { TreeIo } from "../../threads/tree/tree-io.service.js";
import { ConnectedAppsService } from "../../transport/tool-clients/connected-apps.service.js";
import { OutsideAdmission } from "../../transport/tool-clients/outside-admission.service.js";
import { OutsideAppsService } from "../../transport/tool-clients/outside-apps.service.js";
import { OutsideCallers } from "../../transport/tool-clients/outside-callers.service.js";
import { ToolClientsService } from "../../transport/tool-clients/tool-clients.service.js";
import type { Agents } from "./agents.js";
import type { Host } from "./host.js";
import type { Runs } from "./runs.js";

/** What a person, an agent or a connected app does with threads. */
export function buildThreads(
	{ prisma, bus, telemetry, images, http, previews }: Host,
	{ repoSource, harness, usage }: Agents,
	{
		dispatch,
		threadRuns,
		threadQueue,
		threadCommands,
		gitCredentials,
		runWorkspaces,
		asks,
		threadWindow,
		threadSearch,
		wakes,
		attachments,
		drafts,
		sessions,
		inbox,
		streamRelay,
		gateway,
		schedules,
	}: Runs,
) {
	const desktopBrowser = new DesktopBrowser();
	const browser = new BrowserHostService(
		prisma,
		undefined,
		desktopBrowser,
		dispatch,
	);
	const threadLifecycle = new ThreadLifecycleService(
		prisma,
		dispatch,
		threadRuns,
		bus,
		threadQueue,
		threadCommands,
	);
	const repositories = new RepositoriesService(
		prisma,
		repoSource,
		gitCredentials,
		telemetry,
		threadLifecycle,
		runWorkspaces,
	);
	const repositoryIcons = new RepositoryIconService(
		prisma,
		images,
		gitCredentials,
	);
	const projectImport = new ProjectImportService(prisma, repositories);
	const projectSettings = new ProjectSettingsService(
		prisma,
		runWorkspaces,
		repoSource,
		repositoryIcons,
	);
	const threadStatus = new ThreadStatusService(prisma, asks);
	const attention = new AttentionService(prisma, threadStatus, threadWindow);
	const pullRequests = new PullRequestsService(
		prisma,
		gitCredentials,
		threadRuns,
		undefined,
		images,
		bus,
		dispatch,
	);
	const references = new ReferencesService(prisma, [
		new MessagesProvider(() => threadSearch),
		new WorkItemsProvider(() => pullRequests),
	]);
	const cronMessages = new CronMessagesService(prisma, threadWindow, wakes);
	const gitActions = new GitActionsService(
		prisma,
		gitCredentials,
		pullRequests,
		dispatch,
	);
	const threads = new ThreadsService(
		prisma,
		threadRuns,
		dispatch,
		harness,
		attachments,
		drafts,
		references,
		pullRequests,
		threadLifecycle,
		threadStatus,
		projectSettings,
	);
	const issueLinks = new IssueLinksService(prisma, pullRequests);
	const threadContext = new ThreadContextService(
		prisma,
		pullRequests,
		runWorkspaces,
	);
	const links = new LinksService(prisma, images);
	const prSubscriptions = new PrSubscriptionsService(
		prisma,
		pullRequests,
		wakes,
		sessions,
		dispatch,
		threadRuns,
		bus,
		inbox,
	);
	const threadWatches = new ThreadWatchesService(
		prisma,
		pullRequests,
		wakes,
		prSubscriptions,
		bus,
		gitActions,
	);
	const prFeed = new PrFeedService(pullRequests, prSubscriptions);
	const remoteBranches = new RemoteBranchesService(prisma);
	const threadGroups = new ThreadGroupsService(prisma, threads, threadStatus);
	const threadMenu = new ThreadMenuService(
		prisma,
		threads,
		threadRuns,
		attachments,
	);
	const threadRoots = new ThreadRootsService(prisma, dispatch);
	const threadBatch = new ThreadBatchService(
		prisma,
		threads,
		threadLifecycle,
		threadRuns,
		dispatch,
	);
	const fixThreads = new FixThreadsService(prisma, pullRequests, threads);
	const rewind = new RewindService(
		prisma,
		dispatch,
		threadRuns,
		harness,
		attachments,
		bus,
		references,
	);
	const treeIo = new TreeIo(prisma, dispatch, threadRuns, streamRelay, inbox);
	const pendingActions = new PendingActionsService(prisma, treeIo, asks);
	const insideCallers = new InsideCallers(prisma, pendingActions);
	const threadFacts = new ThreadFacts(prisma, threadStatus, threads);
	const threadCatalog = new ThreadCatalog(prisma, harness, usage);
	const threadListing = new ThreadListing(prisma, threadFacts, threadSearch);
	const threadReading = new ThreadReading(
		prisma,
		threadFacts,
		asks,
		pullRequests,
	);
	const threadTree = new ThreadTreeService(
		prisma,
		threads,
		dispatch,
		threadRuns,
		pendingActions,
		treeIo,
		inbox,
		threadStatus,
		rewind,
	);
	const threadWaits = new ThreadWaits(
		prisma,
		threadFacts,
		insideCallers,
		treeIo,
		threadTree,
	);
	const threadStarting = new ThreadStarting(threadFacts);
	const threadStopping = new ThreadStopping(
		prisma,
		threadFacts,
		threadRuns,
		dispatch,
		pendingActions,
	);
	const threadBatching = new ThreadBatching(
		threadFacts,
		insideCallers,
		threadBatch,
	);
	const threadTools = new ThreadTools(
		gateway,
		threadTree,
		insideCallers,
		threadWaits,
		threadCatalog,
		threadListing,
		threadReading,
		threadStarting,
		threadStopping,
		threadBatching,
		new ProjectAdding(repositories),
	);
	const proposals = new ProposalsService(
		prisma,
		treeIo,
		repositories,
		schedules,
	);
	const treeGateway = new TreeGateway(
		gateway,
		threadTree,
		pendingActions,
		proposals,
		threadCommands,
	);
	const toolClients = new ToolClientsService(prisma);
	const outsideAdmission = new OutsideAdmission(
		prisma,
		threads,
		dispatch,
		harness,
		threadRuns,
	);
	const outsideCallers = new OutsideCallers(
		prisma,
		toolClients,
		outsideAdmission,
	);
	const outsideApps = new OutsideAppsService(
		prisma,
		toolClients,
		http,
		outsideAdmission,
		outsideCallers,
		threadTools,
		previews,
		dispatch,
	);
	const connectedApps = new ConnectedAppsService(
		prisma,
		outsideApps,
		harness,
		outsideAdmission,
	);
	return {
		desktopBrowser,
		browser,
		threadLifecycle,
		repositories,
		repositoryIcons,
		projectImport,
		projectSettings,
		threadStatus,
		attention,
		pullRequests,
		references,
		cronMessages,
		gitActions,
		threads,
		issueLinks,
		threadContext,
		links,
		prSubscriptions,
		threadWatches,
		prFeed,
		remoteBranches,
		threadGroups,
		threadMenu,
		threadRoots,
		threadBatch,
		fixThreads,
		rewind,
		treeIo,
		pendingActions,
		insideCallers,
		threadFacts,
		threadCatalog,
		threadListing,
		threadReading,
		threadTree,
		threadWaits,
		threadStarting,
		threadStopping,
		threadBatching,
		threadTools,
		proposals,
		treeGateway,
		toolClients,
		outsideAdmission,
		outsideCallers,
		outsideApps,
		connectedApps,
	};
}

export type Threads = ReturnType<typeof buildThreads>;
