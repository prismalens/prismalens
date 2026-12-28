// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AgentChannels } from "../../agents/harness/agent-channels.js";
import {
	AgentInstallService,
	qualifyAgent,
} from "../../agents/harness/agent-install.service.js";
import { AgentInstanceService } from "../../agents/harness/agent-instance.service.js";
import { AgentSetupService } from "../../agents/harness/agent-setup.service.js";
import { AgentUpdatesService } from "../../agents/harness/agent-updates.service.js";
import { HarnessService } from "../../agents/harness/harness.service.js";
import { HarnessModelsService } from "../../agents/harness/harness-models.service.js";
import { HarnessProbeService } from "../../agents/harness/harness-probe.service.js";
import {
	HarnessRefreshService,
	harnessRefreshPort,
} from "../../agents/harness/harness-refresh.service.js";
import { RepoSourceService } from "../../agents/harness/repo-source.service.js";
import { ThreadNamerService } from "../../agents/harness/thread-namer.service.js";
import { harnessLimitSource } from "../../agents/usage/limit-reads.js";
import { PriceRefreshService } from "../../agents/usage/price-refresh.service.js";
import { UsageService } from "../../agents/usage/usage.service.js";
import { homePaths } from "../../host/config/index.js";
import { updateChecksOn } from "../../host/settings/update.service.js";
import type { Host } from "./host.js";

/** The coding agents a person has: their programs, sign-ins, models and usage. */
export function buildAgents({ prisma, credentials }: Host) {
	const agentChannels = new AgentChannels({
		home: homePaths().home,
		checksOn: () => updateChecksOn(prisma, process.env),
	});
	const agentInstalls = new AgentInstallService({
		home: homePaths().home,
		channels: agentChannels,
		qualify: qualifyAgent,
		// Asked per call: the harness service itself takes this one.
		launchSettings: async (id) => {
			const settings = await harness.getSettings();
			return {
				binaryPath: settings.binaryPaths?.[id],
				source: settings.agentSource?.[id],
			};
		},
		ownVersions: (id) => harness.ownVersions(id),
	});
	const harnessModels = new HarnessModelsService();
	const harnessProbe = new HarnessProbeService(harnessModels);
	const agentUpdates = new AgentUpdatesService(prisma);
	const agentInstances = new AgentInstanceService(prisma);
	const harness: HarnessService = new HarnessService(
		prisma,
		harnessModels,
		harnessProbe,
		credentials,
		agentUpdates,
		agentInstances,
		agentInstalls,
	);
	const repoSource = new RepoSourceService();
	const agentSetup = new AgentSetupService(
		prisma,
		harness,
		credentials,
		harnessModels,
	);
	const threadNamer = new ThreadNamerService(prisma, harness, harnessModels);
	const usage = new UsageService(
		prisma,
		harness,
		harnessLimitSource(harness, harnessModels),
	);
	const harnessRefresh = new HarnessRefreshService(
		harnessRefreshPort(harness, usage),
	);
	const priceRefresh = new PriceRefreshService(prisma);
	return {
		agentChannels,
		agentInstalls,
		harnessModels,
		harnessProbe,
		agentUpdates,
		agentInstances,
		harness,
		repoSource,
		agentSetup,
		threadNamer,
		usage,
		harnessRefresh,
		priceRefresh,
	};
}

export type Agents = ReturnType<typeof buildAgents>;
