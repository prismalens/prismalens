// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
import { type SetupStep, setupContract } from "@prismalens/wire";
import { HarnessService } from "../../agents/harness/harness.service.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";

/**
 * The on-ramp status behind the empty-state hints. Nothing here gates the
 * app: there is no account. It returns booleans only, never a
 * provider name, a checkout path or a count.
 */
@Controller()
export class SetupController {
	constructor(
		private readonly prisma: PrismaService,
		private readonly harnessService: HarnessService,
	) {}

	@Implement(setupContract)
	setup() {
		return {
			// GET /setup/status
			getStatus: implement(setupContract.getStatus).handler(async () => {
				// "Configured" means the ACTIVE provider is runnable, not that some
				// key exists.
				const [aiProvider, projects] = await Promise.all([
					this.harnessService.resolveSelection().then((s) => s.runnable),
					this.prisma.repository.count({ where: { removedAt: null } }),
				]);
				const steps = {
					aiProvider,
					codeLocation: projects > 0,
				};
				// currentStep is the first incomplete step, in the contract's enum
				// order.
				let currentStep: SetupStep = "complete";
				if (!steps.aiProvider) currentStep = "ai_provider";
				else if (!steps.codeLocation) currentStep = "code_location";
				return { steps, currentStep };
			}),
		};
	}
}
