// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import {
	getAppDataDir,
	getConfig,
	resolvePort,
} from "../../host/config/index.js";
import { type HttpFace, plain } from "../http/route.js";
import { buildOpenApiSpec } from "./build-spec.js";

@Injectable()
export class OpenAPIController {
	static readonly http: HttpFace<OpenAPIController> = {
		routes: { getOpenAPISpec: plain("GET", "/openapi.json") },
	};

	private cachedSpec: object | null = null;

	async getOpenAPISpec() {
		if (this.cachedSpec) {
			return this.cachedSpec;
		}

		const { PRISMALENS_PROTOCOL, PRISMALENS_HOST } = getConfig();
		const spec = await buildOpenApiSpec([
			{
				url: `${PRISMALENS_PROTOCOL}://${PRISMALENS_HOST}:${resolvePort(process.env, getAppDataDir())}/api`,
				description: "Current server",
			},
			{ url: "/api", description: "Relative path" },
		]);

		this.cachedSpec = spec;
		return spec;
	}
}
