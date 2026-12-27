// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller, Get } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Public } from "../host/access/public.decorator.js";
import { EnvironmentVariables } from "../host/config/index.js";
import { resolveServiceVersion } from "../shared/utils/service-version.js";

@Public()
@Controller()
export class AppController {
	constructor(readonly _configService: ConfigService<EnvironmentVariables>) {}

	@Get()
	root(): {
		name: string;
		version: string;
		docs: string;
	} {
		return {
			name: "PrismaLens API",
			version: resolveServiceVersion(),
			docs: "/api",
		};
	}
}
