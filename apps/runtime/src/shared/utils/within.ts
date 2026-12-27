// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../../core/clock.js";

/** What `work` gives within `ms`, or null when it fails or takes longer; the work itself goes on. */
export async function within<T>(
	ms: number,
	work: Promise<T>,
): Promise<T | null> {
	let timer: ReturnType<typeof clock.setTimeout> | undefined;
	const late = new Promise<null>((done) => {
		timer = clock.setTimeout(() => done(null), ms);
	});
	try {
		return await Promise.race([work.catch(() => null), late]);
	} finally {
		clock.clearTimeout(timer);
	}
}
