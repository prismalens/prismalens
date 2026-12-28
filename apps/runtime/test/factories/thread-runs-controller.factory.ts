// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AsksService } from "../../src/threads/asks/asks.service.js";
import { ThreadRunsController } from "../../src/threads/runs/thread-runs.controller.js";
import { telemetryStub } from "./telemetry.factory.js";

type Deps = ConstructorParameters<typeof ThreadRunsController>;
type AskDeps = ConstructorParameters<typeof AsksService>;

export interface ThreadRunsControllerSeams {
	threadRuns: object;
	dispatch: object;
	attachments?: object;
	harness?: object;
	sessions?: object;
	asks?: AsksService;
	allowances?: Deps[12];
}

/** Asks answered straight through `dispatch`, with no row and no event log behind them. */
export function asksThrough(dispatch: object): AsksService {
	return new AsksService(
		{
			toolAsk: { findUnique: async () => null },
			schedule: { findUnique: async () => ({ revision: 1 }) },
		} as unknown as AskDeps[0],
		{ onBoot: () => {}, ...dispatch } as unknown as AskDeps[1],
		{ allEvents: async () => [] } as unknown as AskDeps[2],
		{ publish: () => 0 } as unknown as AskDeps[3],
	);
}

/** The controller over a spec's fakes: no draft, and no quotes or references (#1024). */
export function threadRunsController({
	threadRuns,
	dispatch,
	attachments = { forJob: async () => [] },
	harness = { launchProbe: () => ({}) },
	sessions = { sessionOf: async () => undefined },
	asks = asksThrough(dispatch),
	allowances,
}: ThreadRunsControllerSeams): ThreadRunsController {
	return new ThreadRunsController(
		threadRuns as Deps[0],
		{ rootNow: async () => null, ...dispatch } as unknown as Deps[1],
		telemetryStub(),
		attachments as Deps[3],
		harness as Deps[4],
		asks,
		{ consume: async () => "none" } as unknown as Deps[6],
		{
			compose: async () => undefined,
			cite: async () => undefined,
		} as unknown as Deps[7],
		sessions as Deps[8],
		undefined,
		undefined,
		undefined,
		allowances,
	);
}
