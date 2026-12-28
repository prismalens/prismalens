// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_AGENT_PATH } from "../../../../../../scripts/fakes/fake-acp-agent.mjs";
import { checkStart } from "./start-check.js";
import { readJsonl } from "./__fixtures__/read-jsonl.js";

const ACTION = "experimental.tool.auto";
const OURS = [
	{ action: ACTION, resource: "*", effect: "deny" },
	{ action: ACTION, resource: "todowrite:*", effect: "allow" },
	{ action: "experimental.permission.save", resource: "*", effect: "deny" },
];
const ALLOW_BASH = { action: ACTION, resource: "bash:*", effect: "allow" };

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0))
		rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Entry = {
	at: string;
	pid?: number;
	argv?: string[];
	cwd?: string;
	env?: Record<string, string | null>;
	directory?: string;
	files?: string[];
	action?: string;
};

function setup(env: Record<string, string> = {}) {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-start-")));
	dirs.push(root);
	const file = join(root, "opencode-level.json");
	writeFileSync(file, JSON.stringify({ policies: OURS }));
	const log = join(root, "fake.jsonl");
	const dir = join(root, "scratch");
	const check = {
		args: ["serve", "--stdio", "--port", "0"],
		file,
		policies: OURS,
		action: ACTION,
	};
	const run = {
		command: process.execPath,
		args: [FAKE_AGENT_PATH, "--as", "opencode"],
		env: {
			PATH: process.env.PATH ?? "",
			SystemRoot: process.env.SystemRoot ?? "",
			OPENCODE_CONFIG: file,
			OPENCODE_DISABLE_FILEWATCHER: "1",
			OPENCODE_FILEWATCHER_DISABLE: "1",
			OPENCODE_DB: join(root, "person.db"),
			XDG_DATA_HOME: join(root, "person-data"),
			XDG_STATE_HOME: join(root, "person-state"),
			FAKE_OPENCODE_LOG: log,
			...env,
		},
		dir,
		watchMs: 300,
		timeoutMs: 8_000,
	};
	const entries = (): Entry[] =>
		existsSync(log)
			? readJsonl<Entry>(log)
			: [];
	return { root, file, dir, check, run, entries };
}

const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const pidOf = (entries: Entry[]) =>
	entries.find((e) => e.at === "serve")?.pid as number;
const gone = (pid: number) =>
	vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 1_000 });
const within = (parent: string, child: string) => {
	// The server makes its own data folders, so one may not exist yet.
	const rel = relative(
		parent,
		existsSync(child) ? realpathSync.native(child) : child,
	);
	return !rel.startsWith("..") && !isAbsolute(rel);
};

describe("checkStart passes", () => {
	it.runIf(process.platform === "win32")("unsets OPENCODE_DB however Windows spells it", async () => {
		const t = setup({ opencode_db: "person.db" });
		expect(await checkStart(t.check, t.run)).toBeNull();
		const serve = t.entries().find((e) => e.at === "serve") as Entry;
		expect(serve.env?.OPENCODE_DB).toBeNull();
	});

	it("returns null for a server that holds the level, with XDG homes inside dir, OPENCODE_DB unset, a password, and the server gone", async () => {
		const t = setup();
		expect(await checkStart(t.check, t.run)).toBeNull();
		const entries = t.entries();
		const serve = entries.find((e) => e.at === "serve") as Entry;
		expect(serve.argv).toEqual(["serve", "--stdio", "--port", "0"]);
		expect(serve.env?.OPENCODE_DB).toBeNull();
		expect(serve.env?.OPENCODE_PASSWORD).toMatch(/\S{8,}/);
		expect(within(t.dir, serve.env?.XDG_DATA_HOME as string)).toBe(true);
		expect(within(t.dir, serve.env?.XDG_STATE_HOME as string)).toBe(true);
		const read = entries.find((e) => e.at === "config") as Entry;
		expect(within(t.dir, read.directory as string)).toBe(true);
		expect(read.files).toEqual(["opencode.json"]);
		expect(
			new Set(entries.filter((e) => e.at === "permission").map((e) => e.action)),
		).toEqual(new Set(["shell", "edit"]));
		expect(entries.filter((e) => e.at === "unauthorized")).toEqual([]);
		await gone(pidOf(entries));
	});

	it("uses a different password on each call", async () => {
		const t = setup();
		await checkStart(t.check, t.run);
		await checkStart(t.check, t.run);
		const passwords = t
			.entries()
			.filter((e) => e.at === "serve")
			.map((e) => e.env?.OPENCODE_PASSWORD);
		expect(passwords).toHaveLength(2);
		expect(passwords[0]).not.toBe(passwords[1]);
	});

	it("returns null when the test permissions answer deny", async () => {
		const t = setup({ FAKE_OPENCODE_DENY: "1" });
		expect(await checkStart(t.check, t.run)).toBeNull();
	});

	it("returns null when an earlier document allows only a different action or denies this one", async () => {
		const t = setup({
			FAKE_OPENCODE_GLOBAL: JSON.stringify({
				policies: [
					{ action: "experimental.permission.save", resource: "*", effect: "allow" },
					{ action: ACTION, resource: "bash:*", effect: "deny" },
				],
			}),
		});
		expect(await checkStart(t.check, t.run)).toBeNull();
	});
});

describe("checkStart refuses", () => {
	it("says lifted, with the earlier document's path and the allow statement's resource", async () => {
		const t = setup({
			FAKE_OPENCODE_GLOBAL: JSON.stringify({ policies: [ALLOW_BASH] }),
		});
		const global = join(t.root, "global.json");
		Object.assign(t.run.env, { FAKE_OPENCODE_GLOBAL_PATH: global });
		expect(await checkStart(t.check, t.run)).toEqual({
			reason: "lifted",
			file: global,
			rule: "bash:*",
		});
		await gone(pidOf(t.entries()));
	});

	it.each([
		["our file is not listed", { FAKE_OPENCODE_UNLISTED: "1" }],
		[
			"our file's policies no longer end with what was added",
			{ FAKE_OPENCODE_TAIL: JSON.stringify(ALLOW_BASH) },
		],
		["the shell test permission answers allow", { FAKE_OPENCODE_ALLOW: "shell" }],
		["the edit test permission answers allow", { FAKE_OPENCODE_ALLOW: "edit" }],
		["the server exits", { FAKE_OPENCODE_EXIT: "boom" }],
		["the url line is not JSON", { FAKE_OPENCODE_BAD: "url" }],
		["the config answer is not JSON", { FAKE_OPENCODE_BAD: "config" }],
		["the config answer is HTTP 500", { FAKE_OPENCODE_STATUS: "500" }],
	])("says failed, with a detail, and leaves no server when %s", async (_case, env) => {
		const t = setup(env as Record<string, string>);
		expect(await checkStart(t.check, t.run)).toEqual({
			reason: "failed",
			detail: expect.stringMatching(/\S/),
		});
		await gone(pidOf(t.entries()));
	});

	it("says failed when the server's watcher is on and the rewritten opencode.json shows within watchMs", async () => {
		const t = setup({ FAKE_OPENCODE_WATCHER: "1", FAKE_OPENCODE_RELOAD_MS: "300" });
		t.run.watchMs = 1_500;
		expect(await checkStart(t.check, t.run)).toEqual({
			reason: "failed",
			detail: expect.stringMatching(/\S/),
		});
		await gone(pidOf(t.entries()));
	});

	it.each(["start", "config"])(
		"says failed after timeoutMs when the server hangs at %s, and kills it",
		async (hang) => {
			const t = setup({ FAKE_OPENCODE_HANG: hang });
			t.run.timeoutMs = 2_000;
			const started = Date.now();
			expect(await checkStart(t.check, t.run)).toEqual({
				reason: "failed",
				detail: expect.stringMatching(/\S/),
			});
			expect(Date.now() - started).toBeLessThan(6_000);
			await gone(pidOf(t.entries()));
		},
		// Waits out its 2 s timeoutMs.
		10_000,
	);

	it("says failed when the command cannot be started", async () => {
		const t = setup();
		t.run.command = join(t.root, "no-such-binary");
		expect(await checkStart(t.check, t.run)).toEqual({
			reason: "failed",
			detail: expect.stringMatching(/\S/),
		});
	});

	it("says failed soon after an abort, long before timeoutMs, and kills the server", async () => {
		const t = setup({ FAKE_OPENCODE_HANG: "config" });
		const stop = new AbortController();
		const call = checkStart(t.check, {
			...t.run,
			timeoutMs: 30_000,
			signal: stop.signal,
		});
		await vi.waitFor(
			() => expect(t.entries().map((e) => e.at)).toContain("config"),
			{ timeout: 8_000 },
		);
		const aborted = Date.now();
		stop.abort();
		expect(await call).toMatchObject({ reason: "failed" });
		expect(Date.now() - aborted).toBeLessThan(3_000);
		await gone(pidOf(t.entries()));
	}, 20_000);
});

describe("checkStart's folder", () => {
	it.each([
		["a pass", {}, null],
		["a lifted level", { FAKE_OPENCODE_GLOBAL: JSON.stringify({ policies: [ALLOW_BASH] }) }, "lifted"],
		["a failure", { FAKE_OPENCODE_STATUS: "500" }, "failed"],
	])("is removed after %s", async (_case, env, reason) => {
		const t = setup(env as Record<string, string>);
		expect((await checkStart(t.check, t.run))?.reason ?? null).toBe(reason);
		const serve = t.entries().find((e) => e.at === "serve") as Entry;
		expect(within(t.dir, serve.cwd as string)).toBe(true);
		expect(existsSync(t.dir)).toBe(false);
	});
});
