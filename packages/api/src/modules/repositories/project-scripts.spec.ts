// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	PROJECT_SCRIPT_COMMAND_MAX,
	PROJECT_SCRIPT_NAME_MAX,
	PROJECT_SCRIPTS_MAX,
} from "@prismalens/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
	detectScripts,
	justRecipes,
	makeTargets,
	momentScripts,
	packageScripts,
	projectScripts,
	storedScripts,
	writeScripts,
} from "./project-scripts.js";

const dirs: string[] = [];
const folder = (files: Record<string, string>) => {
	const dir = mkdtempSync(join(tmpdir(), "pl-scripts-"));
	dirs.push(dir);
	for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
	return dir;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("project scripts (#1024 decision 6)", () => {
	it("reads package.json scripts with the lockfile's runner", async () => {
		const pkg = JSON.stringify({ scripts: { dev: "vite", "test:e2e": "playwright", bad: 3 } });
		for (const [lock, runner] of [
			["pnpm-lock.yaml", "pnpm"],
			["yarn.lock", "yarn"],
			["bun.lock", "bun"],
		]) {
			const dir = folder({ "package.json": pkg, [lock as string]: "" });
			expect(await detectScripts(dir)).toEqual([
				{ runner, name: "dev", command: `${runner} run dev` },
				{ runner, name: "test:e2e", command: `${runner} run test:e2e` },
			]);
		}
		expect((await detectScripts(folder({ "package.json": pkg })))[0]?.runner).toBe("npm");
	});

	it("reads explicit Makefile targets, not variables, patterns or specials", () => {
		const text = [
			"CC := gcc",
			"VERSION ?= 1",
			".PHONY: build test",
			"build test: deps",
			"\techo hi",
			"%.o: %.c",
			"lint:",
			"build:",
			"x::",
		].join("\n");
		expect(makeTargets(text).map((s) => s.command)).toEqual([
			"make build",
			"make test",
			"make lint",
		]);
	});

	it("reads justfile recipes, skipping settings, aliases and private ones", () => {
		const text = [
			"set shell := [\"bash\", \"-c\"]",
			"alias b := build",
			"build target='x':",
			"  cargo build",
			"@quiet:",
			"_private:",
			"build:",
			"x := 'y'",
		].join("\n");
		expect(justRecipes(text).map((s) => s.name)).toEqual(["build", "quiet"]);
	});

	it("reads all three in one folder, and nothing from a missing or broken one", async () => {
		const dir = folder({
			"package.json": "{ not json",
			Makefile: "all:\n",
			justfile: "fmt:\n",
		});
		expect((await detectScripts(dir)).map((s) => s.command)).toEqual(["make all", "just fmt"]);
		expect(await detectScripts(join(dir, "missing"))).toEqual([]);
		expect(packageScripts("[]", "npm")).toEqual([]);
	});

	it("skips a manifest too big to read", async () => {
		const dir = folder({ Makefile: `big:\n${"#".repeat(300 * 1024)}\n` });
		expect(await detectScripts(dir)).toEqual([]);
	});
});

/** `writeScripts` on a project with no overrides, answering its new metadata. */
const write = (metadata: string, edit: Parameters<typeof writeScripts>[1]) => {
	const next = writeScripts({ metadata, overrides: null }, edit);
	if (!next) return null;
	expect(next.overrides).toBeNull();
	return next.metadata;
};

describe("stored scripts validation and metadata merge (#1176)", () => {
	it("skips invalid entries: name limits, command limits, empty and control characters", () => {
		const metadata = JSON.stringify({
			otherKey: "preserved",
			scripts: [
				{ id: "s1", name: "valid", command: "pnpm test" },
				{ id: "s2", name: "", command: "pnpm test" },
				{ id: "s3", name: "a".repeat(PROJECT_SCRIPT_NAME_MAX + 1), command: "pnpm test" },
				{ id: "s4", name: "valid2", command: "" },
				{ id: "s5", name: "valid3", command: "a".repeat(PROJECT_SCRIPT_COMMAND_MAX + 1) },
				{ id: "s6", name: "has-newline", command: "echo 1\necho 2" },
				{ id: "s7", name: "has-control", command: "echo \u0007" },
				{ id: 123, name: "bad-id", command: "pnpm test" },
				null,
			],
		});

		const scripts = storedScripts({ metadata });
		expect(scripts).toHaveLength(1);
		expect(scripts[0]).toEqual({
			runner: "custom",
			id: "s1",
			name: "valid",
			command: "pnpm test",
			line: "pnpm test",
		});
	});

	it("handles malformed or absent metadata gracefully", () => {
		for (const metadata of [
			null,
			undefined,
			"{ not valid json",
			JSON.stringify([]),
			JSON.stringify({ scripts: "not an array" }),
		])
			expect(storedScripts({ metadata })).toEqual([]);
	});

	it("caps stored scripts to PROJECT_SCRIPTS_MAX (50)", () => {
		const many = Array.from({ length: 60 }, (_, i) => ({
			id: `s-${i}`,
			name: `script-${i}`,
			command: `echo ${i}`,
		}));
		const scripts = storedScripts({
			metadata: JSON.stringify({ scripts: many }),
		});
		expect(scripts).toHaveLength(PROJECT_SCRIPTS_MAX);
		expect(scripts[0]?.name).toBe("script-0");
		expect(scripts[49]?.name).toBe("script-49");
	});

	it("writeScripts adds a script, generating id, preserving other metadata keys", () => {
		const initial = JSON.stringify({ customKey: 42, scripts: [] });
		const next = write(initial, { op: "add", name: "build", command: "pnpm build" });
		expect(next).not.toBeNull();
		const parsed = JSON.parse(String(next));
		expect(parsed.customKey).toBe(42);
		expect(parsed.scripts).toHaveLength(1);
		expect(parsed.scripts[0]).toMatchObject({
			name: "build",
			command: "pnpm build",
		});
		expect(typeof parsed.scripts[0].id).toBe("string");
		expect(parsed.scripts[0].id.length).toBeGreaterThan(10);
	});

	it("writeScripts returns null when adding to a full list (50 scripts)", () => {
		const many = Array.from({ length: 50 }, (_, i) => ({
			id: `s-${i}`,
			name: `script-${i}`,
			command: `echo ${i}`,
		}));
		const full = JSON.stringify({ scripts: many });
		const res = write(full, { op: "add", name: "overflow", command: "echo overflow" });
		expect(res).toBeNull();
	});

	it("writeScripts updates an existing script by id and preserves other keys", () => {
		const initial = JSON.stringify({
			keepMe: "yes",
			scripts: [
				{ id: "s1", name: "old-name", command: "old-cmd" },
				{ id: "s2", name: "other", command: "echo other" },
			],
		});
		const updated = write(initial, {
			op: "update",
			scriptId: "s1",
			name: "new-name",
			command: "new-cmd",
		});
		expect(updated).not.toBeNull();
		const parsed = JSON.parse(String(updated));
		expect(parsed.keepMe).toBe("yes");
		expect(parsed.scripts).toEqual([
			{ id: "s1", name: "new-name", command: "new-cmd" },
			{ id: "s2", name: "other", command: "echo other" },
		]);
	});

	it("writeScripts returns null when updating an unknown id", () => {
		const initial = JSON.stringify({
			scripts: [{ id: "s1", name: "a", command: "echo a" }],
		});
		expect(
			write(initial, {
				op: "update",
				scriptId: "unknown-id",
				name: "b",
				command: "echo b",
			}),
		).toBeNull();
	});

	it("writeScripts removes an existing script by id and preserves other keys", () => {
		const initial = JSON.stringify({
			extra: true,
			scripts: [
				{ id: "s1", name: "first", command: "echo 1" },
				{ id: "s2", name: "second", command: "echo 2" },
			],
		});
		const removed = write(initial, { op: "remove", scriptId: "s1" });
		expect(removed).not.toBeNull();
		const parsed = JSON.parse(String(removed));
		expect(parsed.extra).toBe(true);
		expect(parsed.scripts).toEqual([{ id: "s2", name: "second", command: "echo 2" }]);
	});

	it("writeScripts returns null when removing an unknown id", () => {
		const initial = JSON.stringify({
			scripts: [{ id: "s1", name: "a", command: "echo a" }],
		});
		expect(write(initial, { op: "remove", scriptId: "missing-id" })).toBeNull();
	});
});

describe("projectScripts ordering and dedup (#1176)", () => {
	it("lists stored scripts then detected order for folder repos", async () => {
		const dir = folder({
			"package.json": JSON.stringify({ scripts: { test: "vitest", build: "vite build" } }),
			"pnpm-lock.yaml": "",
		});
		const metadata = JSON.stringify({
			scripts: [
				{ id: "custom-1", name: "lint", command: "biome check" },
			],
		});

		const res = await projectScripts({
			sourceKind: "folder",
			url: dir,
			subPath: null,
			metadata,
		});

		expect(res.map((s) => s.name)).toEqual(["lint", "test", "build"]);
		expect(res[0]?.runner).toBe("custom");
		expect(res[0]?.id).toBe("custom-1");
		expect(res[1]?.runner).toBe("pnpm");
		expect(res[2]?.runner).toBe("pnpm");
	});

	it("returns only stored scripts for URL repos", async () => {
		const metadata = JSON.stringify({
			scripts: [{ id: "custom-1", name: "deploy", command: "git push" }],
		});
		const res = await projectScripts({
			sourceKind: "url",
			url: "https://github.com/acme/shop",
			subPath: null,
			metadata,
		});
		expect(res).toEqual([
			{
				runner: "custom",
				id: "custom-1",
				name: "deploy",
				command: "git push",
				line: "git push",
			},
		]);
	});
});

const WINDOWS = process.platform === "win32";
const json = (v: unknown) => JSON.stringify(v);
const APP = {
	setup: { posix: "app-setup", windows: "app-setup.cmd" },
	teardown: { posix: "app-clean", windows: "app-clean" },
};

describe("the saved Setup and Cleanup commands among the scripts", () => {
	const own = { id: "s1", name: "lint", command: "biome check" };

	it("lists them first from the app's settings, marked inherited, with the line this computer runs", () => {
		expect(storedScripts({ metadata: json({ scripts: [own] }) }, APP)).toEqual([
			{
				runner: "custom",
				id: "setup",
				name: "Setup",
				command: "app-setup",
				windows: "app-setup.cmd",
				moments: ["worktree-made"],
				line: WINDOWS ? "app-setup.cmd" : "app-setup",
				inherited: true,
			},
			{
				runner: "custom",
				id: "teardown",
				name: "Cleanup",
				command: "app-clean",
				moments: ["worktree-removed"],
				line: "app-clean",
				inherited: true,
			},
			{ runner: "custom", ...own, line: "biome check" },
		]);
	});

	it("takes the project's own command over the app's, and lists nothing for a blank own one", () => {
		const overrides = json({
			setup: { posix: "mine", windows: "mine" },
			teardown: {},
		});

		expect(storedScripts({ overrides }, APP)).toEqual([
			{
				runner: "custom",
				id: "setup",
				name: "Setup",
				command: "mine",
				moments: ["worktree-made"],
				line: "mine",
			},
		]);
	});

	it("has no line where this system has no command of its own", () => {
		const overrides = json({
			setup: WINDOWS ? { posix: "only-posix" } : { windows: "only-windows" },
		});

		expect(storedScripts({ overrides })).toEqual([
			{
				runner: "custom",
				id: "setup",
				name: "Setup",
				command: WINDOWS ? "only-posix" : "only-windows",
				...(WINDOWS ? {} : { windows: "only-windows" }),
				moments: ["worktree-made"],
			},
		]);
	});

	it("gives a stored script the Windows line on Windows alone", () => {
		const metadata = json({ scripts: [{ ...own, windows: "biome.cmd" }] });
		expect(storedScripts({ metadata })[0]?.line).toBe(
			WINDOWS ? "biome.cmd" : "biome check",
		);
	});

	it("comes with the folder's own declared scripts, from the app's settings too", async () => {
		const dir = folder({ Makefile: "all:\n" });
		const listed = await projectScripts(
			{ sourceKind: "folder", url: dir, subPath: null },
			APP,
		);
		expect(listed.map((s) => s.id ?? s.command)).toEqual([
			"setup",
			"teardown",
			"make all",
		]);
	});
});

describe("editing the saved commands", () => {
	const sign = { tone: 3, kind: "letter" };
	const now = {
		metadata: json({ keep: 1, scripts: [{ id: "s1", name: "a", command: "a" }] }),
		overrides: json({ sign, branchPrefix: "mine" }),
	};
	const setup = {
		op: "update" as const,
		scriptId: "setup",
		name: "Setup",
		command: "pnpm i",
		moments: ["worktree-made" as const],
	};

	it.each([
		["the same line for both systems", undefined, "pnpm i"],
		["its own Windows line", "pnpm.cmd i", "pnpm.cmd i"],
	])("keeps a text change as the project's override, with %s", (_, windows, want) => {
		const next = writeScripts(now, { ...setup, ...(windows ? { windows } : {}) });

		expect(next?.metadata).toBe(now.metadata);
		expect(JSON.parse(next?.overrides ?? "")).toEqual({
			sign,
			branchPrefix: "mine",
			setup: { posix: "pnpm i", windows: want },
		});
	});

	it.each([
		["another name", { name: "Install" }],
		["a folder path", { folder: { path: "web" } }],
		["one repository", { folder: { memberId: "00000000-0000-4000-8000-000000000001" } }],
		["a second moment", { moments: ["worktree-made", "worktree-removed"] as const }],
		["another moment", { moments: ["worktree-removed"] as const }],
		["no moment", { moments: undefined }],
	])("makes a real script of it, first in the list, when it gets %s", (_, change) => {
		const next = writeScripts(now, {
			...setup,
			...(change as Partial<typeof setup>),
		});

		const meta = JSON.parse(next?.metadata ?? "");
		expect(meta.keep).toBe(1);
		expect(meta.scripts).toEqual([
			JSON.parse(
				json({
					id: expect.anything(),
					name: "Setup",
					command: "pnpm i",
					moments: ["worktree-made"],
					...change,
					...("moments" in change && !change.moments ? { moments: undefined } : {}),
				}).replace(/"id":\{[^}]*\}/, `"id":"${meta.scripts[0].id}"`),
			),
			{ id: "s1", name: "a", command: "a" },
		]);
		expect(meta.scripts[0].id).toMatch(/^[0-9a-f-]{36}$/);
		expect(JSON.parse(next?.overrides ?? "")).toEqual({
			sign,
			branchPrefix: "mine",
			setup: {},
		});
	});

	it("removing one leaves a blank override, so the app's never runs in its place", () => {
		const next = writeScripts(now, { op: "remove", scriptId: "teardown" });

		expect(next?.metadata).toBe(now.metadata);
		expect(JSON.parse(next?.overrides ?? "")).toEqual({
			sign,
			branchPrefix: "mine",
			teardown: {},
		});
		expect(storedScripts(next ?? {}, APP).map((s) => s.id)).toEqual([
			"setup",
			"s1",
		]);
	});

	it("refuses to make a script of it on a full list, and still takes a text change", () => {
		const full = {
			metadata: json({
				scripts: Array.from({ length: PROJECT_SCRIPTS_MAX }, (_, i) => ({
					id: `s${i}`,
					name: "n",
					command: "c",
				})),
			}),
			overrides: null,
		};

		expect(writeScripts(full, { ...setup, name: "Install" })).toBeNull();
		expect(JSON.parse(writeScripts(full, setup)?.overrides ?? "")).toEqual({
			setup: { posix: "pnpm i", windows: "pnpm i" },
		});
	});
});

describe("momentScripts", () => {
	const m1 = "00000000-0000-4000-8000-000000000001";
	const m2 = "00000000-0000-4000-8000-000000000002";
	const both = ["worktree-made", "worktree-removed"];
	const metadata = json({
		scripts: [
			{ id: "a", name: "all", command: "all", moments: both },
			{ id: "b", name: "below", command: "below", windows: "below.cmd", folder: { path: "web" }, moments: ["worktree-made"] },
			{ id: "c", name: "one", command: "one", folder: { memberId: m1, path: "svc" }, moments: ["worktree-made"] },
			{ id: "d", name: "press", command: "press" },
		],
	});
	const all = { name: "all", posix: "all", windows: "all" };

	it("runs a folderless script in every checkout below the project's sub-path, and a repository's only there", () => {
		const project = { metadata, subPath: "apps" };
		const shared = [
			{ ...all, in: "apps" },
			{ name: "below", posix: "below", windows: "below.cmd", in: "apps/web" },
		];

		expect(momentScripts(project, { id: m1, overrides: null })).toEqual({
			"worktree-made": [...shared, { name: "one", posix: "one", windows: "one", in: "svc" }],
			"worktree-removed": [{ ...all, in: "apps" }],
		});
		expect(momentScripts(project, { id: m2, overrides: null })).toEqual({
			"worktree-made": shared,
			"worktree-removed": [{ ...all, in: "apps" }],
		});
	});

	it("has no folder for a script of a project without a sub-path", () => {
		expect(momentScripts({ metadata })["worktree-removed"]).toEqual([all]);
	});

	it.each([
		["a command of its own", { posix: "x", windows: "x" }],
		["a blank one", {}],
	])("leaves the folderless scripts out of a moment the repository has %s for", (_, setup) => {
		expect(
			momentScripts({ metadata }, { id: m1, overrides: json({ setup }) }),
		).toEqual({
			"worktree-made": [{ name: "one", posix: "one", windows: "one", in: "svc" }],
			"worktree-removed": [all],
		});
		expect(
			momentScripts({ metadata }, { id: m2, overrides: json({ teardown: setup }) }),
		).toEqual({
			"worktree-made": [all, { name: "below", posix: "below", windows: "below.cmd", in: "web" }],
			"worktree-removed": [],
		});
	});
});

describe("the order of the project's own scripts", () => {
	const metadata = json({
		scripts: ["a", "b", "c"].map((id) => ({ id, name: id, command: id, moments: ["worktree-made"] })),
	});
	const c = { op: "update" as const, scriptId: "c", name: "c", command: "c", moments: ["worktree-made" as const] };

	it.each([
		["first for 0", 0, ["c", "a", "b"]],
		["at its place among them", 1, ["a", "c", "b"]],
	])("puts an edited script %s, the saved commands not counted, and that moment runs in that order", (_, to, want) => {
		const next = writeScripts({ metadata, overrides: null }, { ...c, ...(to === undefined ? {} : { to }) });

		expect(storedScripts(next ?? {}, APP).map((s) => s.id)).toEqual(["setup", "teardown", ...want]);
		expect(momentScripts(next ?? {})["worktree-made"].map((s) => s.name)).toEqual(want);
	});

	it.each([
		["last past the end", 50, ["b", "c", "a"]],
		["where it was when none is given", undefined, ["a", "b", "c"]],
	])("moves the first one %s", (_, to, want) => {
		const next = writeScripts(
			{ metadata, overrides: null },
			{ ...c, scriptId: "a", name: "a", command: "a", ...(to === undefined ? {} : { to }) },
		);

		expect(momentScripts(next ?? {})["worktree-made"].map((s) => s.name)).toEqual(want);
	});
});
