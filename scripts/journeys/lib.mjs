// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What every journey needs and none may reach past: HTTP calls through a Target, no product imports.
import { join } from "node:path";
import { makeIntakeFixtureRepo } from "../lib/intake-fixture.mjs";
import { threadPath } from "../lib/thread-paths.mjs";

/** @import { Target } from "./types.mjs" */

/** One oRPC handler serves a whole contract, so polls share its 10/s throttle bucket. */
const POLL_MS = 500;

/**
 * @template T
 * @param {() => Promise<T>} read
 * @param {(value: T) => boolean} ok
 * @param {string} what
 * @param {number} [timeoutMs]
 * @returns {Promise<T>}
 */
export async function eventually(read, ok, what, timeoutMs = 15_000) {
	const deadline = Date.now() + timeoutMs;
	/** @type {T | undefined} */
	let last;
	while (Date.now() < deadline) {
		last = await read();
		if (ok(last)) return last;
		await new Promise((r) => setTimeout(r, POLL_MS));
	}
	throw new Error(
		`timed out after ${timeoutMs}ms waiting for ${what}; last: ${JSON.stringify(last)}`,
	);
}

/**
 * The scripted agent plays the session a prompt names; a real agent is given no such token.
 * @param {Target} target
 * @param {string} session
 */
export const scriptedSession = (target, session) =>
	target.agent === "scripted" ? ` fake-session:${session}` : "";

/**
 * A project on a checkout: `target.repo`, else the built-in fixture.
 * @param {Target} target
 * @param {string} name
 */
export async function projectWithRepo(target, name) {
	const repo = target.repo ?? makeIntakeFixtureRepo(join(target.workDir, name));
	const project = await target.api("/repositories/source", {
		method: "POST",
		body: { source: repo },
	});
	return { repo, project };
}

/**
 * Every event of a run, following `/events` paging to the end.
 * @param {Target} target
 * @param {string} id
 * @returns {Promise<any[]>}
 */
export async function eventsOf(target, id) {
	const all = [];
	for (let cursor; ; ) {
		/** @type {{ events: any[]; nextCursor?: string | null }} */
		const page = await target.api(
			`${threadPath(id)}/events?limit=200${cursor === undefined ? "" : `&cursor=${cursor}`}`,
		);
		all.push(...page.events);
		if (page.nextCursor == null || page.events.length === 0) return all;
		cursor = page.nextCursor;
	}
}

export const ended = (
	/** @type {{ status: string; error?: string | null; acpSessionId?: string | null }} */ run,
) => !["pending", "running"].includes(run.status);
