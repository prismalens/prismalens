// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

/** Starts services one after another, as the app does; what it answers ends them, the last first. */
export async function started(
	...services: { lifetime: Effect.Effect<void, never, Scope.Scope> }[]
): Promise<() => Promise<void>> {
	const scope = Scope.makeUnsafe();
	for (const service of services)
		await Effect.runPromise(Scope.provide(service.lifetime, scope));
	return () => Effect.runPromise(Scope.close(scope, Exit.void));
}
