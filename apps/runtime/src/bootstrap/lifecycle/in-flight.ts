// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Work started outside a request, such as an event listener; a shutdown hook awaits `settled()` so it ends before the database closes. */
export class InFlight {
	private readonly running = new Set<Promise<unknown>>();

	track<T>(work: Promise<T>): Promise<T> {
		this.running.add(work);
		void work.then(
			() => this.running.delete(work),
			() => this.running.delete(work),
		);
		return work;
	}

	async settled(): Promise<void> {
		while (this.running.size > 0) await Promise.allSettled([...this.running]);
	}
}
