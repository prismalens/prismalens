// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AsyncLocalStorage } from "node:async_hooks";
import { atStop } from "./lifetime.js";

/** Why work that comes during or after the stop is refused. */
export class StoppingError extends Error {
	constructor() {
		super("PrismaLens is stopping");
		this.name = "StoppingError";
	}
}

/** Work a stop waits for. Once the stop begins, only what accepted work itself asks for is still taken. */
export class Accepted {
	private readonly within = new AsyncLocalStorage<{ live: boolean }>();
	private readonly open = new Set<Promise<unknown>>();
	private stopping = false;

	/** `waiting` hears how much is still open when the stop begins, if any is. */
	constructor(private readonly waiting: (count: number) => void) {}

	run<T>(work: () => Promise<T>): Promise<T> {
		// Work left running by an ended piece still carries that piece, so `live` decides.
		if (this.stopping && !this.within.getStore()?.live)
			return Promise.reject(new StoppingError());
		const piece = { live: true };
		const done = this.within
			.run(piece, async () => work())
			.finally(() => {
				piece.live = false;
				this.open.delete(done);
			});
		this.open.add(done);
		return done;
	}

	/** No limit of its own: the process's stop deadline ends a wait that never does. */
	readonly lifetime = atStop(async () => {
		this.stopping = true;
		if (this.open.size) this.waiting(this.open.size);
		while (this.open.size) await Promise.allSettled(this.open);
	});
}
