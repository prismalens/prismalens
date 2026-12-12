// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EnvironmentVariables } from "@prismalens/config";
import { Public } from "../../core/auth/public.decorator.js";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	type TelemetryChoiceState,
	TelemetryService,
} from "../../core/telemetry/telemetry.service.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";

interface HealthResponse {
	status: "ok" | "degraded" | "error";
	timestamp: string;
	version: string;
	services: {
		api: boolean;
	};
	/**
	 * Usage data: `unset` until the user chooses, so `pl up` says how to choose.
	 * Carries the state of a preference, no identifier and no install id.
	 */
	telemetry: TelemetryChoiceState;
}

@Public()
@Controller("health")
export class HealthController {
	constructor(
		readonly _configService: ConfigService<EnvironmentVariables>,
		private readonly telemetry: TelemetryService,
		private readonly prisma: PrismaService,
	) {}

	@Get()
	async health(): Promise<HealthResponse> {
		const telemetry = await this.telemetry
			.choiceState()
			.catch((): TelemetryChoiceState => "off");
		return {
			status: "ok",
			timestamp: clock.date().toISOString(),
			version: resolveServiceVersion(),
			services: {
				api: true,
			},
			telemetry,
		};
	}

	/** Ready once the database answers a read of its migration ledger; 503 otherwise. */
	@Get("ready")
	async ready(): Promise<{ ready: boolean }> {
		try {
			await this.prisma
				.$queryRaw`SELECT count(*) AS n FROM "_prisma_migrations"`;
		} catch {
			throw new ServiceUnavailableException({ ready: false });
		}
		return { ready: true };
	}

	@Get("live")
	live(): { live: boolean } {
		return { live: true };
	}
}
