// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a `CI` run runs for a given push (#1052, #1053), with the package tiers read from turbo's own graph. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { parse, stringify } from "yaml";
import {
	awaitPushRun,
	countsAsProof,
	DRAFT_PLAN_JOB,
	DRAFT_REASON,
	draftE2e,
	e2eFree,
	firstProof,
	PLAN_JOB,
	plan,
	releaseMetadataOnly,
	SCAN_PATHS,
	TIER_PACKAGES,
	turboPackages,
	WORKFLOW_JOBS,
	workflowNeeds,
} from "./ci-plan.mjs";

const ROOT = join(import.meta.dirname, "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const turbo = [
	process.execPath,
	createRequire(join(ROOT, "package.json")).resolve("turbo/bin/turbo"),
];

/** The workspace's packages as their own manifests declare them: name, path, and the workspace packages each uses. */
function workspace() {
	const found = [];
	for (const base of ["apps", "packages"])
		for (const entry of readdirSync(join(ROOT, base), {
			withFileTypes: true,
		})) {
			const path = `${base}/${entry.name}`;
			let manifest;
			try {
				manifest = JSON.parse(
					readFileSync(join(ROOT, path, "package.json"), "utf8"),
				);
			} catch {
				continue;
			}
			found.push({ name: manifest.name, path, manifest });
		}
	const names = new Set(found.map((p) => p.name));
	return found.map(({ name, path, manifest }) => ({
		name,
		path,
		uses: Object.keys({
			...manifest.dependencies,
			...manifest.devDependencies,
		}).filter((d) => names.has(d)),
	}));
}

const PACKAGES = workspace();

/** A throwaway git repo with this workspace's packages and their dependency edges, for turbo to read. */
function fixtureRepo() {
	const dir = mkdtempSync(join(tmpdir(), "ci-plan-"));
	const write = (/** @type {string} */ file, /** @type {unknown} */ body) => {
		mkdirSync(dirname(join(dir, file)), { recursive: true });
		writeFileSync(
			join(dir, file),
			typeof body === "string" ? body : `${JSON.stringify(body, null, 2)}\n`,
		);
	};
	write("package.json", {
		name: "fixture-root",
		private: true,
		packageManager: "pnpm@9.15.0",
	});
	write("pnpm-workspace.yaml", "packages:\n  - apps/*\n  - packages/*\n");
	write("turbo.json", { tasks: { build: {} } });
	write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
	for (const p of PACKAGES)
		write(`${p.path}/package.json`, {
			name: p.name,
			version: "0.0.0",
			dependencies: Object.fromEntries(p.uses.map((d) => [d, "workspace:*"])),
		});
	/** Edits a file the way its format allows, so turbo can still parse the manifests and the lockfile. */
	const touch = (/** @type {string} */ f) => {
		const at = join(dir, f);
		const body = existsSync(at) ? readFileSync(at, "utf8") : null;
		if (body === null) write(f, `changed ${f}\n`);
		else if (f.endsWith(".json"))
			write(f, { ...JSON.parse(body), description: "changed" });
		else write(f, `${body}# changed\n`);
	};
	const git = (/** @type {string[]} */ ...args) =>
		execFileSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@t", ...args],
			{ cwd: dir, encoding: "utf8" },
		);
	git("init", "-q", "-b", "main");
	git("add", "-A");
	git("commit", "-q", "-m", "base");
	return {
		dir,
		/** Commits a change to each file and returns what turbo lists as affected, and the packages. */
		change(/** @type {string[]} */ files) {
			for (const f of files) touch(f);
			git("add", "-A");
			git("commit", "-q", "-m", "change");
			return {
				packages: turboPackages({ turbo, cwd: dir }),
				affected: turboPackages({
					turbo,
					cwd: dir,
					affected: { base: "main~1", head: "HEAD" },
				}).map((p) => p.name),
			};
		},
	};
}

/** @type {string[]} */
const repos = [];
const pr = (/** @type {Parameters<typeof plan>[0]} */ over) =>
	plan({ event: "pull_request", files: [], ...over });
/** The plan for a PR that changes `files`, with what turbo says of them in a fixture repo of this workspace. */
function planFor(/** @type {string[]} */ files, over = {}) {
	const repo = fixtureRepo();
	repos.push(repo.dir);
	const { packages, affected } = repo.change(files);
	return {
		affected,
		...pr({ files, packages, affected, ...over }),
	};
}
after(() => {
	for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

/** The tiers in the order skip, code, e2e, intake, full, agents. */
const tiers = (/** @type {ReturnType<typeof plan>} */ p) => [
	p.skip,
	p.code,
	p.e2e,
	p.intake,
	p.full,
	p.agents,
];
const NOTHING = [true, false, false, false, false, false];
const EVERYTHING = [false, true, true, true, true, true];

before(() => {
	assert.ok(PACKAGES.length === 6, "the workspace's packages were not found");
});

test("turbo lists a changed package with its dependents, from the repo's own package graph", () => {
	const repo = fixtureRepo();
	repos.push(repo.dir);
	const { packages, affected } = repo.change(["packages/wire/src/a.ts"]);
	assert.deepEqual(affected.sort(), [
		"@prismalens/desktop",
		"@prismalens/frontend",
		"@prismalens/wire",
		"prismalens",
	]);
	assert.equal(packages.length, PACKAGES.length);
});

test("a frontend-only change turns on the browser suite and the build the sim specs run on, and nothing else", () => {
	const p = planFor(["apps/web/src/routes/index.tsx"]);
	assert.deepEqual(p.affected, ["@prismalens/frontend"]);
	// `code` is what starts proofs.yml's sim specs on a PR.
	assert.deepEqual(tiers(p), [false, true, true, false, false, false]);
});

test("an engine change turns on the browser suite and the intake, and not the agent legs", () => {
	const p = planFor(["apps/runtime/src/agents/engine/run/run-thread.ts"]);
	assert.deepEqual(p.affected.sort(), ["@prismalens/desktop", "prismalens"]);
	assert.deepEqual(tiers(p), [false, true, true, true, false, false]);
});

test("a file outside the qualification surface leaves the agent legs off, whether or not the engine depends on its package", () => {
	const files = [
		"packages/wire/src/a.ts",
		"apps/runtime/src/store/a.ts",
		"packages/agent-adapters/src/a.ts",
		"apps/runtime/src/agents/engine/a.ts",
	];
	assert.deepEqual(
		files.map((file) => planFor([file]).agents),
		[false, false, false, false],
	);
	assert.equal(planFor([files[1]]).intake, true);
});

/** The agent legs and proofs for a PR that changes only `file`, the engine and its dependents affected. */
const legsFor = (
	/** @type {string} */ file,
	affected = [
		"@prismalens/agent-host",
		"@prismalens/desktop",
		"@prismalens/frontend",
		"prismalens",
	],
) => {
	const p = pr({
		files: [file],
		packages: PACKAGES,
		affected,
	});
	return [p.agents, p.proofs];
};

test("the files #1529 - surface terminal failures and unanswered chat turns changed turn the agent legs and proofs on", () => {
	const all = pr({
		files: [
			"packages/agent-host/src/registry/agents/codex.ts",
			"packages/agent-host/src/registry/facts.ts",
			"apps/runtime/src/agents/engine/run/run-thread.test.ts",
			"apps/runtime/src/agents/engine/run/run-thread.ts",
			"apps/runtime/src/agents/engine/runner/acp-client-protocol.test.ts",
			"apps/runtime/src/agents/engine/runner/acp-client.ts",
		],
		packages: PACKAGES,
		affected: [
			"@prismalens/agent-host",
			"@prismalens/api",
			"@prismalens/engine",
			"prismalens",
		],
	});
	assert.deepEqual([all.agents, all.proofs], [true, true]);
	assert.equal(all.reason, "affected packages and path rules");
});

test("each engine script, runner and adapter source file turns the agent legs and proofs on", () => {
	assert.deepEqual(
		[
			legsFor("apps/runtime/scripts/engine/acp-admission.ts"),
			legsFor("apps/runtime/src/agents/engine/runner/acp-client.ts"),
			legsFor("apps/runtime/src/agents/engine/adapter/a.ts"),
		],
		[
			[true, true],
			[true, true],
			[true, true],
		],
	);
});

test("an agent-host registry agent file or its facts turns the agent legs and proofs on", () => {
	assert.deepEqual(
		[
			legsFor("packages/agent-host/src/registry/agents/codex.ts"),
			legsFor("packages/agent-host/src/registry/facts.ts"),
		],
		[
			[true, true],
			[true, true],
		],
	);
});

test("the scripted model fake turns the agent legs and proofs on", () => {
	assert.deepEqual(legsFor("scripts/fakes/scripted-model.mjs"), [true, true]);
});

test("a test file inside the qualification surface, the engine's run code and an unrelated package leave the agent legs off", () => {
	assert.deepEqual(
		[
			legsFor(
				"apps/runtime/src/agents/engine/runner/acp-client-protocol.test.ts",
			),
			legsFor("apps/runtime/src/agents/engine/adapter/a.test.ts"),
			legsFor("apps/runtime/scripts/engine/acp-admission.test.ts"),
			legsFor("packages/agent-host/src/registry/agents/codex.test.ts"),
			legsFor("packages/agent-host/src/registry/facts.test.ts"),
			legsFor("apps/runtime/src/agents/engine/run/run-thread.ts"),
			legsFor("apps/web/src/a.ts", ["@prismalens/frontend"]),
		].map(([agents]) => agents),
		[false, false, false, false, false, false, false],
	);
});

test("a pin-bump branch or the tool-search label turns the agent legs on for a change reaching the engine, and on nothing else", () => {
	const engine = ["apps/runtime/src/agents/engine/a.ts"];
	const opted = [{ headRef: "pin-bump/codex" }, { labels: ["tool-search"] }];
	assert.deepEqual(
		opted.map((over) => {
			const p = planFor(engine, over);
			return [p.agents, p.proofs];
		}),
		[
			[true, true],
			[true, true],
		],
	);
	assert.equal(planFor(engine, { headRef: "feat/x" }).agents, false);
	// An opt-in with no change reaching the engine has no agent to qualify.
	const database = planFor(["apps/runtime/src/store/a.ts"], {
		headRef: "pin-bump/codex",
	});
	assert.equal(database.agents, false);
});

test("an explicit agents path keeps the agent legs on beside code and the other proofs", () => {
	const mixed = planFor([
		"scripts/admission-fake.mjs",
		"scripts/agent-locks.mjs",
		"apps/runtime/src/agents/engine/a.ts",
		"apps/web/src/routes/index.tsx",
	]);
	assert.deepEqual(
		[mixed.agents, mixed.code, mixed.proofs],
		[true, true, true],
	);
	assert.deepEqual(
		["scripts/admission-fake.mjs", "scripts/agent-locks.mjs"].map(
			(file) => planFor([file]).agents,
		),
		[true, true],
	);
});

test("an edit to a qualification job of a workflow keeps the agent legs on, mixed with code", () => {
	const needs = editedNeeds(PROOFS_YML, (w) => {
		w.jobs["agent-legs"]["timeout-minutes"] = 9;
	});
	assert.ok(needs.includes("agents"));
	const p = pr({
		files: [PROOFS_YML, "apps/web/src/routes/index.tsx"],
		packages: PACKAGES,
		affected: ["@prismalens/frontend"],
		workflows: { [PROOFS_YML]: needs },
	});
	assert.deepEqual([p.agents, p.code, p.proofs], [true, true, true]);
});

test("proofs.yml's agent legs run on inputs.agents alone, which the plan decides", () => {
	const proofs = parse(readFileSync(join(WORKFLOWS, "proofs.yml"), "utf8"));
	assert.equal(proofs.jobs["agent-legs"].if, "inputs.agents");
});

test("a desktop-only change builds and tests, and runs neither the browser suite nor the tarball intake", () => {
	const p = planFor(["apps/desktop/src/main.ts"]);
	assert.deepEqual(tiers(p), [false, true, false, false, false, false]);
});

test("a file on no plan rule at the root turns every tier on and names itself", () => {
	const p = planFor(["Dockerfile"]);
	assert.deepEqual(tiers(p), EVERYTHING);
	assert.equal(p.reason, "Dockerfile is on no plan rule: everything runs");
});

test("an unknown script and an unknown directory turn every tier on, so a new tool is never skipped", () => {
	for (const file of ["scripts/new-tool.mjs", "tools/gen.mjs", ".nvmrc"])
		assert.deepEqual(tiers(planFor([file])), EVERYTHING, file);
});

test("a docs-only PR runs nothing; a package README is not docs", () => {
	assert.deepEqual(
		tiers(pr({ files: ["README.md", "CONTRIBUTING.md"] })),
		NOTHING,
	);
	const readme = planFor(["apps/runtime/README.md"]);
	assert.equal(readme.skip, false);
	assert.equal(readme.code, true);
});

test("repo metadata and the CI-only scripts and workflows run lint and its script tests, and no build", () => {
	const p = planFor([
		"docs/guide.md",
		".github/workflows/release.yml",
		"scripts/ci-plan.mjs",
		"scripts/workflow-pins.test.mjs",
	]);
	assert.deepEqual(tiers(p), [false, false, false, false, false, false]);
	assert.equal(p.reason, "CI-only paths: lint and its script tests");
});

test("a ci.yml change with no job diff runs every tier; one to the browser workflow builds and runs the browser suite", () => {
	assert.deepEqual(tiers(planFor([".github/workflows/ci.yml"])), EVERYTHING);
	assert.deepEqual(tiers(planFor([".github/workflows/e2e-browser.yml"])), [
		false,
		true,
		true,
		false,
		false,
		false,
	]);
});

test("the admission fake turns the qualification legs on without a build", () => {
	assert.deepEqual(tiers(planFor(["scripts/admission-fake.mjs"])), [
		false,
		false,
		false,
		false,
		false,
		true,
	]);
});

test("an agent's pin.json is part of its descriptor, so it builds and tests the app and runs the agent legs", () => {
	assert.deepEqual(
		tiers(planFor(["packages/wire/src/providers/agent/codex/pin.json"])),
		[false, true, true, true, false, true],
	);
});

test("the lockfile and root manifests build every package, and run neither the agent legs nor the release proofs", () => {
	for (const file of ["pnpm-lock.yaml", "package.json"])
		assert.deepEqual(
			tiers(planFor([file])),
			[false, true, true, true, false, false],
			file,
		);
});

test("a change to packaging, the gate scripts or the workflows that run the proofs turns the release proofs on", () => {
	for (const file of [
		"scripts/pack-cli.mjs",
		"scripts/gate-side-checks.mjs",
		"scripts/lib/service-proof.mjs",
		"scripts/lib/update-rollback-proof.mjs",
	])
		assert.equal(planFor([file]).full, true, file);
	// proofs.yml also runs the agent legs, so editing it runs those too.
	assert.deepEqual(tiers(planFor([".github/workflows/proofs.yml"])), [
		false,
		false,
		false,
		false,
		true,
		true,
	]);
});

test("a change to the CLI's own sources turns the release proofs on; its tests and the api do not", () => {
	for (const file of [
		"apps/runtime/src/cli/service.ts",
		"apps/runtime/src/cli/doctor.ts",
		"apps/runtime/src/cli/new-command.ts",
	])
		assert.equal(planFor([file]).full, true, file);
	for (const file of [
		"apps/runtime/src/cli/service.test.ts",
		"apps/runtime/README.md",
		"apps/runtime/src/a.ts",
	])
		assert.equal(planFor([file]).full, false, file);
});

test("a renamed file counts under both names, so a source file moved into docs still runs its checks", () => {
	const p = planFor(["docs/api.md", "apps/runtime/src/bootstrap/main.ts"]);
	assert.deepEqual(tiers(p), [false, true, true, true, false, false]);
});

test("a diff touching install.ps1 plans the Windows installer test, the release proofs, the ownership proof and the tarball", () => {
	assert.deepEqual(planFor(["scripts/install/install.ps1"]), {
		affected: [],
		skip: false,
		code: true,
		e2e: false,
		intake: false,
		ship: true,
		full: true,
		agents: false,
		installer: true,
		scan: false,
		ownership: true,
		sim: false,
		proofs: true,
		units: "affected",
		api: false,
		packages: false,
		laterReplay: false,
		e2eLinux: "",
		e2eBins: "",
		e2eSelection: "",
		e2eAreas: "none",
		draftShards: "",
		draftSpecs: "",
		reason: "affected packages and path rules",
	});
});

test("a runtime source change leaves the installer test off", () => {
	const p = planFor(["apps/runtime/src/a.ts"]);
	assert.deepEqual(
		{ ...p, affected: p.affected.sort() },
		{
			affected: ["@prismalens/desktop", "prismalens"],
			skip: false,
			code: true,
			e2e: true,
			intake: true,
			ship: true,
			full: false,
			agents: false,
			installer: false,
			scan: false,
			ownership: false,
			sim: true,
			proofs: true,
			units: "affected",
			api: true,
			packages: true,
			laterReplay: false,
			e2eLinux: "",
			e2eBins: "",
			e2eSelection: "",
			e2eAreas: "every spec on the numeric shards: no area plan",
			draftShards: "",
			draftSpecs: "",
			reason: "affected packages and path rules",
		},
	);
});

test("the full tier runs the installer test: a full-ci label, a CLI source change, a push and a merge group", () => {
	const labelled = pr({
		files: ["apps/runtime/src/a.ts"],
		packages: PACKAGES,
		affected: ["@prismalens/api"],
		labels: ["full-ci"],
	});
	assert.deepEqual(labelled, {
		skip: false,
		code: true,
		e2e: true,
		intake: true,
		ship: true,
		full: true,
		agents: true,
		installer: true,
		scan: true,
		ownership: true,
		sim: true,
		proofs: true,
		units: "all",
		api: true,
		packages: true,
		laterReplay: true,
		e2eLinux: "",
		e2eBins: "",
		e2eSelection: "",
		e2eAreas: "every spec on the numeric shards: no area plan",
		draftShards: "",
		draftSpecs: "",
		reason: "label full-ci: everything runs",
	});
	const cli = planFor(["apps/runtime/src/cli/service.ts"]);
	assert.deepEqual([cli.full, cli.installer], [true, true]);
	for (const event of ["push", "merge_group"])
		assert.equal(plan({ event, files: [] }).installer, true, event);
});

test("a draft PR and a docs-only PR leave the installer test off", () => {
	const draft = pr({ files: ["scripts/install/install.ps1"], draft: true });
	assert.equal(draft.installer, false);
	assert.equal(pr({ files: ["README.md"] }).installer, false);
});

test("ci.yml runs the installer test on Windows when the plan says so, then proves the home sentinel as the job's last step, and CI gate waits for it", () => {
	const { jobs } = parse(readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"));
	assert.equal(
		jobs.changes.outputs.installer,
		"${{ steps.plan.outputs.installer }}",
	);
	assert.equal(jobs.installer.needs, "changes");
	assert.equal(jobs.installer.if, "needs.changes.outputs.installer == 'true'");
	assert.equal(jobs.installer["runs-on"], "windows-latest");
	const { steps } = jobs.installer;
	const pester = steps.findIndex(
		(/** @type {{ name?: string }} */ s) => s.name === "Pester",
	);
	assert.notEqual(pester, -1);
	assert.equal(steps[pester].shell, "powershell");
	assert.ok(
		steps[pester].run.includes(
			"try { Invoke-Pester scripts/install -Output Detailed -CI } finally {",
		),
	);
	assert.equal(steps[pester + 1].name, "Home sentinel");
	assert.equal(
		steps[pester + 1].run,
		'node scripts/home-sentinel.mjs prove "$env:RUNNER_TEMP\\home-sentinel"',
	);
	assert.equal(pester + 1, steps.length - 1);
	assert.equal(jobs["ci-gate"].needs.includes("installer"), true);
});

test("a push to main runs the PR checks and leaves the release proofs to the nightly", () => {
	for (const event of ["push", "schedule"]) {
		const p = plan({ event, files: ["README.md"] });
		assert.deepEqual(tiers(p), [false, true, true, true, false, false], event);
	}
});

test("a merge group runs the push tiers, never the network-bound proofs, whatever it changes", () => {
	for (const files of [[], ["README.md"], ["apps/runtime/src/index.ts"]]) {
		const p = plan({ event: "merge_group", files });
		assert.deepEqual(tiers(p), [false, true, true, true, false, false]);
		assert.equal(
			p.reason,
			"merge_group: the PR checks run; the release proofs run nightly",
		);
	}
});

test("when turbo cannot say what is affected, every tier runs", () => {
	const p = pr({
		files: ["apps/web/src/a.tsx"],
		affected: null,
	});
	assert.deepEqual(tiers(p), EVERYTHING);
	assert.equal(
		p.reason,
		"turbo could not list the affected packages: everything runs",
	);
});

test("a package whose files changed but that turbo did not list turns every tier on", () => {
	const p = pr({
		files: ["apps/web/src/a.tsx"],
		packages: PACKAGES,
		affected: ["@prismalens/desktop"],
	});
	assert.deepEqual(tiers(p), EVERYTHING);
	assert.equal(
		p.reason,
		"turbo did not list @prismalens/frontend, whose files changed: everything runs",
	);
});

test("a push whose tree already passed runs nothing and names the commit", () => {
	const p = pr({ files: ["apps/runtime/src/a.ts"], sameTreeAs: "abc123" });
	assert.deepEqual(tiers(p), NOTHING);
	assert.match(p.reason, /abc123/);
});

test("a release PR and the full-ci label run every tier", () => {
	// A frontend-only change with turbo's answer in hand is not everything, so only the override can make it so.
	const own = {
		files: ["apps/web/a.tsx"],
		packages: PACKAGES,
		affected: ["@prismalens/frontend"],
	};
	assert.notDeepEqual(tiers(pr(own)), EVERYTHING);
	for (const over of [
		{ headRef: "release-please--branches--main" },
		{ labels: ["full-ci"] },
	]) {
		const p = pr({ ...own, ...over });
		assert.deepEqual(tiers(p), EVERYTHING);
	}
});

test("a draft release PR defers everything; the same PR ready, or a draft feature PR, does not", () => {
	const release = {
		headRef: "release-please--branches--main",
		files: ["package.json"],
	};
	const d = pr({ ...release, draft: true });
	assert.deepEqual(tiers(d), NOTHING);
	assert.equal(d.defer, true);
	const ready = pr({ ...release, draft: false });
	assert.deepEqual(
		[ready.skip, ready.defer, ready.full, ready.agents],
		[false, undefined, true, true],
	);
	const feature = pr({
		headRef: "feat/x",
		files: ["apps/runtime/src/a.ts"],
		packages: PACKAGES,
		affected: ["@prismalens/api"],
		draft: true,
	});
	assert.deepEqual([feature.skip, feature.defer], [false, undefined]);
});

const FRONTEND_AND_API = [
	"apps/web/src/routes/index.tsx",
	"apps/runtime/src/bootstrap/main.ts",
];

test("a draft PR plans the fast tier only; the same PR ready plans the browser suite and the intake, and the reason says so", () => {
	const draft = planFor(FRONTEND_AND_API, { draft: true, headRef: "feat/x" });
	assert.deepEqual(tiers(draft), [false, true, false, false, false, false]);
	assert.equal(draft.draft, true);
	assert.equal(
		draft.reason,
		"draft: the fast tier only; marking it ready runs the full plan",
	);
	assert.equal(draft.reason, DRAFT_REASON);
	const ready = planFor(FRONTEND_AND_API, { draft: false, headRef: "feat/x" });
	assert.deepEqual(tiers(ready), [false, true, true, true, false, false]);
	assert.equal(ready.draft, undefined);
});

for (const file of ["vitest.home.global.mts", "pnpm-lock.yaml"])
	test(`a draft that changes ${file} tests every workspace, though turbo lists none`, () => {
		const draft = planFor([file], { draft: true });
		assert.deepEqual(draft.affected, []);
		assert.deepEqual(
			[draft.draft, draft.units, draft.api, draft.packages],
			[true, "all", true, true],
		);
	});

test("a draft that changes only package files tests the affected packages", () => {
	const draft = planFor(["apps/web/src/routes/index.tsx"], { draft: true });
	assert.deepEqual(
		[draft.draft, draft.units, draft.api, draft.packages],
		[true, "affected", false, true],
	);
});

test("a draft's browser runners follow the e2e files it changes, and are four when that cannot be read", () => {
	const spec = "apps/web/e2e/journeys/wipe.spec.ts";
	const other = "apps/web/e2e/journeys/other.spec.ts";
	const FOUR = { draftShards: "[1,2,3,4]", draftSpecs: "" };
	const NONE = { draftShards: "[]", draftSpecs: "" };
	const there = () => true;
	assert.deepEqual(draftE2e(["apps/web/src/a.ts"], there), NONE);
	assert.deepEqual(draftE2e([spec, other, "apps/web/src/a.ts"], there), {
		draftShards: "[1]",
		draftSpecs: "e2e/journeys/wipe.spec.ts e2e/journeys/other.spec.ts",
	});
	for (const helper of [
		"apps/web/e2e/steps.ts",
		"apps/web/e2e/features/shell.feature",
		"apps/web/e2e/journeys/two words.spec.ts",
	])
		assert.deepEqual(draftE2e([spec, helper], there), FOUR, helper);
	assert.deepEqual(draftE2e([spec], undefined), FOUR);
	// A deleted spec or helper, or a rename's old name, is not there to run.
	assert.deepEqual(
		draftE2e([spec], () => false),
		NONE,
	);
	assert.deepEqual(
		draftE2e([other, spec], (f) => f === spec),
		{
			draftShards: "[1]",
			draftSpecs: "e2e/journeys/wipe.spec.ts",
		},
	);
});

test("only a draft that builds names browser runners", () => {
	const files = ["apps/web/e2e/journeys/wipe.spec.ts"];
	const of = (/** @type {Parameters<typeof plan>[0]} */ over) => {
		const p = planFor(files, over);
		return [p.draftShards, p.draftSpecs];
	};
	assert.deepEqual(of({ draft: true, exists: () => true }), [
		"[1]",
		"e2e/journeys/wipe.spec.ts",
	]);
	assert.deepEqual(of({ draft: false, exists: () => true }), ["", ""]);
});

test("a draft keeps `code` off when only CI-only paths changed, and a push is never planned as a draft", () => {
	const ciOnly = planFor(["scripts/ci-plan.mjs"], { draft: true });
	assert.deepEqual(tiers(ciOnly), [false, false, false, false, false, false]);
	assert.equal(ciOnly.draft, true);
	const push = plan({ event: "push", files: [], draft: true });
	assert.equal(push.draft, undefined);
	assert.equal(push.e2e, true);
});

test("a draft docs-only PR still skips, and a draft whose tree already passed still skips", () => {
	const docs = pr({ files: ["README.md"], draft: true });
	assert.deepEqual(tiers(docs), NOTHING);
	assert.equal(docs.draft, undefined);
	assert.equal(docs.reason, "docs only: nothing to build or test");
	const same = pr({
		files: ["apps/runtime/src/a.ts"],
		sameTreeAs: "abc123",
		draft: true,
	});
	assert.deepEqual(tiers(same), NOTHING);
	assert.equal(same.draft, undefined);
});

test("a draft release PR still defers, not the draft tier", () => {
	const d = pr({
		headRef: "release-please--branches--main",
		files: ["package.json"],
		draft: true,
	});
	assert.equal(d.defer, true);
	assert.equal(d.draft, undefined);
	assert.equal(
		d.reason,
		"draft release PR: CI waits until it is marked ready for review",
	);
});

test("a draft with a path on no plan rule still plans the fast tier only", () => {
	const p = pr({ files: ["Dockerfile"], draft: true });
	assert.deepEqual(tiers(p), [false, true, false, false, false, false]);
	assert.equal(p.reason, DRAFT_REASON);
});

test("a run whose plan job was the draft one is no proof for a ready PR; one whose plan job was not, is", () => {
	assert.equal(DRAFT_PLAN_JOB, "Plan (draft)");
	assert.equal(countsAsProof([PLAN_JOB, "Build & typecheck"]), true);
	assert.equal(countsAsProof([DRAFT_PLAN_JOB, "Build & typecheck"]), false);
	assert.equal(countsAsProof([PLAN_JOB, DRAFT_PLAN_JOB]), false);
	// A run with no plan job in its list (a failed lookup's empty page) is not trusted either.
	assert.equal(countsAsProof([]), false);
	assert.equal(countsAsProof(["Build & typecheck"]), false);
});

test("the first full run is the proof; draft runs before it are passed over, and a lookup that throws propagates", () => {
	const jobs = {
		draft1: [DRAFT_PLAN_JOB, "Lint (Biome)"],
		draft2: [DRAFT_PLAN_JOB],
		full: [PLAN_JOB, "Lint (Biome)", "E2E / shard 1"],
	};
	const names = (/** @type {keyof typeof jobs} */ id) => jobs[id];
	assert.equal(firstProof(["draft1", "draft2", "full"], names), "full");
	assert.equal(firstProof(["draft1", "draft2"], names), undefined);
	assert.equal(firstProof([], names), undefined);
	assert.throws(
		() =>
			firstProof(["full"], () => {
				throw new Error("gh api failed");
			}),
		/gh api failed/,
	);
});

test("ci.yml names the plan job so the draft filter can read a run's mode, and exposes `draft`", () => {
	const { changes } = parse(
		readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"),
	).jobs;
	assert.equal(
		changes.name,
		`\${{ github.event.pull_request.draft && '${DRAFT_PLAN_JOB}' || '${PLAN_JOB}' }}`,
	);
	assert.equal(changes.outputs.draft, `\${{ steps.plan.outputs.draft }}`);
});

test("marking a PR ready after its head passed CI runs nothing; without that pass it plans as usual", () => {
	const files = ["apps/runtime/src/a.ts"];
	const base = { files, packages: PACKAGES, affected: ["@prismalens/api"] };
	const passed = pr({ ...base, readyOnPassedHead: true });
	assert.deepEqual(tiers(passed), NOTHING);
	assert.match(passed.reason, /already passed CI/);
	assert.equal(pr({ ...base, readyOnPassedHead: false }).skip, false);
});

test("a PR with no listed files is not mistaken for docs-only and runs every tier", () => {
	assert.deepEqual(tiers(pr({ files: [] })), EVERYTHING);
});

test("every package a tier names is a workspace package, so a rename cannot switch a tier off", () => {
	const names = PACKAGES.map((p) => p.name);
	for (const [tier, named] of Object.entries(TIER_PACKAGES))
		for (const name of named)
			assert.ok(names.includes(name), `${tier} names ${name}`);
});

test("ci.yml and pr-title.yml, the two required workflows, run on merge_group", () => {
	for (const file of ["ci.yml", "pr-title.yml"]) {
		const on = parse(readFileSync(join(WORKFLOWS, file), "utf8")).on;
		assert.deepEqual(on.merge_group, { types: ["checks_requested"] }, file);
	}
});

test("the title check skips only its validation step on merge_group, so the one job still reports green", () => {
	const wf = parse(readFileSync(join(WORKFLOWS, "pr-title.yml"), "utf8"));
	const job = wf.jobs.validate;
	assert.equal(job.name, "Validate PR title (conventional commits)");
	assert.equal(job.if, undefined);
	assert.deepEqual(
		job.steps.map((/** @type {{ if?: string }} */ s) => s.if),
		["github.event_name != 'merge_group'"],
	);
});

test("the script tests run by discovery of every test file under scripts/, nested ones included", () => {
	const wf = parse(readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"));
	const step = wf.jobs.lint.steps.find(
		(/** @type {{ name?: string }} */ s) => s.name === "Script tests",
	);
	assert.equal(
		step.run,
		"node scripts/run-root.mjs node --test --test-timeout=300000 'scripts/**/*.test.mjs'",
	);
	const found = globSync("scripts/**/*.test.mjs", { cwd: ROOT }).map((p) =>
		p.replaceAll("\\", "/"),
	);
	for (const file of [
		"scripts/ci-plan.test.mjs",
		"scripts/lib/upgrade-chain.test.mjs",
		"scripts/launcher/launcher.test.mjs",
	])
		assert.ok(found.includes(file), file);
});

test("a change to the import scan, the history registry, its gate or the proof workflows plans the scan tier; a gate-only change builds nothing", () => {
	for (const file of [
		"apps/runtime/src/projects/repositories/import/scan.ts",
		"packages/agent-host/src/registry/history/claude.ts",
		"packages/agent-host/src/registry/history.ts",
		"scripts/import-scan-gate.mjs",
		"scripts/import-scan-gate.test.mjs",
		"scripts/lib/strace-verdict.mjs",
		"scripts/lib/strace-verdict.test.mjs",
		".github/workflows/proofs.yml",
	])
		assert.equal(planFor([file]).scan, true, file);
	const gate = planFor(["scripts/import-scan-gate.mjs"]);
	assert.deepEqual([gate.code, gate.scan], [false, true]);
});

test("the scan tier runs whenever every tier runs: full-ci, a release PR, an unknown path, ci.yml, no turbo answer, no files", () => {
	const own = {
		files: ["apps/web/a.tsx"],
		packages: PACKAGES,
		affected: ["@prismalens/frontend"],
	};
	assert.equal(pr({ ...own, labels: ["full-ci"] }).scan, true, "full-ci");
	assert.equal(
		pr({ ...own, headRef: "release-please--branches--main" }).scan,
		true,
		"release",
	);
	assert.equal(planFor(["tools/gen.mjs"]).scan, true, "unknown path");
	assert.equal(planFor([".github/workflows/ci.yml"]).scan, true, "ci.yml");
	assert.equal(
		pr({ files: ["apps/web/src/a.tsx"], affected: null }).scan,
		true,
		"turbo unavailable",
	);
	assert.equal(pr({ files: [] }).scan, true, "no files");
});

test("the scan tier stays off on a push, a merge group, a draft, docs only, a passed tree and a package change outside its paths", () => {
	const importFile = "apps/runtime/src/projects/repositories/import/scan.ts";
	for (const event of ["push", "merge_group"])
		assert.equal(plan({ event, files: [importFile] }).scan, false, event);
	assert.equal(planFor([importFile], { draft: true }).scan, false, "draft");
	assert.equal(pr({ files: ["README.md"] }).scan, false, "docs");
	assert.equal(
		pr({ files: [importFile], sameTreeAs: "abc123" }).scan,
		false,
		"same tree",
	);
	assert.equal(
		planFor(["apps/runtime/src/bootstrap/main.ts"]).scan,
		false,
		"outside",
	);
});

test("SCAN_PATHS matches the scan files and not their neighbours", () => {
	const hit = (/** @type {string} */ f) => SCAN_PATHS.some((r) => r.test(f));
	assert.equal(hit("apps/runtime/src/projects/repositories/import/a.ts"), true);
	assert.equal(hit("apps/runtime/src/projects/repositories/other.ts"), false);
	assert.equal(hit(".github/workflows/release.yml"), false);
});

const RELEASE_FILES = [
	".release-please-manifest.json",
	"package.json",
	"apps/runtime/package.json",
	"apps/runtime/CHANGELOG.md",
	"apps/desktop/package.json",
	"packages/wire/src/config/acp-registry.json",
];
const releasePlan = (over) =>
	plan({
		event: "pull_request",
		headRef: "release-please--branches--main--components--prismalens",
		files: RELEASE_FILES,
		packages: [],
		affected: [],
		metadataOnly: true,
		...over,
	});

test("a release PR of release metadata reuses its base's push run: e2e off, every proof tier on", () => {
	const { reason, ...tiers } = releasePlan({});
	assert.deepEqual(tiers, {
		skip: false,
		code: true,
		e2e: false,
		intake: true,
		ship: true,
		full: true,
		agents: true,
		scan: true,
		installer: true,
		ownership: true,
		sim: true,
		proofs: true,
		units: "all",
		api: true,
		packages: true,
		laterReplay: true,
		e2eLinux: "",
		e2eBins: "",
		e2eSelection: "",
		e2eAreas: "none",
		draftShards: "",
		draftSpecs: "",
		reused: true,
	});
	assert.equal(
		reason,
		"release PR of release metadata: unit tests, e2e and lint are the base's push run, which `Base run passed` waits for; the shipping proofs run",
	);
});

test("a release PR reuses nothing with any other file, or under full-ci", () => {
	for (const over of [{ metadataOnly: false }, { labels: ["full-ci"] }]) {
		const result = releasePlan(over);
		assert.equal(result.e2e, true, JSON.stringify(over));
		assert.equal(result.reused, undefined, JSON.stringify(over));
	}
	assert.equal(releasePlan({ headRef: "feature" }).reused, undefined);
});

/** The release files at base and head; `head` overrides what the PR changed in a package.json. */
const shown = (head) => (rev) =>
	JSON.stringify({
		name: "prismalens",
		scripts: { build: "tsc" },
		version: rev === "HEAD" ? "0.5.11" : "0.5.10",
		...(rev === "HEAD" ? head : {}),
	});

test("releaseMetadataOnly is true for release files whose manifests differ only in version", () => {
	assert.equal(releaseMetadataOnly(RELEASE_FILES, shown({})), true);
});

test("releaseMetadataOnly is false for a manifest change beyond version, any other file, or no files", () => {
	for (const [files, head] of [
		[RELEASE_FILES, { scripts: { build: "tsc -b" } }],
		[RELEASE_FILES, { dependencies: { zod: "4.0.0" } }],
		[["apps/runtime/package.json"], { bin: "x.js" }],
		[[...RELEASE_FILES, "apps/runtime/src/index.ts"], {}],
		[[], {}],
	])
		assert.equal(
			releaseMetadataOnly(files, shown(head)),
			false,
			JSON.stringify([files, head]),
		);
});

/** A fake `gh` that answers each poll with the next list of push runs, and a clock that sleeps. */
function pushRuns(...answers) {
	const calls = [];
	let t = 0;
	return {
		calls,
		run: (args) => {
			calls.push(args);
			return JSON.stringify(
				answers[Math.min(calls.length - 1, answers.length - 1)],
			);
		},
		sleep: async (ms) => {
			t += ms;
		},
		now: () => t,
	};
}

test("awaitPushRun asks for the commit's push runs and passes on a successful one", async () => {
	const fake = pushRuns([{ status: "completed", conclusion: "success" }]);
	assert.deepEqual(await awaitPushRun("o/r", "abc123", fake), {
		passed: true,
		why: "CI push run on abc123 passed",
	});
	assert.deepEqual(fake.calls, [
		[
			"api",
			"repos/o/r/actions/workflows/ci.yml/runs?head_sha=abc123&event=push",
			"--jq",
			"[.workflow_runs[] | {status, conclusion}]",
		],
	]);
});

test("awaitPushRun waits while the base's push run is still running, then passes", async () => {
	const fake = pushRuns(
		[{ status: "queued", conclusion: null }],
		[{ status: "in_progress", conclusion: null }],
		[{ status: "completed", conclusion: "success" }],
	);
	assert.deepEqual(await awaitPushRun("o/r", "abc123", fake), {
		passed: true,
		why: "CI push run on abc123 passed",
	});
	assert.equal(fake.calls.length, 3);
	assert.equal(fake.now(), 60_000);
});

test("awaitPushRun fails on a failed run, on no run, and on a run still going at the deadline", async () => {
	assert.deepEqual(
		await awaitPushRun(
			"o/r",
			"abc123",
			pushRuns([{ status: "completed", conclusion: "failure" }]),
		),
		{ passed: false, why: "CI push run on abc123 ended failure" },
	);
	assert.deepEqual(await awaitPushRun("o/r", "abc123", pushRuns([])), {
		passed: false,
		why: "no CI push run on abc123",
	});
	const stuck = pushRuns([{ status: "in_progress", conclusion: null }]);
	assert.deepEqual(
		await awaitPushRun("o/r", "abc123", { ...stuck, deadline: 90_000 }),
		{
			passed: false,
			why: "CI push run on abc123 still running after 1.5 min",
		},
	);
	assert.equal(stuck.calls.length, 4);
});

test("awaitPushRun counts a rerun that passed over an earlier failed run of the same commit", async () => {
	const fake = pushRuns([
		{ status: "completed", conclusion: "failure" },
		{ status: "completed", conclusion: "success" },
	]);
	assert.equal((await awaitPushRun("o/r", "abc123", fake)).passed, true);
});

/** The tiers a plan turns on, by name, in the plan's own order. */
const on = (/** @type {ReturnType<typeof plan>} */ p) =>
	/** @type {const} */ ([
		"code",
		"e2e",
		"intake",
		"ship",
		"full",
		"agents",
		"scan",
		"installer",
		"ownership",
		"sim",
	]).filter((t) => p[t]);
const EVERY_TIER = [
	"code",
	"e2e",
	"intake",
	"ship",
	"full",
	"agents",
	"scan",
	"installer",
	"ownership",
	"sim",
];
/** A PR changing only paths outside the packages, so turbo lists nothing. */
const outsidePlan = (/** @type {string[]} */ files, over = {}) =>
	pr({ files, packages: PACKAGES, affected: [], ...over });

const CI_YML = ".github/workflows/ci.yml";
const PROOFS_YML = ".github/workflows/proofs.yml";
/** `workflowNeeds` for the repo's own workflow with `edit` applied to its parsed form. */
function editedNeeds(
	/** @type {string} */ file,
	/** @type {(w: any) => void} */ edit,
) {
	const base = readFileSync(join(ROOT, file), "utf8");
	const head = parse(base);
	edit(head);
	return workflowNeeds(file, base, stringify(head), parse).sort();
}

test("a ci.yml edit to one job runs that job's tier and its dependents' tiers, not every tier", () => {
	const runner = "blacksmith-16vcpu-ubuntu-2404";
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.jobs.test["runs-on"] = runner;
		}),
		["code"],
	);
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.jobs.e2e.with = { shards: 4 };
		}),
		["e2e"],
	);
	// packed-intake needs `pack`, and the proofs take its tarball.
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.jobs.pack["timeout-minutes"] = 12;
		}),
		["agents", "full", "intake", "ownership", "scan", "ship", "sim"],
	);
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.jobs.installer["timeout-minutes"] = 40;
		}),
		["installer"],
	);
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.jobs["ci-gate"]["timeout-minutes"] = 6;
			w.jobs.lint["timeout-minutes"] = 9;
		}),
		[],
	);
});

test("a ci.yml edit to the plan job, a job-wide key, or a job on no entry runs every tier", () => {
	const all = [...EVERY_TIER].sort();
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.jobs.changes["timeout-minutes"] = 6;
		}),
		all,
	);
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.env = { FORCE_COLOR: "1" };
		}),
		all,
	);
	assert.deepEqual(
		editedNeeds(CI_YML, (w) => {
			w.jobs["new-job"] = { "runs-on": "ubuntu-latest", steps: [] };
		}),
		all,
	);
});

test("a comment-only ci.yml edit runs nothing; a file missing on one side or unparsable runs every tier", () => {
	const base = readFileSync(join(ROOT, CI_YML), "utf8");
	assert.deepEqual(
		workflowNeeds(CI_YML, base, `${base}\n# a note\n`, parse),
		[],
	);
	const all = [...EVERY_TIER].sort();
	assert.deepEqual(workflowNeeds(CI_YML, null, base, parse).sort(), all);
	assert.deepEqual(workflowNeeds(CI_YML, base, null, parse).sort(), all);
	assert.deepEqual(
		workflowNeeds(CI_YML, base, "jobs: [unclosed", parse).sort(),
		all,
	);
});

test("a proofs.yml edit runs the proof it touches and the proofs that need it", () => {
	assert.deepEqual(
		editedNeeds(PROOFS_YML, (w) => {
			w.jobs["update-ownership"]["timeout-minutes"] = 60;
		}),
		["ownership"],
	);
	assert.deepEqual(
		editedNeeds(PROOFS_YML, (w) => {
			w.jobs.pack["timeout-minutes"] = 20;
		}),
		["full", "sim"],
	);
	assert.deepEqual(
		editedNeeds(PROOFS_YML, (w) => {
			w.env.EXTRA = "1";
		}),
		["agents", "full", "ownership", "scan", "sim"],
	);
});

test("every job of the diffed workflows has an entry, so a new job is the only one that runs every tier", () => {
	for (const [file, { jobs }] of Object.entries(WORKFLOW_JOBS)) {
		const workflow = parse(readFileSync(join(ROOT, file), "utf8"));
		assert.deepEqual(
			Object.keys(workflow.jobs).sort(),
			Object.keys(jobs).sort(),
			file,
		);
	}
});

test("a PR whose only change is a runs-on edit to ci.yml's unit tests builds and unit tests, and runs no browser, tarball or proof job", () => {
	const needs = editedNeeds(CI_YML, (w) => {
		w.jobs.test["runs-on"] = "blacksmith-16vcpu-ubuntu-2404";
	});
	const p = outsidePlan([CI_YML], { workflows: { [CI_YML]: needs } });
	assert.deepEqual(on(p), ["code"]);
	assert.deepEqual([p.proofs, p.units, p.api], [false, "all", true]);
	assert.equal(p.reason, "affected packages and path rules");
});

test("root files and scripts run the tiers whose jobs read them", () => {
	/** @type {[string, string[]][]} */
	const table = [
		[".actrc", []],
		[".github/positioning.json", []],
		["release-please-config.json", []],
		["tools/lint/no-direct-clock.grit", []],
		["scripts/acp-registry-snapshot.mjs", []],
		["scripts/sync-models.mjs", []],
		["scripts/health-report.mjs", []],
		[".github/workflows/nightly.yml", []],
		["scripts/release-workflows.test.mjs", ["installer"]],
		["registry.ratchet.tsv", ["code"]],
		["scripts/changed-line-coverage.mjs", ["code"]],
		["scripts/install-ownership-proof.mjs", ["ownership"]],
		["scripts/lib/install-proof-github.mjs", ["ownership"]],
		["scripts/packed-smoke.sh", ["code", "ship"]],
		["scripts/artifact-budgets.json", ["code", "ship"]],
		["scripts/packed-intake.mjs", ["code", "intake", "ship"]],
		["scripts/sim/sim.mjs", ["code", "e2e", "sim"]],
		[".github/workflows/e2e-browser.yml", ["code", "e2e"]],
		[
			"scripts/pack-cli.mjs",
			["code", "intake", "ship", "full", "installer", "ownership", "sim"],
		],
		[
			"scripts/install/install.ps1",
			["code", "ship", "full", "installer", "ownership"],
		],
		["scripts/lib/fake-claude.mjs", EVERY_TIER],
		[".nvmrc", EVERY_TIER],
	];
	for (const [file, tiers] of table)
		assert.deepEqual(on(outsidePlan([file])), tiers, file);
});

test("the ownership proof runs for the desktop app's closure, the CLI and the installers; not for the api, the UI or the contracts", () => {
	for (const file of [
		"apps/desktop/src/owner.ts",
		"apps/runtime/src/host/config/utils/install-channel.ts",
		"packages/wire/src/providers/install-owner.ts",
		"apps/runtime/src/cli/upgrade.ts",
	])
		assert.equal(planFor([file]).ownership, true, file);
	for (const file of [
		"apps/runtime/src/host/settings/about.service.ts",
		"apps/web/src/routes/index.tsx",
		"packages/wire/src/a.ts",
	])
		assert.equal(planFor([file]).ownership, false, file);
});

test("each of the desktop's start and update paths in the runtime turns the ownership proof on", () => {
	for (const file of [
		"apps/runtime/bin/prismalens.ts",
		"apps/runtime/package.json",
		"apps/runtime/src/cli/up.ts",
		"apps/runtime/src/bootstrap/main.ts",
		"apps/runtime/src/host/config/index.ts",
		"apps/runtime/src/host/config/held-files.ts",
		"apps/runtime/src/host/config/utils/update-install.ts",
		"apps/runtime/src/host/auth/device-cookie.ts",
		"apps/runtime/src/host/settings/update-handoff.ts",
		"apps/runtime/src/host/settings/update.service.ts",
		"apps/runtime/src/store/client.ts",
		"apps/runtime/src/store/migrator/runner.ts",
		"apps/runtime/scripts/db/db-init.ts",
		"apps/runtime/prisma.config.ts",
		"apps/runtime/npm-shrinkwrap.json",
		"packages/agent-host/src/a.ts",
		"packages/agent-adapters/src/a.ts",
		"packages/wire/src/registry/a.ts",
		"packages/wire/registry.config.json",
	])
		assert.equal(planFor([file]).ownership, true, file);
});

test("a PR changing only data the app reads, such as the model catalogue, runs no ownership proof; one more code file does", () => {
	const data = [
		"packages/wire/src/config/acp-registry.json",
		"packages/wire/src/config/providers/model-catalogue.json",
		"packages/wire/src/config/providers/model-makers.json",
	];
	const catalogue = planFor(data);
	assert.deepEqual(on(catalogue), ["code", "e2e", "intake", "ship", "sim"]);
	const code = "packages/wire/src/config/providers/model-catalogue.ts";
	assert.equal(planFor([...data, code]).ownership, true);
});

test("the ACP registry with its marks needs ownership but not the agent legs; the model catalogue alone does not", () => {
	const marks = planFor([
		"packages/wire/src/config/acp-registry.json",
		"packages/wire/src/config/acp-marks.json",
	]);
	assert.deepEqual([marks.agents, marks.ownership], [false, true]);
	const catalogue = planFor([
		"packages/wire/src/config/providers/model-catalogue.json",
	]);
	assert.equal(catalogue.agents, false);
});

test("the sim specs and the tarball's pack and smoke run for the tarball's closure and the UI, and not for a desktop-only change", () => {
	const ui = planFor(["apps/web/src/routes/index.tsx"]);
	assert.deepEqual([ui.sim, ui.ship, ui.intake], [true, true, false]);
	const api = planFor(["apps/runtime/src/bootstrap/main.ts"]);
	assert.deepEqual([api.sim, api.ship, api.intake], [true, true, true]);
	const desktop = planFor(["apps/desktop/src/main.ts"]);
	assert.deepEqual(on(desktop), ["code", "ownership"]);
});

test("an API change also selects web tests even when no other package is affected", () => {
	const p = pr({
		files: ["apps/runtime/src/bootstrap/main.ts"],
		packages: PACKAGES,
		affected: ["prismalens"],
	});
	assert.deepEqual([p.units, p.api, p.packages], ["affected", true, true]);
});

test("a package-only change unit tests the affected packages, and skips the api's shards when the api is not one of them", () => {
	const ui = planFor(["apps/web/src/routes/index.tsx"]);
	assert.deepEqual([ui.units, ui.api], ["affected", false]);
	const api = planFor(["apps/runtime/src/bootstrap/main.ts"]);
	assert.deepEqual([api.units, api.api], ["affected", true]);
});

test("a change that builds but reaches no package, such as an installer script, runs no package's unit tests", () => {
	const installer = outsidePlan(["scripts/install/install.sh"]);
	assert.deepEqual(
		[installer.code, installer.units, installer.packages, installer.api],
		[true, "affected", false, false],
	);
	assert.equal(planFor(["apps/web/src/routes/index.tsx"]).packages, true);
	assert.equal(planFor(["pnpm-lock.yaml"]).packages, true);
});

test("a path outside the packages that asks for unit tests runs every package's, with the api's", () => {
	for (const file of ["pnpm-lock.yaml", "registry.ratchet.tsv", ".nvmrc"]) {
		const p = planFor([file]);
		assert.deepEqual([p.units, p.api], ["all", true], file);
	}
	// A browser-only workflow change builds for e2e but reaches no package's unit tests.
	const browser = outsidePlan([".github/workflows/e2e-browser.yml"]);
	assert.deepEqual([browser.units, browser.api], ["affected", false]);
});

test("a PR keeps the clock-ahead limits replay only when it changes schedule or clock code, or every package is tested", () => {
	const later = (files, over = {}) =>
		pr({
			files,
			packages: PACKAGES,
			affected: ["prismalens", "@prismalens/frontend"],
			...over,
		}).laterReplay;
	for (const file of [
		"apps/runtime/src/automation/cron/cron.service.ts",
		"apps/runtime/src/automation/wakes/inbox.service.ts",
		"apps/runtime/src/threads/pr-subscriptions/reads.ts",
		"apps/runtime/src/threads/thread-watches.service.ts",
		"apps/runtime/src/threads/person-clock.ts",
		"apps/runtime/src/threads/code-hosts/__fixtures__/fake-code-host.ts",
		"apps/runtime/src/host/clock.ts",
		"apps/runtime/test/scenarios/limits-replay.int.spec.ts",
		"apps/runtime/test/scenarios/support/replay.ts",
		"apps/runtime/test/scenarios/support/scenario-app.ts",
		"apps/runtime/test/scenarios/support/held-loops.ts",
		"pnpm-lock.yaml",
	])
		assert.equal(later(["apps/runtime/src/a.ts", file]), true, file);
	for (const file of [
		"apps/runtime/src/a.ts",
		"apps/runtime/src/host/clock.ts.md",
		"apps/runtime/test/scenarios/wakeup.int.spec.ts",
		"apps/web/src/routes/index.tsx",
	])
		assert.equal(later([file]), false, file);
	const files = ["apps/runtime/src/a.ts"];
	assert.equal(later(files, { labels: ["full-ci"] }), true, "full-ci");
	assert.equal(
		later(files, { headRef: "release-please--branches--main" }),
		true,
		"release PR",
	);
	assert.equal(later(files, { affected: null }), true, "turbo failed");
	for (const event of ["push", "merge_group"])
		assert.equal(plan({ event, files: [] }).laterReplay, true, event);
});

test("proofs.yml is called only when one of its jobs would run on this PR", () => {
	assert.equal(outsidePlan(["scripts/ci-plan.mjs"]).proofs, false, "CI-only");
	assert.equal(
		outsidePlan(["scripts/admission-fake.mjs"]).proofs,
		true,
		"agent legs without code",
	);
	// An agent change with code and no other proof leaves the legs to main, unless asked for.
	const engine = {
		files: ["packages/agent-host/src/a.ts"],
		packages: PACKAGES,
		affected: ["@prismalens/agent-host"],
	};
	assert.deepEqual(on(pr(engine)), ["code"]);
	assert.equal(pr(engine).proofs, false, "ordinary");
	assert.deepEqual(
		[{ labels: ["tool-search"] }, { headRef: "pin-bump/codex" }].map((over) => {
			const p = pr({ ...engine, ...over });
			return [p.agents, p.proofs];
		}),
		[
			[true, true],
			[true, true],
		],
	);
	assert.equal(planFor(["apps/desktop/src/main.ts"]).proofs, true);
	assert.equal(pr({ files: ["README.md"] }).proofs, false, "docs");
});

test("a push and a merge group run the ownership proof, the sim specs, the tarball and every package's unit tests", () => {
	for (const event of ["push", "merge_group"]) {
		const p = plan({ event, files: [] });
		assert.deepEqual(on(p), [
			"code",
			"e2e",
			"intake",
			"ship",
			"installer",
			"ownership",
			"sim",
		]);
		assert.deepEqual([p.proofs, p.units, p.api], [true, "all", true], event);
	}
});

test("a draft keeps the ownership proof and drops the tarball and the sim specs", () => {
	const config = planFor(
		["apps/runtime/src/host/config/utils/install-channel.ts"],
		{ draft: true },
	);
	assert.deepEqual(on(config), ["code", "ownership"]);
	assert.equal(config.proofs, true);
	const api = planFor(["apps/runtime/src/threads/threads.controller.ts"], {
		draft: true,
	});
	assert.deepEqual(on(api), ["code"]);
	assert.deepEqual([api.proofs, api.units, api.api], [false, "affected", true]);
});

test("ci.yml routes pack, the api's follow-up jobs and the proofs by the plan's outputs, and CI gate allows exactly those skips", () => {
	const { jobs } = parse(readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"));
	for (const out of [
		"ship",
		"ownership",
		"sim",
		"proofs",
		"units",
		"api",
		"packages",
	])
		assert.equal(
			jobs.changes.outputs[out],
			`\${{ steps.plan.outputs.${out} }}`,
			out,
		);
	assert.equal(jobs.pack.if, "needs.changes.outputs.ship == 'true'");
	assert.equal(
		jobs.proofs.if,
		"${{ !cancelled() && needs.changes.outputs.proofs == 'true' }}",
	);
	assert.equal(
		jobs.proofs.with.ownership,
		"${{ needs.changes.outputs.ownership == 'true' }}",
	);
	assert.equal(
		jobs.proofs.with.sim,
		"${{ needs.changes.outputs.sim == 'true' }}",
	);
	for (const job of ["test-coverage", "test-later"])
		assert.ok(
			jobs[job].if.endsWith("&& needs.changes.outputs.api != 'false'"),
			job,
		);
	const gate = jobs["ci-gate"].steps.find(
		(s) => s.name === "Assert every required job succeeded",
	).run;
	assert.ok(
		gate.includes('elif . == "pack" or . == "packed-smoke" then $p.ship'),
	);
	assert.ok(gate.includes('elif . == "proofs" then $p.proofs'));
	const proofs = parse(readFileSync(join(WORKFLOWS, "proofs.yml"), "utf8"));
	assert.equal(proofs.jobs["update-ownership"].if, "inputs.ownership");
	assert.match(proofs.jobs["sim-specs"].if, / && inputs\.sim }}$/);
	for (const input of ["ownership", "sim"])
		assert.equal(proofs.on.workflow_call.inputs[input].default, true, input);
});

test("CI gate fails a run whose job passed only on a rerun, after its every-job check", () => {
	const { jobs } = parse(readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"));
	const steps = jobs["ci-gate"].steps.map((s) => s.name);
	assert.deepEqual(steps.slice(-2), [
		"Assert every required job succeeded",
		"No job passed only on a rerun",
	]);
	const reruns = jobs["ci-gate"].steps.at(-1);
	assert.equal(reruns.run, "node scripts/ci-gate-report.mjs reruns");
	// A failure there must reach the gate's result: no step or job may swallow it.
	assert.equal(reruns["continue-on-error"], undefined);
	assert.equal(reruns.if, undefined);
	assert.equal(jobs["ci-gate"]["continue-on-error"], undefined);
	assert.equal(reruns.env.RUN_ATTEMPT, "${{ github.run_attempt }}");
	assert.equal(jobs["ci-gate"].permissions.actions, "read");
	assert.equal(
		jobs["ci-gate"].steps[0].with["sparse-checkout"],
		"scripts/ci-gate-report.mjs",
	);
});

/** What scripts/lib/e2e-areas.mjs plans: every spec on area runners, and what the change selects. */
const FULL = {
	linux: [1, 2, "reset-1", "reset-2"],
	bins: {
		1: {
			name: "settings, thread",
			specs: "e2e/journeys/a.spec.ts",
			basic: "1/2",
		},
		2: { name: "core", specs: "e2e/journeys/b.spec.ts", basic: "2/2" },
	},
	minutes: 20,
};
const SETTINGS_PLAN = {
	full: FULL,
	selection: {
		areas: ["settings", "settings/about"],
		specs: ["apps/web/e2e/journeys/a.spec.ts"],
		skipped: ["apps/web/e2e/journeys/b.spec.ts"],
		runners: {
			linux: [1, "reset-1", "reset-2"],
			bins: {
				1: { name: "settings", specs: "e2e/journeys/a.spec.ts", basic: "1/1" },
			},
			minutes: 8.5,
		},
	},
};
const settingsPr = (
	/** @type {Partial<Parameters<typeof plan>[0]>} */ over = {},
) =>
	pr({
		files: ["apps/web/src/components/settings/AboutSettings.tsx"],
		packages: PACKAGES,
		affected: ["@prismalens/frontend"],
		e2ePlan: SETTINGS_PLAN,
		...over,
	});

const browserRun = (/** @type {ReturnType<typeof plan>} */ p) => [
	p.e2eLinux,
	p.e2eBins,
	p.e2eSelection,
	p.e2eAreas,
];
const everySpec = (/** @type {string} */ why) => [
	JSON.stringify(FULL.linux),
	JSON.stringify(FULL.bins),
	"",
	`every spec (${why})`,
];

test("a ready PR runs the specs its change selects on their runners, and names what it skips", () => {
	const { runners } = SETTINGS_PLAN.selection;
	assert.deepEqual(browserRun(settingsPr()), [
		JSON.stringify(runners.linux),
		JSON.stringify(runners.bins),
		JSON.stringify({
			areas: ["settings", "settings/about"],
			specs: ["apps/web/e2e/journeys/a.spec.ts"],
			skipped: ["apps/web/e2e/journeys/b.spec.ts"],
		}),
		"1 of 2 specs (settings, settings/about) on 1 of 2 area runners, about 8.5 of 20 runner-minutes; the push to main runs the 1 skipped",
	]);
});

test("a push, a merge group, full-ci, a release PR, the integration branch, and any doubt about the change run every spec and say why", () => {
	const other = (/** @type {string} */ event) =>
		plan({ event, files: [], e2ePlan: SETTINGS_PLAN });
	assert.deepEqual(
		{
			push: browserRun(other("push")),
			queue: browserRun(other("merge_group")),
			label: browserRun(settingsPr({ labels: ["full-ci"] })),
			release: browserRun(
				settingsPr({ headRef: "release-please--branches--main" }),
			),
			integration: browserRun(settingsPr({ headRef: "arch/integration" })),
			noTurbo: browserRun(settingsPr({ affected: null })),
			turboDisagrees: browserRun(settingsPr({ affected: ["prismalens"] })),
			core: browserRun(
				settingsPr({
					e2ePlan: {
						full: FULL,
						selection: { all: "Picker.tsx reaches core" },
					},
				}),
			),
		},
		{
			push: everySpec(
				"push: the PR checks run; the release proofs run nightly",
			),
			queue: everySpec(
				"merge_group: the PR checks run; the release proofs run nightly",
			),
			label: everySpec("label full-ci: everything runs"),
			release: everySpec("release PR: everything runs"),
			integration: everySpec("integration branch"),
			noTurbo: everySpec(
				"turbo could not list the affected packages: everything runs",
			),
			turboDisagrees: everySpec(
				"turbo did not list @prismalens/frontend, whose files changed: everything runs",
			),
			core: everySpec("Picker.tsx reaches core"),
		},
	);
	// A branch about integrations is not the integration branch.
	assert.notEqual(
		settingsPr({ headRef: "feat/integrations" }).e2eSelection,
		"",
	);
});

test("a draft takes no area runner; without an area plan the numeric shards run every spec", () => {
	assert.deepEqual(
		[
			browserRun(settingsPr({ draft: true })),
			browserRun(settingsPr({ e2ePlan: null })),
		],
		[
			["", "", "", "none: draft"],
			["", "", "", "every spec on the numeric shards: no area plan"],
		],
	);
});

test("full-ci never stands on an earlier pass, which may have run only selected specs", () => {
	for (const earlier of [
		{ sameTreeAs: "abc123" },
		{ readyOnPassedHead: true },
	]) {
		assert.equal(settingsPr(earlier).skip, true);
		const forced = settingsPr({ ...earlier, labels: ["full-ci"] });
		assert.deepEqual(
			[forced.skip, ...browserRun(forced)],
			[false, ...everySpec("label full-ci: everything runs")],
		);
	}
});

test("the integration branch never stands on an earlier pass, and keeps the limits replay", () => {
	const head = { headRef: "arch/integration" };
	for (const earlier of [
		{ sameTreeAs: "abc123" },
		{ readyOnPassedHead: true },
	]) {
		const again = settingsPr({ ...head, ...earlier });
		assert.deepEqual(
			[again.skip, again.laterReplay, ...browserRun(again)],
			[false, true, ...everySpec("integration branch")],
		);
	}
});

test("a path is free of e2e only where its path rule or its workflow jobs run no browser job", () => {
	const cases = {
		"docs/ci.md": true,
		"scripts/ci-plan.mjs": true,
		".github/workflows/registry-guard.yml": true,
		".github/workflows/nightly.yml": true,
		".github/workflows/release.yml": true,
		"scripts/warnings/e2e.json": false,
		".github/workflows/e2e-browser.yml": false,
		"pnpm-lock.yaml": false,
		"some/new/path.ts": false,
		"apps/web/src/a.ts": false,
	};
	assert.deepEqual(
		Object.fromEntries(
			Object.keys(cases).map((f) => [f, e2eFree(f, PACKAGES, {})]),
		),
		cases,
	);
	assert.equal(
		e2eFree(".github/workflows/ci.yml", PACKAGES, {
			".github/workflows/ci.yml": ["code"],
		}),
		true,
	);
	assert.equal(
		e2eFree(".github/workflows/ci.yml", PACKAGES, {
			".github/workflows/ci.yml": ["e2e"],
		}),
		false,
	);
});

test("ci.yml hands the area runners and the selection to the browser workflow, which runs each runner's specs and basic share", () => {
	const ci = parse(readFileSync(join(WORKFLOWS, "ci.yml"), "utf8"));
	for (const out of ["e2e_linux", "e2e_bins", "e2e_selection"])
		assert.equal(
			ci.jobs.changes.outputs[out],
			`\${{ steps.plan.outputs.${out} }}`,
			out,
		);
	assert.deepEqual(ci.jobs.e2e.with, {
		linux: "${{ needs.changes.outputs.e2e_linux }}",
		area_bins: "${{ needs.changes.outputs.e2e_bins }}",
		selection: "${{ needs.changes.outputs.e2e_selection }}",
	});
	// The plan job installs dependency-cruiser on every event, so a push plans area runners too.
	for (const step of ci.jobs.changes.steps.filter((/** @type {any} */ s) =>
		/Setup|Install/.test(s.name ?? ""),
	))
		assert.equal(step.if, undefined, step.name);
	const browser = parse(
		readFileSync(join(WORKFLOWS, "e2e-browser.yml"), "utf8"),
	);
	assert.equal(browser.on.workflow_call.inputs.area_bins.default, "");
	assert.equal(browser.on.workflow_call.inputs.selection.default, "");
	const env = (/** @type {string} */ name) =>
		browser.jobs.e2e.steps.find((/** @type {any} */ s) => s.name === name).env;
	const bin = (/** @type {string} */ key) =>
		`\${{ inputs.area_bins != '' && fromJSON(inputs.area_bins)[format('{0}', matrix.shard)].${key} || '' }}`;
	assert.deepEqual(
		[
			env("Run Playwright E2E Tests").AREA_SPECS,
			env("Run Playwright E2E Tests").AREA_SHARD,
			env("Run the basic journeys").AREA_BASIC,
		],
		[bin("specs"), bin("shard"), bin("basic")],
	);
	// The commands take those assignments: pnpm is stubbed to print what it would run.
	const run = (
		/** @type {string} */ name,
		/** @type {Record<string, string>} */ vars,
	) =>
		execFileSync(
			"bash",
			[
				"-e",
				"-c",
				`pnpm() { echo "pnpm $*"; }\n${browser.jobs.e2e.steps.find((/** @type {any} */ s) => s.name === name).run}`,
			],
			{
				encoding: "utf8",
				env: {
					...process.env,
					E2E_REPEAT: "1",
					E2E_GREP: "",
					E2E_FILTER: "",
					...vars,
				},
			},
		).trim();
	assert.deepEqual(
		{
			specs: run("Run Playwright E2E Tests", {
				AREA: "true",
				AREA_SPECS: "e2e/journeys/a.spec.ts e2e/features/b.feature",
				AREA_SHARD: "",
				SHARD: "--shard=3/8",
			}),
			heavy: run("Run Playwright E2E Tests", {
				AREA: "true",
				AREA_SPECS: "e2e/journeys/picker-behaviour.spec.ts",
				AREA_SHARD: "2/2",
				SHARD: "--shard=2/8",
			}),
			selected: run("Run Playwright E2E Tests", {
				AREA: "true",
				SELECTED: "true",
				AREA_SPECS: "e2e/journeys/first-use.spec.ts",
				AREA_SHARD: "",
				SHARD: "--shard=1/8",
			}),
			basicOnly: run("Run Playwright E2E Tests", {
				AREA: "true",
				AREA_SPECS: "",
				AREA_SHARD: "",
				SHARD: "--shard=4/8",
			}),
			basic: run("Run the basic journeys", {
				AREA_BASIC: "5/8",
				SHARD: "--shard=1/8",
			}),
		},
		{
			specs:
				"pnpm --filter @prismalens/frontend test:e2e --project=chromium --project=journeys e2e/journeys/a.spec.ts e2e/features/b.feature --repeat-each=1",
			heavy:
				"pnpm --filter @prismalens/frontend test:e2e --project=chromium --project=journeys --shard=2/2 e2e/journeys/picker-behaviour.spec.ts --repeat-each=1",
			selected:
				"pnpm --filter @prismalens/frontend test:e2e --project=chromium --project=journeys --pass-with-no-tests e2e/journeys/first-use.spec.ts --repeat-each=1",
			basicOnly: "this runner holds only basic journeys",
			basic:
				"pnpm --filter @prismalens/frontend test:e2e --project=basic-journeys --workers=2 --output=test-results/basic --shard=5/8 --repeat-each=1",
		},
	);
	// Behaviour coverage judges the whole suite, so a selected run leaves it to the push to main; what a
	// selected run planned is checked against what ran instead, and one or the other always runs.
	assert.match(
		browser.jobs.behaviour.if,
		/^inputs\.selection == '' && \(inputs\.linux == '' \|\| inputs\.area_bins != ''\) && /,
	);
	const { selected } = browser.jobs;
	assert.deepEqual(
		[selected.if, selected.needs, selected["continue-on-error"]],
		["${{ !cancelled() && inputs.selection != '' }}", "e2e", undefined],
	);
	const check = selected.steps.at(-1);
	assert.deepEqual(
		[check.env, check.run, check["continue-on-error"]],
		[
			{
				AREA_BINS: "${{ inputs.area_bins }}",
				SELECTION: "${{ inputs.selection }}",
			},
			'node scripts/e2e-areas.mjs ran "$RUNNER_TEMP/behaviour-e2e"',
			undefined,
		],
	);
	const kept = browser.jobs.e2e.steps.find(
		(/** @type {any} */ s) =>
			s.name === "Keep this shard's report for behaviour coverage",
	);
	assert.match(kept.with.path, /\/listed\.json$/m);
});
