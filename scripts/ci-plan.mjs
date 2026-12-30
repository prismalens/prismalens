#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Decides what a `CI` run has to run (#1052, #1053), so a push that needs nothing starts no runner:
//   skip    "true": the PR head tree already passed `CI`, or the PR changes only docs. Only `CI gate` runs.
//   code    "false": only CI-only paths changed, so build, unit tests, the tarball and its smoke are skipped.
//   e2e     "false": neither the frontend nor the api, nor anything they depend on, changed.
//   intake  "false": nothing the packed tarball (the `prismalens` package) is built from changed.
//   ship    "false": nothing `pack` and `packed-smoke` pack or boot changed.
//   ownership "false": nothing the install-ownership proof installs changed: the desktop app's closure, the CLI, the installers;
//           or the PR changes only data the app reads (DATA), such as the model catalogue.
//   sim     "false": nothing the sim's proof specs drive changed: the tarball's closure, the UI, the sim.
//   proofs  "false": no `proofs.yml` job would run, so it is not called.
//   units   "affected": test affected packages plus the frontend when its tests read a changed API.
//           `api` "false" then skips the api's shards, its floors and its clock-ahead run, and `packages` "false" the
//           other packages' unit tests.
//   later_replay "false": an ordinary PR that touches none of LATER_REPLAY; its clock-ahead run leaves out the limits
//           replay, which every push to main, merge group, full run and `units=all` PR keeps.
//   full    "true": a release PR, a change to the CLI itself, or a path the release proofs read; `proofs.yml` runs its OS and service proofs.
//   agents  "true": run the agent qualification legs (`proofs.yml`).
//   reused  "true": a release PR that changes only release metadata (manifests: their version); unit tests, the clock-ahead
//           run, e2e and lint do not repeat, the shipping proofs still run, and `Base run passed` waits for the base's push run.
//   defer   "true": a draft release PR; nothing runs and `CI gate` stays red until it is marked ready.
//   scan    "true": the import scan or its history readers changed; `proofs.yml` runs its strace gate (#1239).
//   installer "true": `full` is on (any `scripts/install/` change turns it on), or a push or merge group; the Windows installer test runs.
//   draft   "true": a draft PR runs the fast tier only (lint, build, ubuntu unit tests, ownership); every other tier is off.
//           The `changes` job is then named `Plan (draft)`, and no later run accepts a draft run as proof (`countsAsProof`).
// Package paths are decided by turbo's graph (`turbo ls --affected`: the changed packages and their dependents).
// A path outside every package is looked up in OUTSIDE; one it does not name turns every tier on. A workflow in
// WORKFLOW_JOBS is diffed job by job: a changed job turns on its tier and its dependents' tiers.
// A renamed file counts under both its names. A push to main or a merge group runs every PR tier but full, agents and scan,
// which run on the PR and nightly (#1023).
// ci.yml's `CI gate` allows a skip only where the plan says `false` in so many words.
// The Linux browser suite runs on area runners (`e2e_linux`, `e2e_bins`, scripts/lib/e2e-areas.mjs): every spec
// on eight, or for a ready PR whose change can be placed, the specs of the areas it reaches on fewer (#1419).
// `e2e_selection` then names what runs and what is skipped; it is empty on a full run.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checkEncoding } from "./check-encoding.mjs";

/** @typedef {"code" | "e2e" | "intake" | "ship" | "full" | "agents" | "scan" | "installer" | "ownership" | "sim"} Tier */
/** @type {Tier[]} */
const ALL = [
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
/** @type {Tier[]} */
const PROOF_TIERS = ["full", "agents", "scan", "ownership", "sim"];

/** Root-level Markdown and issue templates: nothing a build, a test or the tarball reads. */
const DOCS = [
	/^[^/]+\.md$/,
	/^\.github\/ISSUE_TEMPLATE\//,
	/^\.github\/[^/]+\.md$/,
];

/**
 * The packages whose change (or whose dependency's change, for turbo lists dependents too) requires a tier.
 * `code` is any package; `full` is the CLI's own sources (`directlyChangesCli`).
 * @type {Record<"e2e" | "intake" | "ship" | "sim" | "ownership" | "agents", string[]>}
 */
export const TIER_PACKAGES = {
	e2e: ["@prismalens/frontend", "prismalens"],
	intake: ["prismalens"],
	ship: ["prismalens", "@prismalens/frontend", "@prismalens/agent-adapters"],
	sim: ["prismalens", "@prismalens/frontend"],
	ownership: ["@prismalens/desktop"],
	agents: ["@prismalens/agent-host", "@prismalens/agent-adapters"],
};

export const DRAFT_REASON =
	"draft: the fast tier only; marking it ready runs the full plan";

/** The names of the `changes` job: `ci.yml` names it `Plan (draft)` for a draft PR, so a run's jobs tell its mode. */
export const PLAN_JOB = "Plan this run";
export const DRAFT_PLAN_JOB = "Plan (draft)";

/**
 * Whether a finished `CI` run is proof for a ready PR: its plan job ran and was not the draft one.
 * @param {string[]} jobNames the names of the run's jobs
 */
export const countsAsProof = (jobNames) =>
	jobNames.includes(PLAN_JOB) && !jobNames.includes(DRAFT_PLAN_JOB);

/**
 * The first candidate whose run is proof. `jobNamesOf` may throw; the caller then runs everything.
 * @template T
 * @param {T[]} candidates
 * @param {(candidate: T) => string[]} jobNamesOf
 * @returns {T | undefined}
 */
export const firstProof = (candidates, jobNamesOf) =>
	candidates.find((c) => countsAsProof(jobNamesOf(c)));

const QUALIFICATION_INPUTS = [
	/^packages\/wire\/src\/providers\/agent\/[^/]+\/pin\.json$/,
	/^apps\/runtime\/(scripts\/engine|src\/agents\/engine\/(runner|adapter))\//,
	/^packages\/agent-host\/src\/registry\/(agents\/|facts\.ts$)/,
];

/** The runtime holds the engine; an opt-in qualifies a change to it. */
const ENGINE = /^apps\/runtime\/src\/agents\/engine\//;

/** What the install-ownership proof exercises; the desktop app depends on the whole runtime. */
const OWNERSHIP_INPUTS = [
	/^apps\/desktop\//,
	// Its own files; then what was the CLI, database and config packages.
	/^apps\/runtime\/(bin\/|[^/]+(?<!\.md)$)/,
	/^apps\/runtime\/(src\/store|scripts\/db)\//,
	/^packages\/(agent-host|agent-adapters)\//,
	// The desktop's start and update code: what it imports, spawns and hands an update to.
	/^apps\/runtime\/src\/(cli|bootstrap|host\/(config|auth))\//,
	/^apps\/runtime\/src\/host\/settings\/update[^/]*\.ts$/,
	/^packages\/wire\/(src\/(providers|config|registry)\/|[^/]+(?<!\.md)$)/,
];

/** The files the import scan's strace gate proves (#1239 (d) 5): the scan, the readers it runs, the gate. */
export const SCAN_PATHS = [
	/^apps\/runtime\/src\/projects\/repositories\/import\//,
	/^packages\/agent-host\/src\/registry\/history(\/|\.ts$)/,
	/^scripts\/(import-scan-gate|lib\/strace-verdict)(\.test)?\.mjs$/,
];

/**
 * The tier each job of a workflow runs under, for the workflows the plan diffs job by job (#1238).
 * A change outside `jobs` turns on `top`; a job on no entry, or a file that cannot be read or parsed, every tier.
 * @type {Record<string, { top: Tier[], jobs: Record<string, Tier[]> }>}
 */
export const WORKFLOW_JOBS = {
	".github/workflows/ci.yml": {
		top: ALL,
		jobs: {
			changes: ALL,
			"base-run": [],
			build: ["code"],
			"prune-turbo-caches": [],
			test: ["code"],
			"test-coverage": ["code"],
			"test-later": ["code"],
			pack: ["ship"],
			"packed-smoke": ["ship"],
			"packed-intake": ["intake"],
			installer: ["installer"],
			lint: [],
			e2e: ["e2e"],
			"e2e-changed": ["code"],
			proofs: PROOF_TIERS,
			"ci-gate": [],
		},
	},
	".github/workflows/proofs.yml": {
		top: PROOF_TIERS,
		jobs: {
			pack: [],
			// No ci.yml run runs these; the nightly does.
			"macos-tests": [],
			"windows-tests": [],
			"api-repeat": [],
			"launchd-update": [],
			"update-ownership": ["ownership"],
			"packed-service": ["full"],
			"gate-side-checks": ["full"],
			"agent-legs": ["agents"],
			"harness-admission": ["agents"],
			"import-scan-trace": ["scan"],
			"sim-specs": ["sim"],
		},
	},
};

/**
 * The tiers a workflow change needs: its changed jobs' tiers and those of every job that needs them.
 * `base` or `head` is null when the file is absent on that side; then every tier runs.
 * @param {string} file
 * @param {string | null} base
 * @param {string | null} head
 * @param {(text: string) => any} parse a YAML parser
 * @returns {Tier[]}
 */
export function workflowNeeds(file, base, head, parse) {
	const rules = WORKFLOW_JOBS[file];
	if (!rules || base === null || head === null) return ALL;
	let before;
	let after;
	try {
		before = parse(base);
		after = parse(head);
	} catch {
		return ALL;
	}
	const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) =>
		JSON.stringify(a) === JSON.stringify(b);
	/** @type {Set<Tier>} */
	const need = new Set();
	const { jobs: was = {}, ...wasTop } = before ?? {};
	const { jobs: now = {}, ...nowTop } = after ?? {};
	if (!same(wasTop, nowTop)) for (const t of rules.top) need.add(t);
	const ids = new Set([...Object.keys(was), ...Object.keys(now)]);
	const changed = [...ids].filter((id) => !same(was[id], now[id]));
	const needsOf = (/** @type {string} */ id) =>
		[now[id]?.needs ?? [], was[id]?.needs ?? []].flat();
	const reached = new Set(changed);
	for (let grew = true; grew; ) {
		grew = false;
		for (const id of ids)
			if (!reached.has(id) && needsOf(id).some((n) => reached.has(n))) {
				reached.add(id);
				grew = true;
			}
	}
	for (const id of reached) for (const t of rules.jobs[id] ?? ALL) need.add(t);
	return [...need];
}

/** The package every release artifact is built from. */
const CLI = { name: "prismalens", path: "apps/runtime" };

/**
 * What a path outside every package needs, first match wins; a path none names needs every tier.
 * @type {[RegExp, Tier[]][]}
 */
const OUTSIDE = [
	// Repo metadata and local tooling that no job reads, or only `lint` reads.
	[/\.md$/, []],
	[/^docs\//, []],
	[
		/^\.github\/(ISSUE_TEMPLATE\/|assets\/|release-checklists\/|CODEOWNERS$|dependabot\.yml$|claude-review\.yml$|positioning\.json$)/,
		[],
	],
	[
		/^(\.coderabbit\.yaml|\.worktreeinclude|biome\.json|\.editorconfig|\.gitignore|\.gitattributes|LICENSE|NOTICE|\.actrc|\.release-please-manifest\.json|release-please-config\.json)$/,
		[],
	],
	[/^(\.githooks|\.claude|tools\/lint)\//, []],
	// The registry's workspace config and ratchet: the registry's and the UI's unit tests read them.
	[/^registry\.(lint\.json|ratchet\.tsv|workspace\.json)$/, ["code"]],
	// ci.yml and proofs.yml are diffed job by job (WORKFLOW_JOBS); these two rules are the fallback.
	[/^\.github\/workflows\/ci\.yml$/, ALL],
	[/^\.github\/workflows\/proofs\.yml$/, PROOF_TIERS],
	[/^\.github\/workflows\/e2e-browser\.yml$/, ["e2e"]],
	[/^\.github\/actions\/report-failure\//, ["e2e"]],
	[/^scripts\/(import-scan-gate|lib\/strace-verdict)(\.test)?\.mjs$/, ["scan"]],
	// The other workflows are proven in `lint`; nightly.yml's own jobs run on no PR.
	[/^\.github\/workflows\//, []],
	// Scripts whose tests run in `lint` and that only other workflows, the nightly or a person run.
	[
		/^scripts\/(admission-rows|admission-row|rehearsal-record|ci-plan|ci-gate-report|ci-local|ci-cache|nightly-version|workflow-pins|workflow-publishers|acp-registry-snapshot|sync-models|agent-facts|agent-report-rows|agent-terms|audit-verdict|health-report|mirror-plan|mirror-release|mutation-report|prune-nightlies|release-artifacts|release-complete|release-notes|report-failure|check-release-paths|dependabot-app-lock|no-pinned-versions|spdx-headers|docs-check|check-encoding|check-powershell|check-spawn-hidden|check-async-ratchet|quarantine-check|positioning|install-hooks|setup-worktree|e2e-libs|cross-os-app-boot|packed-telemetry-check)(\.test)?\.mjs$/,
		[],
	],
	[
		/^scripts\/((workflow-publishers|docs-budgets)\.json$|cross-os-smoke\.sh$|measure\/|release-journey\/)/,
		[],
	],
	// The Windows installer job runs the release workflow tests.
	[/^scripts\/release-workflows\.test\.mjs$/, ["installer"]],
	[
		/^scripts\/(agent-probe|agent-locks|agent-pins|agent-bump|agent-adapter-sdk|admission-fake)(\.test)?\.(mjs|d\.mts)$/,
		["agents"],
	],
	[/^scripts\/agent-locks\//, ["agents"]],
	// Only release.yml runs the upgrade chain; its tests run in `lint`.
	[/^scripts\/(packed-upgrade-chain|lib\/upgrade-chain)(\.test)?\.mjs$/, []],
	[/^scripts\/gate-side-checks(\.test)?\.mjs$/, ["full"]],
	[
		/^scripts\/lib\/(service-proof(-launchd|-schtasks|-log)?|service-stops|update-rollback-proof|gate-portable|gate-service-sandbox)(\.test)?\.mjs$/,
		["full"],
	],
	[
		/^scripts\/(lib\/timeout-budget-reporter|lib\/stalled-files-reporter|lib\/budget-verdict|changed-line-coverage)(\.test)?\.mjs$/,
		["code"],
	],
	// The warning gates (#1372): install, build and unit output in `build` and `test`, the app's log in e2e.
	[
		/^scripts\/(warnings-gate(\.test)?\.mjs|warnings\/(install|build|unit)\.json)$/,
		["code"],
	],
	[/^scripts\/warnings\/e2e\.json$/, ["e2e"]],
	[
		/^scripts\/(lib\/warning-lines\.(mjs|d\.mts)|system-tools\.json)$/,
		["code", "e2e"],
	],
	[/^scripts\/check-real-mtimes(\.test)?\.mjs$/, []],
	[/^scripts\/check-home-joins(\.test)?\.mjs$/, []],
	// What the packed tarball, its proofs and the installers are made from.
	[
		/^scripts\/(check-artifact(\.test)?\.mjs|artifact-budgets\.json|packed-smoke\.sh)$/,
		["ship"],
	],
	[
		/^scripts\/(packed-intake|packed-layout|lib\/home-layout(\.test)?)\.mjs$/,
		["intake"],
	],
	[
		/^scripts\/(install-ownership-proof|lib\/install-proof-github)\.mjs$/,
		["ownership"],
	],
	[/^scripts\/build-standalone\.mjs$/, ["full", "ownership"]],
	[
		/^scripts\/lib\/node-modules-tree(\.test)?\.mjs$/,
		["ship", "full", "ownership"],
	],
	[/^scripts\/pack-launcher\.mjs$/, ["ship", "full", "ownership"]],
	[
		/^scripts\/pack-cli(\.test)?\.mjs$/,
		["ship", "intake", "full", "ownership", "sim"],
	],
	[/^scripts\/launcher\//, ["ship", "intake", "full", "ownership"]],
	[/^scripts\/install\//, ["ship", "full", "installer", "ownership"]],
	[/^scripts\/(e2e-selected(\.test)?\.mjs|playwright-summary\.sh)$/, ["e2e"]],
	// The area planner and the areas queries: they shape the browser runners.
	[
		/^scripts\/(areas|e2e-areas|lib\/areas|lib\/area-ids|lib\/e2e-areas)(\.test)?\.(mjs|d\.mts)$/,
		["e2e"],
	],
	[/^scripts\/(sim\/|pl-up-e2e\.mjs$)/, ["e2e", "sim"]],
	[/^scripts\/build-cache\.mjs$/, ["sim"]],
	// What every package builds from.
	[
		/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|turbo\.json|tsconfig\.base\.json|patches\/.*)$/,
		["code", "e2e", "intake", "ship", "ownership", "sim"],
	],
];

/** Data the app reads at run time; a PR of these alone installs nothing differently (#1408 ran 81 minutes of ownership proofs). */
export const DATA = [
	/^packages\/wire\/src\/config\/(acp-registry|providers\/[^/]+)\.json$/,
];

/** What the limits replay drives with a clock: schedules, wakes, PR polls, the clock's door, and the replay's own files. */
const LATER_REPLAY = [
	/^apps\/runtime\/src\/(automation|threads\/pr-subscriptions|threads\/code-hosts\/__fixtures__)\//,
	/^apps\/runtime\/src\/(host\/clock|threads\/(thread-watches\.service|person-clock))\.ts$/,
	/^apps\/runtime\/test\/scenarios\/(limits-replay\.int\.spec|support\/(replay|scenario-app|held-loops))\.ts$/,
];

/** @param {string} file @returns {Tier[]} */
const outsideNeeds = (file) => OUTSIDE.find(([p]) => p.test(file))?.[1] ?? ALL;

/**
 * Whether a path outside the packages runs no browser job: its path rule, or its workflow's changed jobs, leave e2e off.
 * @param {string} file
 * @param {{ name: string, path: string }[]} packages
 * @param {Record<string, Tier[]>} workflows
 */
export const e2eFree = (file, packages, workflows) =>
	!owner(packages, file) &&
	!(workflows[file] ?? outsideNeeds(file)).includes("e2e");

/** The longest package path that holds the file, if any. */
const owner = (
	/** @type {{ name: string, path: string }[]} */ packages,
	/** @type {string} */ file,
) =>
	packages
		.filter((p) => file.startsWith(`${p.path}/`))
		.sort((a, b) => b.path.length - a.path.length)[0];

/** A change to the CLI's own sources: what `pl service`, `upgrade` and the rest are built from. */
const directlyChangesCli = (/** @type {string[]} */ files) =>
	files.some(
		(f) =>
			/^(src\/cli\/|bin\/|package\.json$)/.test(f.slice(CLI.path.length + 1)) &&
			f.startsWith(`${CLI.path}/`) &&
			!/\.(md|spec\.[cm]?[jt]sx?|test\.[cm]?[jt]sx?)$/.test(f),
	);

/**
 * @typedef {{
 *   event: string,
 *   files: string[],
 *   packages?: { name: string, path: string }[],
 *   affected?: string[] | null,
 *   labels?: string[],
 *   headRef?: string,
 *   sameTreeAs?: string | null,
 *   draft?: boolean,
 *   readyOnPassedHead?: boolean,
 *   metadataOnly?: boolean,
 *   workflows?: Record<string, Tier[]>,
 *   e2ePlan?: import("./lib/e2e-areas.mjs").E2EPlan | null,
 * }} PlanInput `affected` is turbo's list of changed packages and their dependents; `null` when turbo could not say.
 * `workflows` holds `workflowNeeds` for each changed workflow in WORKFLOW_JOBS.
 * `e2ePlan` is scripts/lib/e2e-areas.mjs's `planE2e` for the change; null when it could not be computed.
 * @typedef {{ skip: boolean, code: boolean, e2e: boolean, intake: boolean, ship: boolean, full: boolean, agents: boolean, scan: boolean, installer: boolean, ownership: boolean, sim: boolean, proofs: boolean, units: "all" | "affected", api: boolean, packages: boolean, laterReplay: boolean, e2eLinux: string, e2eBins: string, e2eSelection: string, e2eAreas: string, draftShards: string, draftSpecs: string, reason: string, defer?: boolean, draft?: boolean, reused?: boolean }} PlanResult
 */

/** What release-please writes (release-please-config.json), and nothing else. */
const RELEASE_METADATA = [
	/^\.release-please-manifest\.json$/,
	/^((apps|packages)\/[^/]+\/)?package\.json$/,
	/^((apps|packages)\/[^/]+\/)?CHANGELOG\.md$/,
	/^packages\/wire\/src\/config\/acp-registry\.json$/,
];

/**
 * Whether a release PR changes only release metadata; a `package.json` may differ in `version` alone.
 * `show` reads a file at a revision and may throw, and the caller then runs everything.
 * @param {string[]} files
 * @param {(rev: string, file: string) => string} show
 */
export function releaseMetadataOnly(files, show) {
	const rest = (/** @type {string} */ rev, /** @type {string} */ file) => {
		const { version, ...others } = JSON.parse(show(rev, file));
		return JSON.stringify(others);
	};
	return (
		files.length > 0 &&
		files.every(
			(f) =>
				RELEASE_METADATA.some((p) => p.test(f)) &&
				(!f.endsWith("package.json") || rest("HEAD^1", f) === rest("HEAD", f)),
		)
	);
}

/** @param {string[]} args */
const git = (args) => execFileSync("git", args, { encoding: "utf8" });

const gitShow = (/** @type {string} */ rev, /** @type {string} */ file) =>
	git(["show", `${rev}:${file}`]);

/**
 * @param {PlanInput} input
 * @returns {PlanResult}
 */
export function plan(input) {
	const { whole, ...tiers } = planFull(input);
	let result = tiers;
	const pr = input.event === "pull_request";
	// A draft keeps `code` and `ownership` as computed and drops the tiers that cost a runner each; ready_for_review plans the rest.
	if (input.draft && pr && !result.skip)
		result = {
			...result,
			e2e: false,
			intake: false,
			ship: false,
			full: false,
			agents: false,
			scan: false,
			installer: false,
			sim: false,
			draft: true,
			reason: DRAFT_REASON,
		};
	const affected = input.affected ?? [];
	return {
		...result,
		...e2eRunners(input, { ...result, whole }),
		...(result.draft && result.code
			? draftE2e(input.files, input.exists)
			: { draftShards: "", draftSpecs: "" }),
		proofs:
			!result.skip &&
			(!pr ||
				result.ownership ||
				result.sim ||
				result.full ||
				result.scan ||
				result.agents),
		api: result.units === "all" || affected.includes("prismalens"),
		packages: result.units === "all" || affected.length > 0,
		laterReplay:
			!pr ||
			result.units === "all" ||
			INTEGRATION_HEAD.test(input.headRef ?? "") ||
			input.files.some((f) => LATER_REPLAY.some((p) => p.test(f))),
	};
}

/**
 * The runners a draft's browser check takes: none when it changes no file under the e2e tree, one when
 * every changed file is a spec, which run by name, else four over what imports the change. A file list or
 * a tree that cannot be read takes the four. A deleted file is not there to run.
 * @param {string[]} files
 * @param {((file: string) => boolean) | undefined} exists
 */
export function draftE2e(files, exists) {
	const changed = exists
		? files.filter((f) => f.startsWith("apps/web/e2e/") && exists(f))
		: null;
	if (changed?.length === 0) return { draftShards: "[]", draftSpecs: "" };
	// By name only what a shell passes on as one word: `--only-changed` imports the rest.
	if (changed?.every((f) => /^[\w./-]+\.spec\.ts$/.test(f)))
		return {
			draftShards: "[1]",
			draftSpecs: changed.map((f) => f.slice("apps/web/".length)).join(" "),
		};
	return { draftShards: "[1,2,3,4]", draftSpecs: "" };
}

/** A branch that gathers other work (`arch/integration`): its PR is the last check of the parts together. */
const INTEGRATION_HEAD = /(^|\/)integration$/;

/**
 * The Linux runners the browser suite runs: the specs a PR's change selects, or every spec. Empty runners run
 * the numeric shards, which hold every spec too.
 * @param {PlanInput} input
 * @param {{ e2e: boolean, draft?: boolean, whole?: boolean, reason: string }} result `whole`: every tier runs, for `reason`
 */
function e2eRunners(input, result) {
	const plan = input.e2ePlan;
	const none = { e2eLinux: "", e2eBins: "", e2eSelection: "" };
	if (!result.e2e)
		return { ...none, e2eAreas: result.draft ? "none: draft" : "none" };
	if (!plan)
		return {
			...none,
			e2eAreas: "every spec on the numeric shards: no area plan",
		};
	const { selection } = plan;
	const all = result.whole
		? result.reason
		: INTEGRATION_HEAD.test(input.headRef ?? "")
			? "integration branch"
			: null;
	if (all !== null || "all" in selection)
		return {
			e2eLinux: JSON.stringify(plan.full.linux),
			e2eBins: JSON.stringify(plan.full.bins),
			e2eSelection: "",
			e2eAreas: `every spec (${all ?? ("all" in selection && selection.all)})`,
		};
	const { areas, specs, skipped, runners } = selection;
	const count = (/** @type {{ bins: object }} */ r) =>
		Object.keys(r.bins).length;
	return {
		e2eLinux: JSON.stringify(runners.linux),
		e2eBins: JSON.stringify(runners.bins),
		e2eSelection: JSON.stringify({ areas, specs, skipped }),
		e2eAreas: `${specs.length} of ${specs.length + skipped.length} specs (${areas.join(", ") || "core only"}) on ${count(runners)} of ${count(plan.full)} area runners, about ${runners.minutes} of ${plan.full.minutes} runner-minutes; the push to main runs the ${skipped.length} skipped`,
	};
}

/**
 * The plan's tiers before the draft cut and the derived `proofs` and `api`.
 * @param {PlanInput} input
 * @returns {Omit<PlanResult, "proofs" | "api" | "packages" | "laterReplay"> & { whole?: boolean }}
 */
function planFull({
	event,
	files,
	packages = [],
	affected = null,
	labels = [],
	headRef = "",
	sameTreeAs = null,
	draft = false,
	readyOnPassedHead = false,
	metadataOnly = false,
	workflows = {},
}) {
	const on = (/** @type {Iterable<Tier>} */ tiers) => {
		const set = new Set(tiers);
		return {
			code: set.has("code"),
			e2e: set.has("e2e"),
			intake: set.has("intake"),
			ship: set.has("ship"),
			full: set.has("full"),
			agents: set.has("agents"),
			scan: set.has("scan"),
			installer: set.has("installer"),
			ownership: set.has("ownership"),
			sim: set.has("sim"),
		};
	};
	const none = { skip: true, ...on([]), units: /** @type {const} */ ("all") };
	const everything = {
		skip: false,
		whole: true,
		...on(ALL),
		units: /** @type {const} */ ("all"),
	};
	if (event !== "pull_request")
		return {
			...everything,
			full: false,
			agents: false,
			scan: false,
			reason: `${event}: the PR checks run; the release proofs run nightly`,
		};
	// release-please rebuilds this PR on every push to main; CI waits until it is marked ready.
	if (draft && headRef.startsWith("release-please--"))
		return {
			...none,
			defer: true,
			reason: "draft release PR: CI waits until it is marked ready for review",
		};
	// An earlier pass may have run only the specs its change selected, so `full-ci` never stands on one.
	const forced = labels.includes("full-ci");
	// The integration branch is the last check of the parts together, so it never stands on one either.
	const reusable = !forced && !INTEGRATION_HEAD.test(headRef);
	// "Ready for review" starts a run; a head that already passed CI as a draft has nothing left to prove.
	if (readyOnPassedHead && reusable)
		return {
			...none,
			reason: "marked ready for review: this head already passed CI",
		};
	if (sameTreeAs && reusable)
		return {
			...none,
			reason: `tree identical to ${sameTreeAs}, which already passed CI: nothing re-run. A head made with "git merge -s ours" lacks main's other changes (CONTRIBUTING.md, Landing a stack)`,
		};
	if (files.length > 0 && files.every((f) => DOCS.some((p) => p.test(f))))
		return { ...none, reason: "docs only: nothing to build or test" };
	if (files.length === 0)
		return {
			...everything,
			reason: "no changed files listed: everything runs",
		};
	const release = headRef.startsWith("release-please--");
	if (release && !forced && metadataOnly)
		return {
			...everything,
			e2e: false,
			reused: true,
			reason:
				"release PR of release metadata: unit tests, e2e and lint are the base's push run, which `Base run passed` waits for; the shipping proofs run",
		};
	if (release || forced)
		return {
			...everything,
			reason: release
				? "release PR: everything runs"
				: "label full-ci: everything runs",
		};
	// Without turbo's answer no package path can be judged, so every tier runs.
	if (affected === null)
		return {
			...everything,
			reason: "turbo could not list the affected packages: everything runs",
		};
	const outside = files.filter((f) => !owner(packages, f));
	// A package the API lists as changed but turbo does not means the two disagree on the base.
	const missed = files
		.map((f) => owner(packages, f))
		.find((p) => p && !affected.includes(p.name));
	if (missed)
		return {
			...everything,
			reason: `turbo did not list ${missed.name}, whose files changed: everything runs`,
		};
	/** @type {Set<Tier>} */
	const fromOutside = new Set(
		outside.flatMap((f) => workflows[f] ?? outsideNeeds(f)),
	);
	const need = new Set(fromOutside);
	if (affected.length > 0) need.add("code");
	for (const [tier, names] of Object.entries(TIER_PACKAGES))
		if (names.some((p) => affected.includes(p)))
			need.add(/** @type {Tier} */ (tier));
	if (
		!fromOutside.has("ownership") &&
		!files.some((f) => OWNERSHIP_INPUTS.some((p) => p.test(f)))
	)
		need.delete("ownership");
	if (files.some((f) => ENGINE.test(f))) need.add("agents");
	// A graph hit alone waits for an opt-in. Explicit proof inputs still qualify beside source changes.
	if (
		!fromOutside.has("agents") &&
		!headRef.startsWith("pin-bump/") &&
		!labels.includes("tool-search")
	)
		need.delete("agents");
	if (
		files.some(
			(file) =>
				!file.endsWith(".test.ts") &&
				QUALIFICATION_INPUTS.some((pattern) => pattern.test(file)),
		)
	)
		need.add("agents");
	if (files.every((f) => DATA.some((p) => p.test(f)))) need.delete("ownership");
	if (directlyChangesCli(files)) {
		need.add("full");
		need.add("ownership");
	}
	if (files.some((f) => SCAN_PATHS.some((p) => p.test(f)))) need.add("scan");
	if (need.has("full")) need.add("installer");
	// The intake runs on what `pack` packs, and e2e and `pack` on the build.
	if (need.has("intake")) need.add("ship");
	if (need.has("e2e") || need.has("ship")) need.add("code");
	const unknown = outside.find((f) => !OUTSIDE.some(([p]) => p.test(f)));
	return {
		skip: false,
		...on(need),
		// A path outside the packages that asks for `code` may reach any package's tests.
		units: fromOutside.has("code") ? "all" : "affected",
		reason: unknown
			? `${unknown} is on no plan rule: everything runs`
			: need.has("code")
				? "affected packages and path rules"
				: "CI-only paths: lint and its script tests",
	};
}

/**
 * Waits for `sha`'s push run of `CI` to finish; it passes when one run on it succeeded.
 * A release PR is often marked ready while main's run on its base is still going (#1367).
 * @param {string | undefined} repo
 * @param {string} sha
 * @param {{ run?: (args: string[]) => string, sleep?: (ms: number) => Promise<void>, now?: () => number, deadline?: number, poll?: number }} [opts]
 * @returns {Promise<{ passed: boolean, why: string }>}
 */
export async function awaitPushRun(
	repo,
	sha,
	{
		run = gh,
		sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
		now = Date.now,
		deadline = 60 * 60_000,
		poll = 30_000,
	} = {},
) {
	const start = now();
	for (;;) {
		/** @type {{ status: string, conclusion: string | null }[]} */
		const runs = JSON.parse(
			run([
				"api",
				`repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push`,
				"--jq",
				"[.workflow_runs[] | {status, conclusion}]",
			]),
		);
		if (runs.some((r) => r.conclusion === "success"))
			return { passed: true, why: `CI push run on ${sha} passed` };
		if (runs.length === 0)
			return { passed: false, why: `no CI push run on ${sha}` };
		if (runs.every((r) => r.status === "completed"))
			return {
				passed: false,
				why: `CI push run on ${sha} ended ${runs[0]?.conclusion}`,
			};
		if (now() - start >= deadline)
			return {
				passed: false,
				why: `CI push run on ${sha} still running after ${(now() - start) / 60_000} min`,
			};
		await sleep(poll);
	}
}

/** @param {string[]} args */
const gh = (args) =>
	execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * The workspace's packages, or only those turbo marks affected between `base` and `head`.
 * `turbo` is the command and its leading arguments, e.g. `["pnpm", "exec", "turbo"]`.
 * @param {{ turbo: string[], cwd?: string, affected?: { base: string, head: string } }} opts
 * @returns {{ name: string, path: string }[]}
 */
export function turboPackages({ turbo, cwd, affected }) {
	const [cmd = "turbo", ...lead] = turbo;
	const out = execFileSync(
		cmd,
		[...lead, "ls", ...(affected ? ["--affected"] : []), "--output=json"],
		{
			cwd,
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
			// pnpm is a .cmd shim on Windows.
			shell: process.platform === "win32" && cmd === "pnpm",
			env: {
				...process.env,
				TURBO_TELEMETRY_DISABLED: "1",
				...(affected && {
					TURBO_SCM_BASE: affected.base,
					TURBO_SCM_HEAD: affected.head,
				}),
			},
		},
	);
	// turbo prints a version banner before the JSON.
	return JSON.parse(out.slice(out.indexOf("{"))).packages.items;
}

/** The names of every job in a run; a failed lookup throws, and the caller then runs everything. */
const jobNames = (
	/** @type {NodeJS.ProcessEnv} */ env,
	/** @type {number} */ id,
) =>
	gh([
		"api",
		"--paginate",
		`repos/${env.REPO}/actions/runs/${id}/jobs?per_page=100`,
		"--jq",
		".jobs[].name",
	])
		.split("\n")
		.filter(Boolean);

/**
 * An earlier `CI` run on this PR branch that passed as a ready PR, whose head commit has the same tree, if any.
 * The run list carries each head commit's tree, as Git's own skip-if-redundant job reads it.
 */
function earlierPassWithSameTree(/** @type {NodeJS.ProcessEnv} */ env) {
	const { REPO, HEAD_SHA, HEAD_REF, HEAD_REPO } = env;
	const mine = gh([
		"api",
		`repos/${REPO}/git/commits/${HEAD_SHA}`,
		"--jq",
		".tree.sha",
	]).trim();
	const runs = JSON.parse(
		gh([
			"api",
			`repos/${REPO}/actions/workflows/ci.yml/runs?event=pull_request&status=success&per_page=50&branch=${encodeURIComponent(String(HEAD_REF))}`,
			"--jq",
			"[.workflow_runs[] | {id, sha: .head_sha, tree: .head_commit.tree_id, repo: .head_repository.full_name}]",
		]),
	);
	const hit = firstProof(
		runs.filter(
			(r) => r.repo === HEAD_REPO && r.sha !== HEAD_SHA && r.tree === mine,
		),
		(r) => jobNames(env, r.id),
	);
	return hit ? hit.sha : null;
}

/** Whether a `CI` run on exactly this head commit already succeeded as a ready PR, not as a draft. */
function headAlreadyPassed(/** @type {NodeJS.ProcessEnv} */ env) {
	const ids = JSON.parse(
		gh([
			"api",
			`repos/${env.REPO}/actions/workflows/ci.yml/runs?head_sha=${env.HEAD_SHA}&event=pull_request&status=success&per_page=100`,
			"--jq",
			"[.workflow_runs[].id]",
		]),
	);
	return firstProof(ids, (id) => jobNames(env, id)) !== undefined;
}

async function main(/** @type {NodeJS.ProcessEnv} */ env) {
	const event = String(env.EVENT_NAME);
	/** @type {string[]} */
	let files = [];
	/** @type {string | null} */
	let sameTreeAs = null;
	/** @type {{ name: string, path: string }[]} */
	let packages = [];
	/** @type {string[] | null} */
	let affected = null;
	if (event === "pull_request") {
		const damaged = await checkEncoding("HEAD^1", "HEAD");
		if (damaged.length)
			throw new Error(
				`Possible double-encoded UTF-8. Restore the original text at:\n${damaged.join("\n")}`,
			);
		files = gh([
			"api",
			"--paginate",
			`repos/${env.REPO}/pulls/${env.PR_NUMBER}/files`,
			"--jq",
			".[] | .filename, (.previous_filename // empty)",
		])
			.split("\n")
			.filter(Boolean);
		try {
			sameTreeAs = earlierPassWithSameTree(env);
		} catch (error) {
			// A failed lookup must cost a full run, never a skipped one.
			console.log(`tree lookup failed, running everything: ${error}`);
		}
		try {
			const turbo = (env.TURBO_CMD || "pnpm exec turbo").split(" ");
			packages = turboPackages({ turbo });
			affected = turboPackages({
				turbo,
				affected: { base: `origin/${env.BASE_REF}`, head: "HEAD" },
			}).map((p) => p.name);
		} catch (error) {
			console.log(`turbo failed, running everything: ${error}`);
			affected = null;
		}
	}
	/** @type {boolean} */
	let readyOnPassedHead = false;
	if (event === "pull_request" && env.ACTION === "ready_for_review") {
		try {
			readyOnPassedHead = headAlreadyPassed(env);
		} catch (error) {
			console.log(`pass lookup failed, running everything: ${error}`);
		}
	}
	let base = "";
	let metadataOnly = false;
	if (
		event === "pull_request" &&
		(env.HEAD_REF || "").startsWith("release-please--")
	) {
		try {
			// HEAD is the merge commit, so its first parent is the base tip this PR is built on.
			base = git(["rev-parse", "HEAD^1"]).trim();
			metadataOnly = releaseMetadataOnly(files, gitShow);
		} catch (error) {
			console.log(`base lookup failed, running everything: ${error}`);
		}
	}
	/** @type {Record<string, Tier[]>} */
	const workflows = {};
	const diffed = files.filter((f) => f in WORKFLOW_JOBS);
	if (diffed.length > 0) {
		// Imported here: registry-guard.yml runs `release-only` before any install.
		const { parse } = await import("yaml");
		const at = (/** @type {string} */ rev, /** @type {string} */ f) => {
			try {
				return gitShow(rev, f);
			} catch {
				return null;
			}
		};
		// HEAD is the merge commit; its first parent is the base the PR merges into.
		for (const f of diffed)
			workflows[f] = workflowNeeds(f, at("HEAD^1", f), at("HEAD", f), parse);
	}
	/** @type {PlanInput["e2ePlan"]} */
	let e2ePlan = null;
	if (env.DRAFT !== "true") {
		try {
			// Imported here: it loads dependency-cruiser, which `release-only` (before any install) never needs.
			const { planE2e } = await import("./lib/e2e-areas.mjs");
			e2ePlan = await planE2e({
				root: process.cwd(),
				files,
				event,
				ignore: (f) => e2eFree(f, packages, workflows),
				was: (f) =>
					git(["ls-tree", "--name-only", "HEAD^1", "--", f]).trim()
						? gitShow("HEAD^1", f)
						: null,
			});
		} catch (error) {
			console.log(`area plan failed, running the numeric shards: ${error}`);
		}
	}
	const result = plan({
		e2ePlan,
		workflows,
		metadataOnly,
		event,
		files,
		packages,
		affected,
		labels: JSON.parse(env.LABELS || "[]"),
		headRef: env.HEAD_REF || "",
		sameTreeAs,
		draft: env.DRAFT === "true",
		exists: existsSync,
		readyOnPassedHead,
	});
	const lines = [
		`skip=${result.skip}`,
		`code=${result.code}`,
		`e2e=${result.e2e}`,
		`intake=${result.intake}`,
		`ship=${result.ship}`,
		`ownership=${result.ownership}`,
		`sim=${result.sim}`,
		`proofs=${result.proofs}`,
		`units=${result.units}`,
		`api=${result.api}`,
		`packages=${result.packages}`,
		`later_replay=${result.laterReplay}`,
		`full=${result.full}`,
		`agents=${result.agents}`,
		`scan=${result.scan}`,
		`installer=${result.installer}`,
		`e2e_linux=${result.e2eLinux}`,
		`e2e_bins=${result.e2eBins}`,
		`e2e_selection=${result.e2eSelection}`,
		`e2e_areas=${result.e2eAreas}`,
		`draft_shards=${result.draftShards}`,
		`draft_specs=${result.draftSpecs}`,
		`defer=${Boolean(result.defer)}`,
		`draft=${Boolean(result.draft)}`,
		`reused=${Boolean(result.reused)}`,
		`base=${result.reused ? base : ""}`,
		`reason=${result.reason}`,
	];
	console.log(lines.join("\n"));
	if (env.GITHUB_OUTPUT)
		appendFileSync(env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
	if (env.GITHUB_STEP_SUMMARY)
		appendFileSync(
			env.GITHUB_STEP_SUMMARY,
			`**CI plan:** ${result.reason} (code=${result.code}, e2e=${result.e2e}, intake=${result.intake}, ship=${result.ship}, full=${result.full}, agents=${result.agents}, scan=${result.scan}, installer=${result.installer}, ownership=${result.ownership}, sim=${result.sim}, proofs=${result.proofs}, units=${result.units}, api=${result.api}, later_replay=${result.laterReplay})\n\n**E2E runners:** ${result.e2eAreas}\n`,
		);
}

/** `release-only`: whether this PR's merge commit changes only release metadata, for the registry guard. */
function releaseOnly(/** @type {NodeJS.ProcessEnv} */ env) {
	const files = git(["diff", "--name-only", "--no-renames", "HEAD^1", "HEAD"])
		.split("\n")
		.filter(Boolean);
	let metadata = false;
	try {
		metadata = releaseMetadataOnly(files, gitShow);
	} catch (error) {
		console.log(`manifest read failed, running the guard: ${error}`);
	}
	console.log(`metadata=${metadata}`);
	if (env.GITHUB_OUTPUT)
		appendFileSync(env.GITHUB_OUTPUT, `metadata=${metadata}\n`);
}

/** `await-base <sha>`: the `Base run passed` job; exits 1 unless the base's push run passed. */
async function awaitBase(/** @type {NodeJS.ProcessEnv} */ env) {
	const { passed, why } = await awaitPushRun(env.REPO, String(process.argv[3]));
	console.log(
		passed ? why : `::error::${why}; rerun it, or label the PR full-ci`,
	);
	if (!passed) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const command = process.argv[2];
	await (command === "release-only"
		? releaseOnly
		: command === "await-base"
			? awaitBase
			: main)(process.env);
}
