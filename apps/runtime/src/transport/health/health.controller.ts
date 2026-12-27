// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Public } from "../../host/access/public.decorator.js";
import * as clock from "../../host/clock.js";
import { EnvironmentVariables } from "../../host/config/index.js";
import {
	type TelemetryChoiceState,
	TelemetryService,
} from "../../host/telemetry/telemetry.service.js";
import { HttpError } from "../../shared/utils/http-error.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { Plain } from "../http/route.js";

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
@Injectable()
export class HealthController {
	constructor(
		readonly _configService: ConfigService<EnvironmentVariables>,
		private readonly telemetry: TelemetryService,
		private readonly prisma: PrismaService,
	) {}

	@Plain("GET", "/health", undefined, { root: true })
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
	@Plain("GET", "/health/ready", undefined, { root: true })
	async ready(): Promise<{ ready: boolean }> {
		try {
			await this.prisma
				.$queryRaw`SELECT count(*) AS n FROM "_prisma_migrations"`;
		} catch {
			throw new HttpError(503, { ready: false });
		}
		return { ready: true };
	}

	@Plain("GET", "/health/live", undefined, { root: true })
	live(): { live: boolean } {
		return { live: true };
	}
}
