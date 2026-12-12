// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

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
