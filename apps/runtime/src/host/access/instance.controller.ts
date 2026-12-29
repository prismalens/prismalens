// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { instanceContract } from "@prismalens/wire";
import { implement } from "../../shared/utils/implement.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { contract, type HttpFace } from "../../transport/http/route.js";
import { SERVER_API_VERSION } from "../config/index.js";
import { InstanceIdentity } from "./instance-identity.js";

/** Public and minimal (#763): anything more belongs behind pairing. */
@Injectable()
export class InstanceController {
	static readonly http: HttpFace<InstanceController> = {
		open: true,
		routes: { instanceRoutes: contract },
	};

	constructor(private readonly instance: InstanceIdentity) {}

	instanceRoutes() {
		return {
			get: implement(instanceContract.get).handler(() => ({
				instanceId: this.instance.instanceId,
				version: resolveServiceVersion(),
				apiVersion: SERVER_API_VERSION,
			})),
		};
	}
}
