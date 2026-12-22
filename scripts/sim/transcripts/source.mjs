// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Reads stored conversations from another app's SQLite file, opened read-only. Whatever it returns
// is a person's own work: it goes to the scratch home and nowhere else.
import { DatabaseSync } from "node:sqlite";

/** @typedef {import("./recording.mjs").SourceThread & { meta: Record<string, any> }} StoredThread */

const T = "orchestration_v2_projection_";
/** The tools an agent starts a new top-level thread with; their answer names the thread. */
const LAUNCHES = /thread_launch|create_threads/;

/** @param {string} file */
export function openSource(file) {
	const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
	db.exec("pragma query_only = 1");
	const all = (/** @type {string} */ sql, /** @type {string[]} */ ...args) =>
		/** @type {Record<string, any>[]} */ (db.prepare(sql).all(...args));
	const payloads = (/** @type {string} */ sql, /** @type {string[]} */ ...a) =>
		all(sql, ...a).map((r) => JSON.parse(r.payload_json));

	const itemsOf = (/** @type {string} */ id) =>
		payloads(
			`select payload_json from ${T}turn_items where thread_id = ? order by ordinal`,
			id,
		);

	return {
		close: () => db.close(),
		projects: () =>
			all("select project_id as id, title from projection_projects"),
		/**
		 * Threads a person sees in their list, latest first, each with the ones it hangs under.
		 * @param {{ ids?: string[], latest?: number }} [pick] neither: all of them
		 */
		threads({ ids, latest } = {}) {
			const own = new Map(
				payloads(
					`select payload_json from ${T}threads where deleted_at is null order by updated_at desc`,
				)
					.filter((p) => p.lineage?.relationshipToParent !== "subagent")
					.map((p) => [p.id, p]),
			);
			const missing = ids?.filter((id) => !own.has(id)) ?? [];
			if (missing.length)
				throw new Error(`the source has no thread ${missing.join(", ")}`);
			const chosen = new Set(ids ?? [...own.keys()].slice(0, latest));
			for (const id of chosen) {
				const parent = own.get(id)?.lineage?.parentThreadId;
				if (parent && own.has(parent)) chosen.add(parent);
			}
			return [...own.values()].filter((p) => chosen.has(p.id));
		},
		/** @returns {StoredThread} */
		read(/** @type {Record<string, any>} */ meta) {
			const decisions = new Map(
				payloads(
					`select payload_json from ${T}runtime_requests where thread_id = ?`,
					meta.id,
				).map((r) => [r.id, r.decision]),
			);
			/** @type {Record<string, any[]>} */
			const children = {};
			const withChildren = (/** @type {any[]} */ items) => {
				for (const i of items) {
					if (i.requestId) i.decision = decisions.get(i.requestId);
					const child = i.type === "subagent" ? i.childThreadId : null;
					if (!child || children[child]) continue;
					children[child] = [];
					children[child] = withChildren(itemsOf(child));
				}
				return items;
			};
			return {
				meta,
				thread: {
					id: meta.id,
					title: meta.title,
					agent: meta.providerInstanceId,
					model: meta.modelSelection?.model ?? null,
					createdAt: meta.createdAt,
					updatedAt: meta.updatedAt,
				},
				runs: /** @type {{ id: string, status: string }[]} */ (
					all(
						`select run_id as id, status from ${T}runs where thread_id = ? order by ordinal`,
						meta.id,
					)
				),
				items: withChildren(itemsOf(meta.id)),
				children,
			};
		},
	};
}

/** The threads this one's agent started with a tool, by the ids the tool answered. */
export function launchedBy(/** @type {StoredThread} */ source) {
	const ids = new Set();
	for (const i of [source.items, ...Object.values(source.children)].flat())
		if (i.type === "dynamic_tool" && LAUNCHES.test(i.toolName ?? ""))
			for (const m of JSON.stringify(i.output ?? "").matchAll(
				/threadId[\\]*"\s*:\s*[\\]*"([^"\\]+)/g,
			))
				if (m[1] !== source.thread.id) ids.add(m[1]);
	return /** @type {string[]} */ ([...ids]);
}
