// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { launchedBy, openSource } from "./source.mjs";

const day = (n) => `2026-01-0${n}T09:00:00.000Z`;

const threadRow = (
	id,
	updated,
	parent = null,
	relation = null,
	deleted = null,
) => ({
	deleted,
	payload: {
		id,
		title: `Thread ${id}`,
		projectId: "p1",
		providerInstanceId: "claudeAgent",
		modelSelection: { model: "model-1" },
		createdAt: day(1),
		updatedAt: day(updated),
		lineage: { parentThreadId: parent, relationshipToParent: relation },
	},
});

const THREADS = [
	threadRow("a", 1),
	threadRow("e", 2),
	threadRow("b", 3, "a", "fork"),
	threadRow("d", 4, null, null, day(5)),
	threadRow("child", 5, "b", "subagent"),
	threadRow("grand", 6, "child", "subagent"),
];

const item = (threadId, ordinal, id, type, fields = {}) => ({
	threadId,
	ordinal,
	payload: { id, type, ordinal, runId: "run-1", ...fields },
});
const subagent = (threadId, ordinal, id, childThreadId) =>
	item(threadId, ordinal, id, "subagent", { childThreadId });

// Stored out of order, so reading them in insert order is wrong.
const ITEMS = [
	subagent("b", 3, "b-3", "child"),
	item("b", 1, "b-1", "user_message", { text: "Go" }),
	item("b", 2, "b-2", "approval_request", { requestId: "req-1" }),
	item("child", 1, "c-1", "assistant_message", { text: "Child" }),
	subagent("child", 2, "c-2", "grand"),
	item("grand", 1, "g-1", "assistant_message", { text: "Grandchild" }),
	subagent("grand", 2, "g-2", "child"),
];

/** A source database holding the rows above, in a temp dir of its own, and how to open it. */
function database(t) {
	const dir = mkdtempSync(join(tmpdir(), "transcript-source-"));
	const file = join(dir, "state.sqlite");
	const db = new DatabaseSync(file);
	db.exec(`
		CREATE TABLE orchestration_v2_projection_threads(thread_id, updated_at, deleted_at, payload_json);
		CREATE TABLE orchestration_v2_projection_turn_items(thread_id, ordinal, payload_json);
		CREATE TABLE orchestration_v2_projection_runs(run_id, thread_id, ordinal, status);
		CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id, payload_json);
		CREATE TABLE projection_projects(project_id, title);
	`);
	const insert = (table, ...values) =>
		db
			.prepare(
				`INSERT INTO ${table} VALUES (${values.map(() => "?").join(",")})`,
			)
			.run(...values);
	for (const { payload, deleted } of THREADS)
		insert(
			"orchestration_v2_projection_threads",
			payload.id,
			payload.updatedAt,
			deleted,
			JSON.stringify(payload),
		);
	for (const { threadId, ordinal, payload } of ITEMS)
		insert(
			"orchestration_v2_projection_turn_items",
			threadId,
			ordinal,
			JSON.stringify(payload),
		);
	insert("orchestration_v2_projection_runs", "run-2", "b", 2, "failed");
	insert("orchestration_v2_projection_runs", "run-1", "b", 1, "completed");
	insert(
		"orchestration_v2_projection_runtime_requests",
		"b",
		JSON.stringify({ id: "req-1", decision: "accept" }),
	);
	insert("projection_projects", "p1", "Tea shop");
	db.close();
	let source;
	// One hook, so the database is closed before its dir goes (Windows holds an open file).
	t.after(() => {
		source?.close();
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 100,
		});
	});
	const open = () => {
		source = openSource(file);
		return source;
	};
	return { file, open };
}

const ids = (threads) => threads.map((thread) => thread.id);
const payload = (id) => THREADS.find((row) => row.payload.id === id).payload;

test("the latest threads come newest first, without deleted and sub-agent ones, with their parents", async (t) => {
	const source = database(t).open();
	const all = await source.threads({ latest: 10 });

	assert.deepStrictEqual(ids(all), ["b", "e", "a"]);
	assert.deepStrictEqual(all[0], payload("b"));
	assert.deepStrictEqual(ids(await source.threads({ latest: 1 })).sort(), [
		"a",
		"b",
	]);
});

test("threads by id are just those and their parents, and an unknown id is an error", async (t) => {
	const source = database(t).open();

	assert.deepStrictEqual(ids(await source.threads({ ids: ["b"] })).sort(), [
		"a",
		"b",
	]);
	assert.deepStrictEqual(ids(await source.threads({ ids: ["e"] })), ["e"]);
	await assert.rejects(async () => source.threads({ ids: ["nope"] }), {
		message: "the source has no thread nope",
	});
});

test("a thread reads with ordered items, its decisions and every nested sub-agent's items once", async (t) => {
	const source = database(t).open();
	const read = await source.read(payload("b"));

	assert.equal(read.thread.id, "b");
	assert.equal(read.thread.title, "Thread b");
	assert.deepStrictEqual(
		read.runs.map((run) => [run.id, run.status]),
		[
			["run-1", "completed"],
			["run-2", "failed"],
		],
	);
	assert.deepStrictEqual(
		read.items.map((i) => [i.id, i.decision]),
		[
			["b-1", undefined],
			["b-2", "accept"],
			["b-3", undefined],
		],
	);
	assert.deepStrictEqual(Object.keys(read.children).sort(), ["child", "grand"]);
	assert.deepStrictEqual(ids(read.children.child), ["c-1", "c-2"]);
	assert.deepStrictEqual(ids(read.children.grand), ["g-1", "g-2"]);
});

test("launchedBy lists the threads that launch tools answered with, and no others", () => {
	const tool = (toolName, output) => ({
		type: "dynamic_tool",
		toolName,
		input: { threadId: "asked-about" },
		output,
	});
	const source = {
		thread: { id: "b" },
		runs: [],
		items: [
			tool("mcp__t3-code__t3_thread_launch", { threadId: "launched" }),
			tool("mcp__t3-code__create_threads", {
				threads: [{ threadId: "first" }, { threadId: "second" }],
			}),
			tool("mcp__t3-code__t3_thread_read", { threadId: "only-read" }),
		],
		children: {},
	};

	assert.deepStrictEqual(launchedBy(source).sort(), [
		"first",
		"launched",
		"second",
	]);
});

test("reading leaves the file's bytes as they were", async (t) => {
	const { file, open } = database(t);
	const before = readFileSync(file);
	const source = open();
	await source.threads({ latest: 10 });
	await source.read(payload("b"));

	assert.deepStrictEqual(readFileSync(file), before);
});
