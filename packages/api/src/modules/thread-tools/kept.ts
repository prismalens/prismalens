// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomBytes } from "node:crypto";
import type { ThreadStatus } from "@prismalens/contracts/schemas";
import * as clock from "../../core/clock.js";

/** How long a set or a wait's cursor is kept. */
export const KEPT_MS = 60 * 60_000;
const PER_OWNER = 20;
const IN_ALL = 500;

interface Entry<T> {
	owner: string;
	at: number;
	value: T;
}

/**
 * Short handles for what an answer was about, in memory: an agent passes back a few characters, not
 * fifty ids. A restart or an hour loses them, and the caller lists again.
 */
export class Kept<T> {
	private readonly entries = new Map<string, Entry<T>>();

	constructor(private readonly prefix: string) {}

	put(owner: string, value: T): string {
		const now = clock.now();
		for (const [key, e] of this.entries)
			if (now - e.at >= KEPT_MS) this.entries.delete(key);
		const own = [...this.entries].flatMap(([key, e]) =>
			e.owner === owner ? [key] : [],
		);
		if (own.length >= PER_OWNER) this.entries.delete(own[0] as string);
		if (this.entries.size >= IN_ALL)
			this.entries.delete(this.entries.keys().next().value as string);
		const key = `${this.prefix}${randomBytes(5).toString("hex")}`;
		this.entries.set(key, { owner, at: now, value });
		return key;
	}

	/** Undefined when it is gone, or another caller's. */
	get(owner: string, key: string): T | undefined {
		const e = this.entries.get(key);
		if (!e || e.owner !== owner || clock.now() - e.at >= KEPT_MS)
			return undefined;
		return e.value;
	}
}

/** What one listing found, in its order. */
export interface ThreadSet {
	ids: string[];
	/** The statuses it was asked for: a thread that has left them is no longer meant. */
	status?: ThreadStatus[];
}

export type ThreadSets = Kept<ThreadSet>;
