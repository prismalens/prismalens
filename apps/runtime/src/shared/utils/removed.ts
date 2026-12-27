// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { RESTORE_ERRORS } from "@prismalens/wire";
import * as clock from "../../host/clock.js";

/** How long an action can be undone; a restart ends it sooner. */
export const UNDO_MS = 10 * 60_000;

/** What was removed, held in memory so one restore can put it back. */
export class Removed<T> {
	private readonly held = new Map<string, { at: number; value: T }>();

	keep(value: T): string {
		for (const [id, entry] of this.held)
			if (this.ended(entry.at)) this.held.delete(id);
		const id = randomUUID();
		this.held.set(id, { at: clock.now(), value });
		return id;
	}

	/** Claims the entry before writing, so two restores never both write; a refused one keeps it. */
	async restore<R>(
		id: string,
		put: (value: T) => Promise<R>,
		owns: (value: T) => boolean = () => true,
	): Promise<R> {
		const entry = this.held.get(id);
		if (!entry || this.ended(entry.at) || !owns(entry.value))
			throw new ORPCError("UNDO_ENDED", RESTORE_ERRORS.UNDO_ENDED);
		this.held.delete(id);
		try {
			return await put(entry.value);
		} catch (error) {
			this.held.set(id, entry);
			throw error;
		}
	}

	private ended(at: number): boolean {
		return at < clock.now() - UNDO_MS;
	}
}
