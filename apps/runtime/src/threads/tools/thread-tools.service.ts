// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import type { HarnessTool } from "../../integrations/harness/index.js";
import type { GatewayService } from "../../transport/gateway/gateway.service.js";
import {
	type ThreadAnswers,
	threadToolset,
} from "../../transport/gateway/tools/index.js";
import type { ThreadTreeService } from "../tree/thread-tree.service.js";
import type { ThreadCaller } from "./caller.js";
import type { InsideCallers } from "./inside-callers.service.js";
import { Kept, type ThreadSet } from "./kept.js";
import type { ProjectAdding } from "./project-adding.service.js";
import type { ThreadBatching } from "./thread-batching.service.js";
import type { ThreadCatalog } from "./thread-catalog.service.js";
import type { ThreadListing } from "./thread-listing.service.js";
import type { ThreadReading } from "./thread-reading.service.js";
import type { ThreadStarting } from "./thread-starting.service.js";
import type { ThreadStopping } from "./thread-stopping.service.js";
import type { ThreadWaits } from "./thread-waits.service.js";

/** One set of answers behind the thread tools, for the gateway's runs and for connected apps. */
export class ThreadTools {
	private readonly sets = new Kept<ThreadSet>("s");
	private readonly answers: ThreadAnswers;

	constructor(
		private readonly gateway: GatewayService,
		private readonly tree: ThreadTreeService,
		private readonly callers: InsideCallers,
		private readonly waits: ThreadWaits,
		catalog: ThreadCatalog,
		listing: ThreadListing,
		reading: ThreadReading,
		starting: ThreadStarting,
		stopping: ThreadStopping,
		batching: ThreadBatching,
		projects: ProjectAdding,
	) {
		this.answers = {
			run: (runId) => callers.of(runId),
			catalog: (caller, input) => catalog.show(caller, input),
			list: (caller, input, signal) =>
				listing.list(caller, this.sets, input, signal),
			read: (caller, input) => reading.read(caller, input),
			wait: (caller, input, signal) => waits.wait(caller, input, signal),
			start: (caller, input) => starting.start(caller, input),
			send: (caller, input) => starting.send(caller, input),
			stop: (caller, input, ctx) =>
				stopping.stop(caller, this.sets, input, ctx),
			stopUnasked: (caller, input) =>
				stopping.unasked(caller, this.sets, input),
			stopCard: (caller, input) => stopping.card(caller, this.sets, input),
			batch: (caller, input, ctx) => batching.run(caller, input, ctx),
			batchCard: (caller, input) => batching.card(caller, input),
			addProject: (caller, input) => projects.add(caller, input),
		};
	}

	/** The gateway and the tree are built first and depend on neither this nor its services. */
	readonly lifetime = Effect.sync(() => {
		this.gateway.bindThreads(this.answers);
		this.tree.canRead = (runId, threadId) =>
			this.callers.canRead(runId, threadId);
		this.tree.sweepWaits = () => this.waits.sweep();
	});

	/** The thread tools as one connected app gets them. */
	outside(caller: ThreadCaller): HarnessTool[] {
		return threadToolset(() => this.answers, caller);
	}
}
