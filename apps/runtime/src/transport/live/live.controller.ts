// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import { liveContract, STREAM_BEAT_MS } from "@prismalens/wire";
import { implement } from "../../shared/utils/implement.js";
import { contract, type HttpFace } from "../http/route.js";
import { withBeat } from "./beat.js";
import { liveChanges } from "./live-changes.js";

@Injectable()
export class LiveController {
	static readonly http: HttpFace<LiveController> = {
		routes: { liveRoutes: contract },
	};

	liveRoutes() {
		return {
			changes: implement(liveContract.changes).handler(({ input, signal }) => {
				// A beat carries the last cursor this connection sent, never the global one: a beat
				// ahead of a replay would make the client drop that replay as old (#1181).
				const sent = { cursor: input.after ?? liveChanges.cursor() };
				return withBeat(
					liveChanges.subscribe(signal, input.after, sent),
					STREAM_BEAT_MS,
					signal,
					() => ({ beat: true as const, cursor: sent.cursor }),
				);
			}),
		};
	}
}
