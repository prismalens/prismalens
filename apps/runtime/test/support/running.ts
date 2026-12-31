// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type Lifetime, Running } from "../../src/host/lifetime.js";

interface Living {
	lifetime: Lifetime;
}

const runs = new WeakMap<Living, Running>();

/** Starts one service as PrismaLens does; a second start is a restart. Work that waits on nothing is done on return. */
export function startService(service: Living): Promise<void> {
	const before = runs.get(service);
	const run = new Running(service.lifetime);
	runs.set(service, run);
	return before ? before.stop().then(() => run.start()) : run.start();
}

/** Ends what `startService` began. */
export function stopService(service: Living): Promise<void> {
	const run = runs.get(service);
	if (!run) throw new Error("This service never started");
	return run.stop();
}
