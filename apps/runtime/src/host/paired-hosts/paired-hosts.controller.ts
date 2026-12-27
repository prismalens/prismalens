// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { All, Controller, Param, Req, Res } from "@nestjs/common";
import { Implement, implement } from "@orpc/nest";
import { hostsContract, STREAM_BEAT_MS } from "@prismalens/wire";
import type { Request, Response } from "express";
import { withBeat } from "../../transport/live/beat.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import { Access, PartOfPreview } from "../access/route-access.js";
import { hostChanges } from "./host-changes.js";
import { PairedHostsService } from "./paired-hosts.service.js";
import { relay } from "./relay.js";

@Controller()
export class PairedHostsController {
	constructor(private readonly hosts: PairedHostsService) {}

	@Implement(hostsContract)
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

/** Any paired device reaches it; `relay` then holds the request to the level of the route it names. */
@PartOfPreview("paired-hosts")
@Controller("hosts")
export class HostRelayController {
	constructor(private readonly hosts: PairedHostsService) {}

	@All(":id/*path")
	@Access("view")
	async pass(
		@Param("id") id: string,
		@Req() req: Request,
		@Res() res: Response,
	): Promise<void> {
		await relay(this.hosts, id, req, res);
	}
}
