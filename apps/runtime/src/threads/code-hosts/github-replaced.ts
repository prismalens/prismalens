// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Drops GitHub Actions check runs that a newer run of the same check replaced. */
import type { AuthenticatedRequestFn } from "../../integrations/index.js";
import { arr, cachedGet, type EtagCache, obj, str } from "./common.js";

const RUN_PAGES = 10;

/** A check run's name, its id, and the Actions workflow run it belongs to, if any. */
export interface CheckRef {
	name: string;
	id: number;
	workflowRun: string | undefined;
}

export const workflowRunOf = (url: string | null | undefined) =>
	/\/actions\/runs\/(\d+)\//.exec(url ?? "")?.[1];

/**
 * A check is its name within one workflow and event, as `gh pr checks` reads it. The
 * host's own latest-run filter stops at one workflow run, so a second run of the same
 * workflow on a head is listed beside the first. Only the newest one's jobs count.
 */
export async function dropReplaced<T>(
	items: T[],
	ref: (item: T) => CheckRef,
	host: {
		req: AuthenticatedRequestFn;
		base: string;
		sha: string;
		cache: EtagCache;
		onPath?: (path: string) => void;
	},
): Promise<T[]> {
	const refs = items.map(ref);
	const runsByName = new Map<string, Set<string>>();
	for (const r of refs)
		if (r.workflowRun) {
			const seen = runsByName.get(r.name) ?? new Set();
			runsByName.set(r.name, seen.add(r.workflowRun));
		}
	// A check run names its workflow run, not its workflow: ask only when a name spans two.
	const needed = new Set(
		[...runsByName.values()].flatMap((s) => (s.size > 1 ? [...s] : [])),
	);
	if (!needed.size) return items;

	const workflows = new Map<string, string>();
	for (let page = 1; page <= RUN_PAGES; page++) {
		const path = `${host.base}/actions/runs?head_sha=${host.sha}&per_page=100${page > 1 ? `&page=${page}` : ""}`;
		host.onPath?.(path);
		const got = await cachedGet(host.req, path, host.cache, (b) =>
			arr(obj(b).workflow_runs).map((raw): [string, string | null] => {
				const o = obj(raw);
				return [
					String(o.id),
					typeof o.workflow_id === "number"
						? `${o.workflow_id}/${str(o.event)}`
						: null,
				];
			}),
		);
		for (const [id, workflow] of got) if (workflow) workflows.set(id, workflow);
		if (got.length < 100 || [...needed].every((id) => workflows.has(id))) break;
	}

	const checkOf = (r: CheckRef) => {
		const workflow = r.workflowRun && workflows.get(r.workflowRun);
		return workflow ? JSON.stringify([workflow, r.name]) : null;
	};
	// Check run ids ascend, so the highest one marks the newest run of its check.
	const newest = new Map<string, CheckRef>();
	for (const r of refs) {
		const check = checkOf(r);
		if (check && r.id > (newest.get(check)?.id ?? 0)) newest.set(check, r);
	}
	return items.filter((_, i) => {
		const r = refs[i] as CheckRef;
		const check = checkOf(r);
		return !check || newest.get(check)?.workflowRun === r.workflowRun;
	});
}
