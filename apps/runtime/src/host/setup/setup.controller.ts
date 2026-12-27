// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { type SetupStep, setupContract } from "@prismalens/wire";
import { HarnessService } from "../../agents/harness/harness.service.js";
import { implement } from "../../shared/utils/implement.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { contract, type HttpFace } from "../../transport/http/route.js";

/**
 * The on-ramp status behind the empty-state hints. Nothing here gates the
 * app: there is no account. It returns booleans only, never a
 * provider name, a checkout path or a count.
 */
@Injectable()
export class SetupController {
	static readonly http: HttpFace<SetupController> = {
		routes: { setup: contract },
	};

	constructor(
		private readonly prisma: PrismaService,
		private readonly harnessService: HarnessService,
	) {}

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
