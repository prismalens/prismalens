// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { hostsContract, STREAM_BEAT_MS } from "@prismalens/wire";
import type { Request, Response } from "express";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace, plain } from "../../transport/http/route.js";
import { writes } from "../../transport/http/throttle.js";
import { withBeat } from "../../transport/live/beat.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import type { OperatorResolver } from "../access/operator.resolver.js";
import { hostChanges } from "./host-changes.js";
import type { PairedHostsService } from "./paired-hosts.service.js";
import { relay } from "./relay.js";

export class PairedHostsController {
	static readonly http: HttpFace<PairedHostsController> = {
		preview: "paired-hosts",
		throttle: writes,
		routes: { hostRoutes: contract },
	};

	constructor(private readonly hosts: PairedHostsService) {}

	hostRoutes() {
		return {
			list: implement(hostsContract.list).handler(() => this.hosts.list()),
			check: implement(hostsContract.check).handler(({ input }) =>
				this.hosts.check(input.id),
			),
			changes: implement(hostsContract.changes).handler(({ input, signal }) =>
				withBeat(
					hostChanges(this.hosts, liveChanges, input.after ?? {}, signal),
					STREAM_BEAT_MS,
					signal,
					() => ({ beat: true as const }),
				),
			),
			pair: implement(hostsContract.pair).handler(({ input }) =>
				this.hosts.pair(input.link, input.name),
			),
			rename: implement(hostsContract.rename).handler(({ input }) =>
				this.hosts.rename(input.id, input.name),
			),
			remove: implement(hostsContract.remove).handler(async ({ input }) => {
				await this.hosts.remove(input.id);
				return { removed: true as const };
			}),
		};
	}
}

/** Any paired device reaches it; `relay` then holds the request to what the route it names takes. */
export class HostRelayController {
	static readonly http: HttpFace<HostRelayController> = {
		preview: "paired-hosts",
		throttle: writes,
		routes: {
			pass: plain(
				"ALL",
				"/hosts/:id/*path",
				(req, res) => [req.params.id, req, res],
				{ access: "view" },
			),
		},
	};

	constructor(
		private readonly hosts: PairedHostsService,
		private readonly operators: OperatorResolver,
	) {}

	async pass(id: string, req: Request, res: Response): Promise<void> {
		const device = req.operator?.device;
		await relay(this.hosts, id, req, res, {
			scopes: device?.scopes ?? [],
			holdsKey: device !== undefined && this.operators.holdsKey(req, device),
		});
	}
}
