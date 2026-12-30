// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import {
	admissionLegs,
	affectedPins,
	applied,
	bumpVerdict,
	CANDIDATE_ERROR,
	gateVerdict,
	HELD_TITLE,
	heldComment,
	mergeFiles,
	moves,
	pick,
	pickVersion,
	prBody,
	probeArgs,
	publishPr,
	pypiTimes,
	REQUIRED_LEGS,
	readBump,
	reportHeld,
} from "./agent-bump.mjs";
import { AGENTS_DIR, agentPins, ROOT } from "./agent-pins.mjs";

const NOW = Date.parse("2026-11-25T00:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

test("pickVersion takes the newest stable release past its soak, never a prerelease or a fresh one", () => {
	const times = {
		"1.0.0": daysAgo(30),
		"1.1.0": daysAgo(10),
		"1.2.0": daysAgo(4),
		"1.3.0-beta.1": daysAgo(9),
		"1.3.0": daysAgo(1),
	};
	assert.equal(
		pickVersion(times, { current: "1.0.0", days: 3, now: NOW }),
		"1.2.0",
	);
	assert.equal(
		pickVersion(times, { current: "1.2.0", days: 3, now: NOW }),
		null,
	);
	assert.equal(
		pickVersion(times, { current: "1.0.0", days: 7, now: NOW }),
		"1.1.0",
	);
});

test("pickVersion never picks a release whose publish time is missing", () => {
	assert.equal(
		pickVersion(
			{ "2.0.0": undefined },
			{ current: "1.0.0", days: 3, now: NOW },
		),
		null,
	);
});

test("pypiTimes dates a release by its first upload and drops yanked and empty releases", async () => {
	const asked = [];
	const times = await pypiTimes("acme", async (url) => {
		asked.push(url);
		return {
			releases: {
				"0.1.0": [
					{ upload_time_iso_8601: "2026-01-02T00:00:00Z" },
					{ upload_time_iso_8601: "2026-01-01T00:00:00Z" },
				],
				"0.2.0": [
					{ upload_time_iso_8601: "2026-02-01T00:00:00Z", yanked: true },
				],
				"0.3.0": [],
			},
		};
	});
	assert.deepEqual(asked, ["https://pypi.org/pypi/acme/json"]);
	assert.deepEqual(times, { "0.1.0": "2026-01-01T00:00:00Z" });
});

const claude = {
	agent: "claude-code",
	cli: {
		package: "@anthropic-ai/claude-code",
		version: "2.0.0",
		channel: "npm",
	},
	adapter: {
		package: "@agentclientprotocol/claude-agent-acp",
		version: "0.9.0",
	},
	tested: { version: "0.9.0", date: "2026-01-01", companion: "2.0.0" },
	minimumReleaseAgeDays: 3,
};

test("pick moves the CLI and its adapter together, each on its own soak, and is null when neither moved", async () => {
	const timesOf = async (pkg) =>
		pkg === claude.cli.package
			? { "2.0.0": daysAgo(40), "2.1.0": daysAgo(5) }
			: { "0.9.0": daysAgo(40), "0.10.0": daysAgo(1) };
	assert.deepEqual(await pick(claude, { now: NOW, timesOf }), {
		agent: "claude-code",
		cli: "2.1.0",
		adapter: null,
	});
	const still = async (pkg) =>
		pkg === claude.cli.package
			? { "2.0.0": daysAgo(40) }
			: { "0.9.0": daysAgo(40) };
	assert.equal(await pick(claude, { now: NOW, timesOf: still }), null);
});

test("apply writes the new pin, the adapter dependency pnpm installs, and the tested pair it proves", () => {
	const out = applied(
		claude,
		{ "@agentclientprotocol/claude-agent-acp": "0.9.0", other: "1.0.0" },
		{
			cli: "2.1.0",
			adapter: "0.10.0",
			date: "2026-11-25",
		},
	);
	assert.deepEqual(out.pin, {
		cli: {
			package: "@anthropic-ai/claude-code",
			version: "2.1.0",
			channel: "npm",
		},
		adapter: {
			package: "@agentclientprotocol/claude-agent-acp",
			version: "0.10.0",
		},
		tested: { version: "0.10.0", date: "2026-11-25", companion: "2.1.0" },
	});
	assert.deepEqual(out.adapters, {
		"@agentclientprotocol/claude-agent-acp": "0.10.0",
		other: "1.0.0",
	});
});

test("apply leaves a Python pin's hand-recorded tested alone", () => {
	const deep = {
		agent: "deepagents",
		cli: { package: "deepagents-code", version: "0.1.0", channel: "pypi" },
		tested: { version: "0.1.5", date: "2026-09-23" },
		minimumReleaseAgeDays: 3,
	};
	assert.deepEqual(
		applied(deep, {}, { cli: "0.3.0", date: "2026-11-25" }).pin,
		{
			cli: { package: "deepagents-code", version: "0.3.0", channel: "pypi" },
			tested: { version: "0.1.5", date: "2026-09-23" },
		},
	);
});

const legs = (digest, okWin = true, okMac = true) => [
	{ os: "ubuntu-latest", digest, ok: true },
	{ os: "macos-latest", digest, ok: okMac },
	{ os: "windows-latest", digest, ok: okWin },
];

test("the gate publishes when every leg passed, and holds on a failed one", () => {
	assert.deepEqual(gateVerdict(legs("aaa"), "aaa"), {
		verdict: "publish",
		failing: [],
	});
	assert.deepEqual(gateVerdict(legs("bbb", false), "bbb"), {
		verdict: "hold",
		failing: ["windows-latest"],
	});
	assert.deepEqual(gateVerdict(legs("bbb", true, false), "bbb"), {
		verdict: "hold",
		failing: ["macos-latest"],
	});
});

test("each agent's gate reads only its own legs: one failing agent holds, the other publishes (class B)", (t) => {
	const { jobs } = parse(
		readFileSync(join(ROOT, ".github/workflows/agent-bump.yml"), "utf8"),
	);
	const upload = jobs.conformance.steps.find((st) =>
		st.with?.name?.startsWith("leg-"),
	).with.name;
	const { pattern } = jobs.publish.steps.find((st) =>
		st.uses?.startsWith("actions/download-artifact@"),
	).with;
	const named = (text, agent, os = "") =>
		text.replace("${{ inputs.agent }}", agent).replace("${{ matrix.os }}", os);
	// One run's artifacts: every agent's legs share a namespace and the same file names.
	const artifacts = ["codex", "opencode"].flatMap((agent) =>
		REQUIRED_LEGS.map((os) => ({
			name: named(upload, agent, os),
			file: `leg-${os}.json`,
			leg: {
				os,
				digest: "d1",
				ok: !(agent === "codex" && os === "windows-latest"),
			},
		})),
	);
	const gate = (agent) => {
		const dir = mkdtempSync(join(tmpdir(), "agent-bump-legs-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const glob = new RegExp(`^${named(pattern, agent).replaceAll("*", ".*")}$`);
		for (const a of artifacts.filter((a) => glob.test(a.name)))
			writeFileSync(join(dir, a.file), JSON.stringify(a.leg));
		return execFileSync(
			process.execPath,
			[
				join(ROOT, "scripts/agent-bump.mjs"),
				"gate",
				"--legs",
				dir,
				"--digest",
				"d1",
			],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
		);
	};
	assert.equal(gate("codex"), "verdict=hold\nwhy=held: windows-latest\n");
	assert.equal(gate("opencode"), "verdict=publish\nwhy=every leg passed\n");
});

test("a missing leg, or a leg that tested another candidate, holds the bump", () => {
	assert.deepEqual(
		gateVerdict([{ os: "ubuntu-latest", digest: "aaa", ok: true }], "aaa"),
		{
			verdict: "hold",
			failing: ["macos-latest", "windows-latest"],
		},
	);
	assert.deepEqual(gateVerdict(legs("old"), "new"), {
		verdict: "hold",
		failing: ["ubuntu-latest", "macos-latest", "windows-latest"],
	});
});

test("the probe runs the adapter with its CLI as companion, or the CLI alone", () => {
	assert.deepEqual(probeArgs(claude), [
		"--agent",
		"claude-code",
		"--version",
		"0.9.0",
		"--companion",
		"2.0.0",
	]);
	assert.deepEqual(
		probeArgs({ agent: "opencode", cli: { version: "0.60.0" } }),
		["--agent", "opencode", "--version", "0.60.0"],
	);
});

test("a held candidate's comment opens with its marker and names the failed legs", () => {
	assert.equal(
		heldComment(claude, ["windows-latest"], "https://example.test/run/1"),
		[
			"<!-- pin-held:claude-code 2.0.0 (adapter 0.9.0) -->",
			"**claude-code 2.0.0 (adapter 0.9.0) is held.** It failed conformance on windows-latest, so its pin.json stays where it was and no PR opens.",
			"",
			"Run: https://example.test/run/1. The legs' logs name each failing probe fact or matrix row.",
		].join("\n"),
	);
});

test("hold reports the candidate and only its failed leg, and a repeat edits that comment", () => {
	const comments = [];
	const writes = [];
	const api = (args) => {
		const [a, b] = args;
		if (a === "issue" && b === "list")
			return JSON.stringify([{ number: 7, title: HELD_TITLE }]);
		if (a === "repo") return "o/r\n";
		if (a === "api" && b === "repos/o/r/issues/7/comments")
			return JSON.stringify(comments);
		writes.push(args.slice(0, 4));
		if (a === "issue") comments.push({ id: 11, body: args[4] });
		else comments[0].body = args[5].slice("body=".length);
		return "";
	};
	for (const run of ["https://example.test/1", "https://example.test/2"])
		reportHeld(
			claude,
			legs("d1", false),
			{ cli: "2.1.0", adapter: "0.10.0", digest: "d1", run },
			api,
		);
	assert.deepEqual(writes, [
		["issue", "comment", "7", "--body"],
		["api", "-X", "PATCH", "repos/o/r/issues/comments/11"],
	]);
	assert.deepEqual(comments, [
		{
			id: 11,
			body: [
				"<!-- pin-held:claude-code 2.1.0 (adapter 0.10.0) -->",
				"**claude-code 2.1.0 (adapter 0.10.0) is held.** It failed conformance on windows-latest, so its pin.json stays where it was and no PR opens.",
				"",
				"Run: https://example.test/2. The legs' logs name each failing probe fact or matrix row.",
			].join("\n"),
		},
	]);
});

test("the hold step passes the candidate's versions and digest to the report", () => {
	const wf = parse(
		readFileSync(join(ROOT, ".github/workflows/agent-bump.yml"), "utf8"),
	);
	const step = wf.jobs.publish.steps.find(
		(st) => st.name === "Report the held candidate on the pin-bump issue",
	);
	assert.deepEqual(
		[step.env.CLI, step.env.ADAPTER, step.env.DIGEST],
		["cli", "adapter", "digest"].map(
			(k) => `\${{ needs.candidate.outputs.${k} }}`,
		),
	);
	assert.equal(
		step.run,
		'node scripts/agent-bump.mjs hold --agent "$AGENT" ${CLI:+--cli "$CLI"} ${ADAPTER:+--adapter "$ADAPTER"} \\\n  --legs "$RUNNER_TEMP/bump" --digest "$DIGEST" --run "$RUN_URL"\n',
	);
});

test("moves lists the CLI and the adapter that changed, as agent-facts reads them", () => {
	const after = {
		...claude,
		cli: { ...claude.cli, version: "2.1.0" },
		adapter: { ...claude.adapter, version: "0.10.0" },
	};
	assert.deepEqual(moves(claude, after), [
		{
			package: "@anthropic-ai/claude-code",
			current: "2.0.0",
			version: "2.1.0",
		},
		{
			package: "@agentclientprotocol/claude-agent-acp",
			current: "0.9.0",
			version: "0.10.0",
		},
	]);
	assert.deepEqual(moves(claude, claude), []);
});

test("proofs.yml gets one qualification leg per pin, with its package, binary and tier", () => {
	const pins = [
		{ agent: "a", cli: { package: "@x/a", bin: "a-cli" }, tier: 1 },
		{ agent: "b", cli: { package: "b-py", bin: "bb" }, tier: 2 },
	];
	assert.deepEqual(admissionLegs(pins), [
		{ harness: "a", pin: "@x/a", binary: "a-cli", tier: 1 },
		{ harness: "b", pin: "b-py", binary: "bb", tier: 2 },
	]);
	assert.deepEqual(
		admissionLegs(agentPins()).map((l) => [l.harness, l.tier]),
		[
			["claude-code", 1],
			["codex", 1],
			["opencode", 1],
		],
	);
});

test("the commands a job runs before any install need no package", (t) => {
	const bare = mkdtempSync(join(tmpdir(), "agent-bump-bare-"));
	t.after(() => rmSync(bare, { recursive: true, force: true }));
	mkdirSync(join(bare, "scripts"));
	for (const f of [
		"scripts/agent-bump.mjs",
		"scripts/agent-pins.mjs",
		AGENTS_DIR,
	])
		cpSync(join(ROOT, f), join(bare, f), { recursive: true });
	const legsDir = join(bare, "legs");
	mkdirSync(legsDir);
	for (const os of REQUIRED_LEGS)
		writeFileSync(
			join(legsDir, `leg-${os}.json`),
			JSON.stringify({ os, ok: true, digest: "d1" }),
		);
	const run = (...args) =>
		execFileSync(
			process.execPath,
			[join(bare, "scripts/agent-bump.mjs"), ...args],
			{ cwd: bare, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
		);
	assert.deepEqual(JSON.parse(run("legs")), admissionLegs(agentPins()));
	assert.deepEqual(
		JSON.parse(run("matrix")),
		agentPins().map((p) => p.agent),
	);
	assert.equal(
		run("gate", "--legs", legsDir, "--digest", "d1"),
		"verdict=publish\nwhy=every leg passed\n",
	);
	const opencode = agentPins().find((p) => p.agent === "opencode");
	assert.equal(run("body", "--agent", "opencode"), `${prBody(opencode)}\n`);
});

test("apply writes the pin and the adapters manifest Biome-clean, a short array on one line", (t) => {
	const repo = mkdtempSync(join(tmpdir(), "agent-bump-apply-"));
	t.after(() => rmSync(repo, { recursive: true, force: true }));
	for (const f of [
		"scripts/agent-bump.mjs",
		"scripts/agent-pins.mjs",
		"scripts/lib",
		"biome.json",
		".gitignore",
		// Biome refuses a config naming a plugin or stylesheet that is gone.
		"tools/lint",
		"apps/web/biome-plugins",
		"apps/web/src/app.css",
	])
		cpSync(join(ROOT, f), join(repo, f), { recursive: true });
	// A junction on Windows, which needs no privilege; elsewhere a plain symlink.
	symlinkSync(
		join(ROOT, "node_modules"),
		join(repo, "node_modules"),
		"junction",
	);
	const write = (file, data) => {
		mkdirSync(dirname(join(repo, file)), { recursive: true });
		writeFileSync(join(repo, file), `${JSON.stringify(data, null, "\t")}\n`);
	};
	const deepPin = `${AGENTS_DIR}/deepagents/pin.json`;
	const claudePin = `${AGENTS_DIR}/claude-code/pin.json`;
	const manifest = "packages/agent-adapters/package.json";
	write(deepPin, {
		cli: { package: "deepagents-code", version: "0.1.0", channel: "pypi" },
		with: ["deepagents-acp"],
	});
	write(claudePin, {
		cli: claude.cli,
		adapter: claude.adapter,
		tested: claude.tested,
	});
	write(manifest, {
		files: ["dist"],
		devDependencies: { "@agentclientprotocol/claude-agent-acp": "0.9.0" },
	});
	const apply = (...args) =>
		execFileSync(
			process.execPath,
			[join(repo, "scripts/agent-bump.mjs"), "apply", ...args],
			{ cwd: repo, stdio: "pipe" },
		);
	apply("--agent", "deepagents", "--cli", "0.1.1", "--date", "2026-11-25");
	apply(
		"--agent",
		"claude-code",
		"--cli",
		"2.1.0",
		"--adapter",
		"0.10.0",
		"--date",
		"2026-11-25",
	);
	const read = (file) => readFileSync(join(repo, file), "utf8");
	assert.equal(
		read(deepPin),
		`{
	"cli": {
		"package": "deepagents-code",
		"version": "0.1.1",
		"channel": "pypi"
	},
	"with": ["deepagents-acp"]
}
`,
	);
	const { cli, adapter, tested } = JSON.parse(read(claudePin));
	assert.deepEqual(
		{ cli, adapter, tested },
		{
			cli: { ...claude.cli, version: "2.1.0" },
			adapter: { ...claude.adapter, version: "0.10.0" },
			tested: { version: "0.10.0", date: "2026-11-25", companion: "2.1.0" },
		},
	);
	// Biome keeps a package.json's arrays expanded, unlike any other JSON file's.
	assert.equal(
		read(manifest),
		`{
	"files": [
		"dist"
	],
	"devDependencies": {
		"@agentclientprotocol/claude-agent-acp": "0.10.0"
	}
}
`,
	);
	const format = spawnSync(
		process.execPath,
		[
			createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome"),
			"format",
			deepPin,
			claudePin,
			manifest,
		],
		{ cwd: repo, encoding: "utf8" },
	);
	assert.equal(format.status, 0, format.stdout + format.stderr);
	// The count shows Biome read all three: an ignored path would also exit 0.
	assert.match(format.stdout + format.stderr, /Checked 3 files/);
});

test("proofs.yml fails the legs step when the script fails, never an empty matrix", () => {
	const wf = parse(
		readFileSync(join(ROOT, ".github/workflows/proofs.yml"), "utf8"),
	);
	// An assignment carries the command's exit status; `echo "$(…)"` drops it.
	assert.equal(
		wf.jobs["agent-legs"].steps.find((st) => st.id === "legs").run,
		'legs=$(node scripts/agent-bump.mjs affected-legs)\necho "legs=$legs" >> "$GITHUB_OUTPUT"\n',
	);
});

test("proofs.yml reads the PR's merge commit and labels for its legs, and skips the matrix only on an exact []", () => {
	const { jobs } = parse(
		readFileSync(join(ROOT, ".github/workflows/proofs.yml"), "utf8"),
	);
	const steps = jobs["agent-legs"].steps;
	assert.equal(steps[0].with["fetch-depth"], 2);
	assert.deepEqual(steps.find((st) => st.id === "legs").env, {
		LABELS: "${{ toJSON(github.event.pull_request.labels.*.name) }}",
	});
	assert.equal(
		jobs["harness-admission"].if,
		"needs.agent-legs.outputs.legs != '[]'",
	);
});

const qualified = (files, over = {}) =>
	affectedPins({ pins: agentPins(), files, ...over }).pins.map((p) => p.agent);
const EVERY_AGENT = ["claude-code", "codex", "opencode"];
const MIGRATION =
	"packages/@prismalens/database/prisma/sqlite/schema/20261227010000_message_behind_apps/migration.sql";

test("a migration, a scripted session, the UI, tests and docs qualify no agent", () => {
	assert.deepEqual(
		qualified([
			MIGRATION,
			"packages/@prismalens/database/prisma/sqlite/schema/app.prisma",
			"apps/runtime/src/automation/wakes/inbox.service.ts",
			"apps/runtime/src/threads/tree/thread-tree.service.ts",
			"apps/runtime/src/transport/tool-clients/outside-admission.service.ts",
			"apps/runtime/src/agents/engine/runner/acp-client.test.ts",
			"apps/runtime/test/scenarios/message-origin.int.spec.ts",
			"apps/web/src/routes/index.tsx",
			"scripts/fakes/sessions/compact-held.json",
			"docs/internals/03_threads.md",
		]),
		[],
	);
});

test("one agent's own files qualify that agent, and two agents' files both", () => {
	const own = [
		"packages/wire/src/providers/agent/codex/pin.json",
		"packages/agent-host/src/registry/agents/codex.ts",
		"scripts/agent-locks/codex/package-lock.json",
	];
	assert.deepEqual(
		own.map((f) => qualified([f, MIGRATION])),
		[["codex"], ["codex"], ["codex"]],
	);
	assert.deepEqual(
		qualified([
			"scripts/agent-locks/opencode-ai/plugin-deps/package.json",
			"packages/agent-host/src/registry/agents/claude-code.ts",
		]),
		["claude-code", "opencode"],
	);
});

test("a file every agent runs through, or one on no rule, qualifies every agent whatever changes beside it", () => {
	const shared = [
		"apps/runtime/src/agents/engine/run/run-thread.ts",
		"apps/runtime/src/transport/gateway/tools/threads.ts",
		"apps/runtime/src/threads/asks/ask-action.ts",
		"apps/runtime/scripts/engine/acp-matrix.ts",
		"apps/runtime/package.json",
		"packages/wire/src/schemas/thread-run.ts",
		"packages/wire/src/providers/agent/family.ts",
		"packages/agent-host/src/registry/agents/cursor.ts",
		"packages/agent-host/src/registry/facts.ts",
		"scripts/fakes/scenarios/admission.json",
		"scripts/lib/windows-process-tree.mjs",
		".github/workflows/proofs.yml",
		"pnpm-lock.yaml",
		"a-new-folder/file.ts",
	];
	assert.deepEqual(
		shared.map((f) =>
			qualified([
				MIGRATION,
				"packages/wire/src/providers/agent/codex/pin.json",
				f,
			]),
		),
		shared.map(() => EVERY_AGENT),
	);
});

test("an unreadable change, a release, a pin bump and an opt-in label qualify every agent", () => {
	assert.deepEqual(
		[
			qualified(null),
			qualified([]),
			qualified([MIGRATION], { headRef: "release-please--branches--main" }),
			qualified([MIGRATION], { headRef: "pin-bump/codex" }),
			qualified([MIGRATION], { labels: ["full-ci"] }),
			qualified([MIGRATION], { labels: ["tool-search"] }),
		],
		Array(6).fill(EVERY_AGENT),
	);
	assert.deepEqual(qualified([MIGRATION], { labels: ["other"] }), []);
});

test("every file the qualification scripts load qualifies an agent", () => {
	const seen = new Set();
	const queue = [
		"scripts/admission-fake.mjs",
		"apps/runtime/scripts/engine/acp-admission.ts",
		"apps/runtime/scripts/engine/acp-matrix.ts",
		// Data the scripted model reads by joined paths, which the walk below cannot follow.
		...readdirSync(join(ROOT, "scripts/fakes/scenarios"), { recursive: true })
			.filter((f) => f.endsWith(".json"))
			.map((f) => `scripts/fakes/scenarios/${f.replaceAll("\\", "/")}`),
	];
	for (let file = queue.pop(); file; file = queue.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		if (file.endsWith(".json")) continue;
		const text = readFileSync(join(ROOT, file), "utf8").replace(
			/^(import|export) type [^;]*;/gm,
			"",
		);
		// Any quoted relative module, so a path given to `new URL` counts beside an import.
		for (const [, to] of text.matchAll(/"(\.\.?\/[^"\s]+\.m?[jt]s)"/g)) {
			const at = join(ROOT, dirname(file), to);
			const found = [at, at.replace(/\.js$/, ".ts")].find((p) => existsSync(p));
			if (found) queue.push(relative(ROOT, found).replaceAll("\\", "/"));
		}
	}
	// The walk went through the engine and the tools the stub gateway loads by path.
	assert.deepEqual(
		[
			"apps/runtime/src/agents/engine/runner/acp-client.ts",
			"apps/runtime/src/transport/gateway/tools/threads.ts",
			"apps/runtime/src/threads/asks/ask-action.ts",
		].filter((f) => !seen.has(f)),
		[],
	);
	assert.deepEqual(
		[...seen].filter((f) => qualified([f]).length === 0),
		[],
	);
});

test("affected-legs reads a PR's merge commit, and gives every leg for a plain commit or another event", (t) => {
	const repo = mkdtempSync(join(tmpdir(), "agent-bump-merge-"));
	t.after(() => rmSync(repo, { recursive: true, force: true }));
	mkdirSync(join(repo, "scripts"));
	for (const f of [
		"scripts/agent-bump.mjs",
		"scripts/agent-pins.mjs",
		AGENTS_DIR,
	])
		cpSync(join(ROOT, f), join(repo, f), { recursive: true });
	const git = (...args) =>
		execFileSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@t", ...args],
			{ cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
		);
	const legs = (GITHUB_EVENT_NAME, LABELS = "[]") =>
		JSON.parse(
			execFileSync(
				process.execPath,
				[join(repo, "scripts/agent-bump.mjs"), "affected-legs"],
				{
					encoding: "utf8",
					stdio: ["ignore", "pipe", "pipe"],
					env: {
						...process.env,
						GITHUB_EVENT_NAME,
						GITHUB_HEAD_REF: "x",
						LABELS,
					},
				},
			),
		);
	const every = admissionLegs(agentPins());
	git("init", "-q", "-b", "main");
	writeFileSync(join(repo, "engine.ts"), "a\nb\nc\n");
	git("add", ".");
	git("commit", "-q", "-m", "base");
	assert.equal(mergeFiles(repo), null);
	assert.deepEqual(legs("pull_request"), every);

	git("checkout", "-q", "-b", "pr");
	mkdirSync(join(repo, "docs"));
	writeFileSync(join(repo, "docs/a.md"), "a");
	git("add", ".");
	git("commit", "-q", "-m", "docs");
	git("checkout", "-q", "main");
	git("commit", "-q", "--allow-empty", "-m", "main moved");
	git("merge", "-q", "--no-ff", "-m", "merge", "pr");
	assert.deepEqual(mergeFiles(repo), ["docs/a.md"]);
	assert.deepEqual(legs("pull_request"), []);
	assert.deepEqual(legs("pull_request", '["full-ci"]'), every);
	assert.deepEqual(legs("schedule"), every);

	// A file moved into docs still counts under the name it left.
	git("checkout", "-q", "-b", "move");
	git("mv", "engine.ts", "docs/engine.ts");
	git("commit", "-q", "-m", "move");
	git("checkout", "-q", "main");
	git("merge", "-q", "--no-ff", "-m", "merge move", "move");
	assert.deepEqual(mergeFiles(repo), ["docs/engine.ts", "engine.ts"]);
	assert.deepEqual(legs("pull_request"), every);
});

test("a candidate publishes only past the product's launch path on Linux and a spaced install on Windows (classes L, P)", () => {
	const wf = parse(
		readFileSync(join(ROOT, ".github/workflows/agent-bump.yml"), "utf8"),
	);
	const leg = wf.jobs.conformance;
	assert.deepEqual(leg.strategy.matrix.os, REQUIRED_LEGS);
	assert.deepEqual(leg.strategy.matrix.os, [
		"ubuntu-latest",
		"macos-latest",
		"windows-latest",
	]);
	const runs = (text) =>
		leg.steps.filter((st) => (st.run ?? "").includes(text));
	// The probe answers initialize alone; the admission launches through the product (#1093).
	assert.deepEqual(
		runs('admission-fake.mjs "$AGENT"').map((st) => st.if),
		["runner.os == 'Linux'"],
	);
	assert.deepEqual(
		runs('--into "$RUNNER_TEMP/dir with space"').map((st) => st.if),
		[undefined],
	);
	// A failed step fails the job, and the job's status is what the gate reads.
	assert.equal(
		leg.steps.find(
			(st) => st.name === "Record this leg's result for the publish gate",
		).env.OK,
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a template.
		"${{ job.status == 'success' }}",
	);
});

const ERR_RUN = "https://example.test/err";
const gateCli = (dir) =>
	execFileSync(
		process.execPath,
		[
			join(ROOT, "scripts/agent-bump.mjs"),
			"gate",
			"--legs",
			dir,
			"--digest",
			"d1",
		],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
	);

test("CANDIDATE_ERROR names the file a failed candidate build leaves", () => {
	assert.equal(CANDIDATE_ERROR, "candidate-error.txt");
});

test("readBump reads a missing folder as no legs and no candidate error", () => {
	const missing = join(mkdtempSync(join(tmpdir(), "bump-")), "absent");
	assert.deepEqual(readBump(missing), { legs: [] });
});

test("readBump returns the parsed legs and the candidate's error text", () => {
	const dir = mkdtempSync(join(tmpdir(), "bump-"));
	try {
		writeFileSync(
			join(dir, "leg-ubuntu-latest.json"),
			JSON.stringify({ os: "ubuntu-latest", digest: "d1", ok: true }),
		);
		writeFileSync(join(dir, CANDIDATE_ERROR), "uv could not resolve\n");
		assert.deepEqual(readBump(dir), {
			legs: [{ os: "ubuntu-latest", digest: "d1", ok: true }],
			candidateError: "uv could not resolve\n",
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("bumpVerdict holds on candidate even when every leg passed, and defers to the legs otherwise", () => {
	assert.deepEqual(
		bumpVerdict({ legs: legs("d1"), digest: "d1", candidateError: "boom" }),
		{ verdict: "hold", failing: ["candidate"] },
	);
	assert.deepEqual(bumpVerdict({ legs: legs("d1"), digest: "d1" }), {
		verdict: "publish",
		failing: [],
	});
});

test("heldComment quotes a candidate error indented four spaces, line by line", () => {
	assert.equal(
		heldComment(claude, ["candidate"], ERR_RUN, "no solution\nfor foo"),
		[
			"<!-- pin-held:claude-code 2.0.0 (adapter 0.9.0) -->",
			"**claude-code 2.0.0 (adapter 0.9.0) is held.** Its candidate could not be built, so no conformance leg ran, its pin.json stays where it was and no PR opens.",
			"",
			"    no solution",
			"    for foo",
			"",
			`Run: ${ERR_RUN}. The candidate job's log has the full output.`,
		].join("\n"),
	);
});

test("heldComment says the candidate job left no error text for an empty or blank error", () => {
	const expected = (err) =>
		heldComment(claude, ["candidate"], ERR_RUN, err).split("\n")[3];
	assert.equal(expected(""), "    (the candidate job left no error text)");
	assert.equal(expected("  \n "), "    (the candidate job left no error text)");
});

test("reportHeld posts the candidate wording when the candidate error is given", () => {
	const posted = [];
	const api = (args) => {
		const [a, b] = args;
		if (a === "issue" && b === "list")
			return JSON.stringify([{ number: 7, title: HELD_TITLE }]);
		if (a === "repo") return "o/r\n";
		if (a === "api") return JSON.stringify([]);
		if (a === "issue") posted.push(args[4]);
		return "";
	};
	reportHeld(
		claude,
		[],
		{
			cli: "2.1.0",
			adapter: "0.10.0",
			digest: "d1",
			run: ERR_RUN,
			candidateError: "uv failed",
		},
		api,
	);
	assert.deepEqual(posted, [
		[
			"<!-- pin-held:claude-code 2.1.0 (adapter 0.10.0) -->",
			"**claude-code 2.1.0 (adapter 0.10.0) is held.** Its candidate could not be built, so no conformance leg ran, its pin.json stays where it was and no PR opens.",
			"",
			"    uv failed",
			"",
			`Run: ${ERR_RUN}. The candidate job's log has the full output.`,
		].join("\n"),
	]);
});

test("the gate command holds on candidate for a folder holding candidate-error.txt", () => {
	const dir = mkdtempSync(join(tmpdir(), "bump-"));
	try {
		writeFileSync(join(dir, CANDIDATE_ERROR), "uv failed");
		assert.equal(gateCli(dir), "verdict=hold\nwhy=held: candidate\n");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the gate command holds on both required legs for a missing folder instead of crashing", () => {
	const missing = join(mkdtempSync(join(tmpdir(), "bump-")), "absent");
	assert.equal(
		gateCli(missing),
		"verdict=hold\nwhy=held: ubuntu-latest, macos-latest, windows-latest\n",
	);
});

test("publish runs unless candidate returned found=false, reddens when discovery gave no verdict, and candidate stays continue-on-error", () => {
	const wf = parse(
		readFileSync(join(ROOT, ".github/workflows/agent-bump.yml"), "utf8"),
	);
	assert.equal(
		wf.jobs.publish.if,
		"always() && needs.candidate.outputs.found != 'false'",
	);
	assert.equal(wf.jobs.publish["continue-on-error"], undefined);
	assert.equal(wf.jobs.candidate["continue-on-error"], true);
	const guard = wf.jobs.publish.steps[0];
	assert.equal(guard?.name, "Discovery reached a verdict");
	assert.equal(guard?.if, "needs.candidate.outputs.found != 'true'");
	assert.deepEqual(guard?.env, {
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a template.
		AGENT: "${{ inputs.agent }}",
	});
	assert.equal(typeof guard?.run, "string");
	assert.match(guard.run, /::error::/);
	assert.match(
		guard.run,
		/the candidate job gave no pick result, so there is no verdict; see its log/,
	);
	assert.match(guard.run, /\bexit 1\b/);
});

test("the Discovery reached a verdict step prints the error for AGENT and exits 1", (t) => {
	const probe = spawnSync("bash", ["-c", "true"], { encoding: "utf8" });
	if (probe.error || probe.status !== 0) {
		t.skip("bash is not available on this host");
		return;
	}
	const wf = parse(
		readFileSync(join(ROOT, ".github/workflows/agent-bump.yml"), "utf8"),
	);
	const guard = wf.jobs.publish.steps[0];
	assert.equal(guard?.name, "Discovery reached a verdict");
	assert.equal(typeof guard?.run, "string");
	const r = spawnSync("bash", ["-e", "-c", guard.run], {
		encoding: "utf8",
		env: { ...process.env, AGENT: "codex" },
	});
	assert.equal(r.status, 1);
	assert.equal(
		r.stdout + r.stderr,
		"::error::codex: the candidate job gave no pick result, so there is no verdict; see its log\n",
	);
});

// A fake `gh` that answers `pr list --head <b> --state <s>` from the PRs it holds, as GitHub does.
const prsApi = (prs) => {
	const writes = [];
	const api = (args) => {
		if (args[0] === "pr" && args[1] === "list") {
			const flag = (n) => args[args.indexOf(n) + 1];
			const state = args.includes("--state") ? flag("--state") : "open";
			return JSON.stringify(
				prs
					.filter((p) => p.head === flag("--head"))
					.filter((p) => state === "all" || p.state === state.toUpperCase())
					.map(({ number }) => ({ number })),
			);
		}
		writes.push(args);
		return "";
	};
	return { api, writes };
};

test("publishPr opens a new PR when the branch's only PR is merged, never editing the merged one", () => {
	const { api, writes } = prsApi([
		{ number: 1299, head: "pin-bump/opencode", state: "MERGED" },
	]);
	publishPr(
		"pin-bump/opencode",
		"chore(agents): opencode pin to 0.72.0",
		"/b.md",
		api,
	);
	assert.deepEqual(writes, [
		[
			"pr",
			"create",
			"--head",
			"pin-bump/opencode",
			"--title",
			"chore(agents): opencode pin to 0.72.0",
			"--body-file",
			"/b.md",
		],
	]);
});

test("publishPr edits the branch's open PR by number in place of opening another", () => {
	const { api, writes } = prsApi([
		{ number: 1299, head: "pin-bump/opencode", state: "MERGED" },
		{ number: 1430, head: "pin-bump/opencode", state: "OPEN" },
	]);
	publishPr(
		"pin-bump/opencode",
		"chore(agents): opencode pin to 0.72.0",
		"/b.md",
		api,
	);
	assert.deepEqual(writes, [
		[
			"pr",
			"edit",
			"1430",
			"--title",
			"chore(agents): opencode pin to 0.72.0",
			"--body-file",
			"/b.md",
		],
	]);
});

test("the publish step hands the PR to agent-bump.mjs pr, with no gh lookup of its own", () => {
	const wf = parse(
		readFileSync(join(ROOT, ".github/workflows/agent-bump.yml"), "utf8"),
	);
	const step = wf.jobs.publish.steps.find(
		(st) => st.name === "Open or update the agent's pin-bump PR",
	);
	const lines = step.run.trim().split("\n");
	assert.equal(
		lines.at(-1),
		'node scripts/agent-bump.mjs pr --branch "$branch" --title "$title" --body-file "$RUNNER_TEMP/body.md"',
	);
	assert.deepEqual(
		lines.filter((l) => /\bgh pr\b/.test(l)),
		[],
	);
});
