// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	changedHistory,
	isFrozen,
	MARKER,
	misplacedMigrations,
	SCHEMA_DIR,
} from "./check-migration-history.mjs";

test("only a JSON boolean true freezes history", () => {
	assert.equal(isFrozen(null), false);
	assert.equal(isFrozen("{}"), false);
	assert.equal(isFrozen('{"frozen":false}'), false);
	assert.equal(isFrozen('{"frozen":"true"}'), false);
	assert.equal(isFrozen('{"frozen":true}'), true);
});

test("reports sorted deleted and edited migration files, ignoring additions and top-level files", () => {
	const deleted = `${SCHEMA_DIR}/a/migration.sql`;
	const edited = `${SCHEMA_DIR}/b/migration.sql`;
	const unchanged = `${SCHEMA_DIR}/c/migration.sql`;
	const base = new Map([
		[edited, "old"],
		[unchanged, "same"],
		[deleted, "old"],
		[`${SCHEMA_DIR}/app.prisma`, "old"],
		[`${SCHEMA_DIR}/migration_lock.toml`, "old"],
	]);
	const head = new Map([
		[edited, "new"],
		[unchanged, "same"],
		[`${SCHEMA_DIR}/d/migration.sql`, "new"],
		[`${SCHEMA_DIR}/app.prisma`, "new"],
	]);
	assert.deepEqual(changedHistory(base, head), [
		{ path: deleted, change: "deleted" },
		{ path: edited, change: "edited" },
	]);
});

function repository(frozen) {
	const root = mkdtempSync(join(tmpdir(), "history-gate-"));
	const git = (...args) =>
		execFileSync("git", args, { cwd: root, stdio: "pipe" });
	mkdirSync(join(root, "scripts"), { recursive: true });
	copyFileSync(
		join(
			dirname(fileURLToPath(import.meta.url)),
			"check-migration-history.mjs",
		),
		join(root, "scripts/check-migration-history.mjs"),
	);
	mkdirSync(dirname(join(root, MARKER)), { recursive: true });
	writeFileSync(join(root, MARKER), JSON.stringify({ frozen }));
	const migration = `${SCHEMA_DIR}/20260101000000_init/migration.sql`;
	mkdirSync(dirname(join(root, migration)), { recursive: true });
	writeFileSync(join(root, migration), "SELECT 1;\n");
	git("init", "-q");
	git("config", "user.name", "Test");
	git("config", "user.email", "test@example.invalid");
	git("add", ".");
	git("commit", "-qm", "base");
	git("branch", "base");
	rmSync(join(root, migration));
	return { root, migration };
}

test("CLI rejects a deleted frozen migration", (t) => {
	const { root, migration } = repository(true);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const result = spawnSync(
		process.execPath,
		[join(root, "scripts/check-migration-history.mjs"), "base"],
		{ cwd: root, encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	assert.equal(
		result.stderr.split("\n")[0].trim(),
		`${migration}: deleted after the freeze`,
	);
});

test("CLI permits a deleted unfrozen migration", (t) => {
	const { root } = repository(false);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const result = spawnSync(
		process.execPath,
		[join(root, "scripts/check-migration-history.mjs"), "base"],
		{ cwd: root, encoding: "utf8" },
	);
	assert.equal(result.status, 0);
	assert.equal(
		result.stdout.trim(),
		"migration-history: not frozen on base; migrations may still change",
	);
	assert.equal(result.stderr, "");
});

test("CLI defaults to the frozen GitHub base ref", (t) => {
	const { root, migration } = repository(false);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const git = (...args) =>
		execFileSync("git", args, { cwd: root, stdio: "pipe" });
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	writeFileSync(join(root, MARKER), '{"frozen":true}');
	writeFileSync(join(root, migration), "SELECT 1;\n");
	git("add", ".");
	git("commit", "-qm", "freeze stack");
	git("update-ref", "refs/remotes/origin/stack", "HEAD");
	writeFileSync(join(root, migration), "SELECT 2;\n");
	const result = spawnSync(
		process.execPath,
		[join(root, "scripts/check-migration-history.mjs")],
		{
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, GITHUB_BASE_REF: "stack" },
		},
	);
	assert.equal(result.status, 1);
	assert.equal(
		result.stderr.split("\n")[0].trim(),
		`${migration}: edited after the freeze`,
	);
});

test("CLI detects CRLF edits to frozen LF migrations despite Git normalization", (t) => {
	const { root, migration } = repository(true);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, ".gitattributes"), "* text=auto eol=lf\n");
	writeFileSync(join(root, migration), "SELECT 1;\n");
	const run = () =>
		spawnSync(
			process.execPath,
			[join(root, "scripts/check-migration-history.mjs"), "base"],
			{ cwd: root, encoding: "utf8" },
		);
	const unchanged = run();
	assert.equal(unchanged.status, 0);
	assert.equal(
		unchanged.stdout.trim(),
		"migration-history: every migration on base is unchanged",
	);
	writeFileSync(join(root, migration), "SELECT 1;\r\n");
	const edited = run();
	assert.equal(edited.status, 1);
	assert.equal(
		edited.stderr.split("\n")[0].trim(),
		`${migration}: edited after the freeze`,
	);
});

test("a new migration is misplaced unless its time is later than the newest on the base", () => {
	const onBase = ["20260301000000_newest", "20260101000000_init"];
	assert.deepEqual(
		misplacedMigrations(onBase, [
			...onBase,
			"20260401000000_later",
			"20260301000000_zz_same_time",
			"20260201000000_earlier",
		]),
		{
			newest: "20260301000000_newest",
			misplaced: ["20260201000000_earlier", "20260301000000_zz_same_time"],
		},
	);
	assert.deepEqual(misplacedMigrations([], ["20260101000000_init"]), {
		newest: undefined,
		misplaced: [],
	});
});

/** A branch that started at `20260101000000_init`; its base has since gained `20260301000000_newer`. */
function branchBehindBase(t, added) {
	const { root, migration } = repository(true);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const git = (...args) =>
		execFileSync("git", args, { cwd: root, stdio: "pipe" });
	const add = (name) => {
		const file = join(root, SCHEMA_DIR, name, "migration.sql");
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "SELECT 1;\n");
	};
	git("config", "core.autocrlf", "false");
	git("checkout", "-q", "--", migration);
	git("branch", "work");
	git("checkout", "-q", "base");
	add("20260301000000_newer");
	git("add", ".");
	git("commit", "-qm", "newer on base");
	git("checkout", "-q", "work");
	for (const name of added) add(name);
	git("add", ".");
	git("commit", "-q", "--allow-empty", "-m", "work");
	return spawnSync(
		process.execPath,
		[join(root, "scripts/check-migration-history.mjs"), "base"],
		{ cwd: root, encoding: "utf8" },
	);
}

test("CLI rejects a new migration earlier than one the base gained after the branch started", (t) => {
	const result = branchBehindBase(t, ["20260201000000_earlier"]);
	assert.equal(result.status, 1);
	assert.equal(
		result.stderr.split("\n")[0].trim(),
		`${SCHEMA_DIR}/20260201000000_earlier: not later than 20260301000000_newer, the newest on base; rename it to a later time`,
	);
});

const RECORDED = [
	"20261224020000_tool_clients",
	"20261224030000_thread_batches",
	"20261224040000_cron_fires",
	"20261224050000_thread_reports",
	"20261224060000_thread_commands",
	"20261225000000_message_queue",
	"20261225130000_queue_hold",
];

test("only the recorded names may come earlier than the newest on the base", () => {
	const newest = "20261225140000_settled_why";
	const others = [
		"20261224020000_tool_clients2",
		"20261224020001_tool_clients",
		"20261225000000_message_queue_again",
		"20261225130000_other",
	];
	assert.deepEqual(
		misplacedMigrations([newest], [newest, ...RECORDED, ...others]),
		{ newest, misplaced: others },
	);
});

/** A frozen base whose newest migration is later than every recorded name, and a branch on it. */
function branchAfterRecorded(t) {
	const { root, migration } = repository(true);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const git = (...args) =>
		execFileSync("git", args, { cwd: root, stdio: "pipe" });
	const write = (name, sql) => {
		const file = join(root, SCHEMA_DIR, name, "migration.sql");
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, sql);
	};
	const commit = (message) => {
		git("add", ".");
		git("commit", "-qm", message);
	};
	git("config", "core.autocrlf", "false");
	git("checkout", "-q", "--", migration);
	write("20261225140000_settled_why", "SELECT 1;\n");
	commit("newest");
	git("branch", "-f", "base");
	const run = () =>
		spawnSync(
			process.execPath,
			[join(root, "scripts/check-migration-history.mjs"), "base"],
			{ cwd: root, encoding: "utf8" },
		);
	return { git, write, commit, run };
}

const REPORTS = "20261224050000_thread_reports";
const REPORTS_SQL = `-- AlterTable
ALTER TABLE "threads" ADD COLUMN "report" TEXT;
ALTER TABLE "threads" ADD COLUMN "reportedAt" DATETIME;
`;

test("CLI accepts a recorded migration earlier than the newest, and rejects another beside it", (t) => {
	const { write, commit, run } = branchAfterRecorded(t);
	write(REPORTS, REPORTS_SQL);
	commit("recorded");
	const accepted = run();
	assert.equal(accepted.stderr, "");
	assert.equal(accepted.status, 0);

	write("20261225010000_other", "SELECT 1;\n");
	commit("other");
	const rejected = run();
	assert.equal(rejected.status, 1);
	assert.equal(
		rejected.stderr.trim(),
		`${SCHEMA_DIR}/20261225010000_other: not later than 20261225140000_settled_why, the newest on base; rename it to a later time`,
	);
});

for (const [what, sql] of [
	["other SQL", "SELECT 1;\n"],
	["other line endings", REPORTS_SQL.replaceAll("\n", "\r\n")],
])
	test(`CLI rejects a recorded name that arrives with ${what}`, (t) => {
		const { write, commit, run } = branchAfterRecorded(t);
		write(REPORTS, sql);
		commit("recorded");
		const result = run();
		assert.equal(result.status, 1);
		assert.equal(
			result.stderr.trim(),
			`${SCHEMA_DIR}/${REPORTS}/migration.sql: not the file pre-release builds recorded; restore it byte for byte`,
		);
	});

test("CLI rejects a later edit of a recorded migration", (t) => {
	const { git, write, commit, run } = branchAfterRecorded(t);
	write(REPORTS, REPORTS_SQL);
	commit("recorded");
	git("branch", "-f", "base");
	write(REPORTS, "SELECT 2;\n");
	commit("edited");
	const result = run();
	assert.equal(result.status, 1);
	assert.equal(
		result.stderr.split("\n")[0].trim(),
		`${SCHEMA_DIR}/${REPORTS}/migration.sql: edited after the freeze`,
	);
});

for (const [name, added] of [
	["one later migration", ["20260401000000_later"]],
	[
		"two later migrations",
		["20260401000000_later", "20260402000000_later_still"],
	],
	["no new migration", []],
])
	test(`CLI accepts a branch behind its base with ${name}`, (t) => {
		const result = branchBehindBase(t, added);
		assert.equal(result.stderr, "");
		assert.equal(result.status, 0);
	});

test("CLI fails when a pull request's base ref is not available", (t) => {
	const { root } = repository(true);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const run = (GITHUB_BASE_REF) =>
		spawnSync(
			process.execPath,
			[join(root, "scripts/check-migration-history.mjs")],
			{
				cwd: root,
				encoding: "utf8",
				env: { ...process.env, GITHUB_BASE_REF },
			},
		);
	const pullRequest = run("gone");
	assert.equal(pullRequest.status, 1);
	assert.equal(
		pullRequest.stderr.trim(),
		"migration-history: origin/gone is not available here, so nothing was checked",
	);
	const local = run("");
	assert.equal(local.status, 0);
	assert.equal(
		local.stdout.trim(),
		"migration-history: origin/main is not available here; skipped",
	);
});
