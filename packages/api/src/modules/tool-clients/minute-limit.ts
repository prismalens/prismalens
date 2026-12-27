// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { now } from "../../core/clock.js";

/** At most `max` in any one minute, counted from the first. */
export class MinuteLimit {
	private from = 0;
	private count = 0;

	constructor(private readonly max: number) {}

	/** False: over the limit, and not counted. */
	take(): boolean {
		const at = now();
		if (at - this.from >= 60_000 || at < this.from) {
			this.from = at;
			this.count = 0;
		}
		if (this.count >= this.max) return false;
		this.count++;
		return true;
	}
}
