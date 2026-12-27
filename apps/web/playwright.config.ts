// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";
import { openHome } from "../runtime/dist/src/host/config/index.js";
import { installFakeAgent } from "../../scripts/fakes/fake-acp-agent.mjs";
import { holdRunRoot, ownRunRoot } from "../../scripts/lib/run-root.mjs";
import { seedOwnAdapters } from "./e2e/own-adapters";
import { agentFreePath, type Stack, stackFor, workerCount } from "./e2e/stacks";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, "../..");

/**
 * Two harnesses, deliberately.
 *
 * DEFAULT — the dev stack: an API and a Vite per worker (3001 and 3000 for the
 * first, then +2 each), bridged by Vite's proxy. It is the loop developers work in.
 *
 * `PL_UP_E2E=1` — the shipped artifact: ONE process on ONE port, installed from
 * the packed tarball (issue #237). This exists because a green run against the
 * dev stack says NOTHING about `pl up`: the dev stack never exercises
 * single-origin serving, the SPA fallback, the copied first-party closure, or
 * boot-time migrations. Everything that made the first packaging attempt fail
 * lives in the gap between the two.
 *
 *   pnpm --filter @prismalens/frontend exec playwright test   # dev stack
 *   PL_UP_E2E=1 pnpm --filter @prismalens/frontend exec playwright test
 *
 * The dev-stack ports are overridable. `reuseExistingServer: false` on
 * hard-coded ports means an e2e run takes down whatever already holds 3000 or
 * 3001 — a real hazard with several worktrees on one machine. Defaults are
 * unchanged, so CI and the documented command above are unaffected:
 *
 *   PRISMALENS_FRONTEND_PORT=3200 PRISMALENS_PORT=3201 \
 *     pnpm --filter @prismalens/frontend exec playwright test
 */
const PL_UP = process.env.PL_UP_E2E === "1";
/** Against a production build the API serves (scripts/ui-shots.sh), not the Vite dev server. */
const BUILT = process.env.PRISMALENS_E2E_BUILT === "1";
// The Windows basic-journeys leg (e2e-browser.yml) after a full `pnpm build`: it reuses the built API
// and skips the sim's profile seeds, since that spec makes its own fixtures.
const BASIC_ONLY =
	BUILT &&
	process.env.PRISMALENS_SIM_PREBUILT === "1" &&
	process.env.PRISMALENS_E2E_BASIC_ONLY === "1";
const PL_UP_PORT = process.env.PL_UP_PORT ?? "3100";
// One run root per invocation holds the OS temp, the stacks and the install prefix. Its creator
// removes it as it exits, after the servers; workers hold it. A caller's own paths are kept.
if (process.env.PRISMALENS_TEST_ROOT)
	holdRunRoot(process.env.PRISMALENS_TEST_ROOT);
else {
	const run = ownRunRoot();
	Object.assign(process.env, run.env);
	// Beside `tmp`, not in it: the servers' socket paths have a length limit.
	process.env.PRISMALENS_E2E_ROOT ??= join(run.root, "e2e");
	mkdirSync(process.env.PRISMALENS_E2E_ROOT, { recursive: true });
	if (PL_UP) process.env.PL_UP_PREFIX ??= join(run.root, "up");
}
// `pl-up-e2e.mjs` installs into this prefix and runs its workspace under it;
// the pl-up spec reads the same variable to pair with `pl pair --operator`.
if (PL_UP) {
	process.env.PL_UP_PREFIX ??= mkdtempSync(join(tmpdir(), "pl-up-e2e-"));
}

// Validated, not coerced: a junk value would otherwise reach Vite as NaN, which
// makes it bind a random port and every later failure point at the wrong thing.
function resolvePort(name: string, fallback: string): string {
	const raw = process.env[name];
	if (raw === undefined || raw === "") return fallback;
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(
			`${name} must be an integer between 1 and 65535, got "${raw}"`,
		);
	}
	return String(port);
}

const FRONTEND_PORT = resolvePort("PRISMALENS_FRONTEND_PORT", "3000");
const API_PORT = resolvePort("PRISMALENS_PORT", "3001");

// One isolated stack (API, Vite, workspace, fake agents) per worker: the suite's
// journeys mutate global state, so workers sharing one server raced each other.
// Workers re-evaluate this file with TEST_PARALLEL_INDEX set and pick their own.
const WORKERS = PL_UP ? 1 : workerCount(process.argv, !!process.env.CI);
process.env.PRISMALENS_E2E_WORKERS = String(WORKERS);
const isRunner = process.env.TEST_PARALLEL_INDEX === undefined;
process.env.PRISMALENS_E2E_ROOT ??= mkdtempSync(
	join(tmpdir(), "prismalens-e2e-"),
);
const e2eRoot = process.env.PRISMALENS_E2E_ROOT;
const stacks = Array.from({ length: WORKERS }, (_, i) =>
	stackFor(e2eRoot, i, Number(FRONTEND_PORT), Number(API_PORT)),
);
const ownStack =
	stacks[Number(process.env.TEST_PARALLEL_INDEX ?? 0)] ?? stacks[0];
process.env.PRISMALENS_E2E_STACKS = JSON.stringify(stacks);
process.env.PRISMALENS_E2E_WORKSPACE_DIR = ownStack.workspaceDir;

// Agents installed on a developer's machine would answer the harness gate, so the
// servers and tests get no PATH but the tools and the fakes; see e2e/README.md.
// Computed once by the runner: in a worker, PATH already leads to the wrappers.
process.env.PRISMALENS_E2E_TOOLS_PATH ??=
	PL_UP || process.env.PRISMALENS_E2E_KEEP_PATH === "1"
		? (process.env.PATH ?? "")
		: agentFreePath(join(e2eRoot, "tools-bin"));
const toolsPath = process.env.PRISMALENS_E2E_TOOLS_PATH;

function stackEnv(stack: Stack): Record<string, string> {
	// The fake ACP agent on PATH as `opencode`, `claude-agent-acp` and `claude`: the server's
	// harness gate passes and a run replays scripts/fakes/sessions/success.json
	// (or the session a `fake-session:<name>` in the prompt picks).
	const harnessBinDir = join(stack.workspaceDir, "harness-bin");
	const inherited = Object.entries(process.env).filter(
		(e): e is [string, string] => e[1] !== undefined,
	);
	return {
		...Object.fromEntries(inherited),
		PATH: `${harnessBinDir}${delimiter}${toolsPath}`,
		PRISMALENS_HOME: stack.workspaceDir,
		PRISMALENS_SEED_DEMO: "1",
		// Both servers read these: the API binds PRISMALENS_PORT, and Vite both
		// binds PRISMALENS_FRONTEND_PORT and proxies /api to PRISMALENS_PORT.
		PRISMALENS_PORT: stack.apiPort,
		// The suite pairs itself (e2e/pair.setup.ts); the dev auto-pair would double it.
		PRISMALENS_DEV_PAIR: "off",
		PRISMALENS_FRONTEND_PORT: stack.frontendPort,
		// Better Auth rejects a sign-in from an origin it does not trust, and the
		// browser's origin here is Vite's. Moving the port without this yields
		// "Invalid origin" on every login.
		PRISMALENS_FRONTEND_URL: stack.frontendURL,
		PRISMALENS_CORS_ORIGIN: stack.frontendURL,
		// Separate optimizer caches: concurrent Vites rewriting one would race.
		PRISMALENS_VITE_CACHE_DIR: join(
			__dirname,
			"node_modules",
			`.vite-e2e-${stack.index}`,
		),
	};
}

// The test process runs the fakes the scenario installs, and `pnpm` for pairing.
if (!PL_UP) process.env.PATH = stackEnv(ownStack).PATH;

// `bddgen` loads this file only to read the BDD config: no stacks to prepare.
if (!PL_UP && isRunner && !process.env.PLAYWRIGHT_BDD_GEN) {
	// The dev stack needs a migrated, seeded database up front. `pl up` does its
	// own migrations at boot and starts genuinely empty — that IS the first-run
	// journey, so seeding it would destroy the thing under test.
	for (const stack of stacks) {
		// The home is opened (home.json) before the harness puts its fake agent in it.
		openHome(stack.workspaceDir);
		mkdirSync(join(stack.workspaceDir, "harness-bin"), { recursive: true });
		installFakeAgent(join(stack.workspaceDir, "harness-bin"), {
			session: "success",
			stateDir: join(stack.workspaceDir, "fake-agent-state"),
		});
		execSync("pnpm db:init", {
			cwd: repoRoot,
			env: stackEnv(stack),
			stdio: "inherit",
		});
		seedOwnAdapters(stack.workspaceDir);
	}
	// Built once and run from dist: `nest start` per stack would rebuild one outDir concurrently.
	if (!BASIC_ONLY)
		execSync("pnpm --filter prismalens build", {
			cwd: repoRoot,
			stdio: "inherit",
		});
	else if (
		!existsSync(join(repoRoot, "apps/runtime/dist/src/bootstrap/main.js"))
	)
		throw new Error(
			"PRISMALENS_E2E_BASIC_ONLY=1 needs a built API; run `pnpm build` first",
		);
}

const PAIRED_STATE = join(ownStack.workspaceDir, "paired-state.json");

// Gherkin journeys: `bddgen` compiles e2e/features into specs these projects run.
const journeysDir = defineBddConfig({
	features: "e2e/features/*.feature",
	steps: "e2e/steps/*.ts",
	outputDir: "e2e/.features-gen",
});

const QUARANTINE = /@quarantine/;
// Scenarios that empty their stack (Settings, Reset data) never share one: the main run skips
// them and e2e-browser.yml runs them on their own, one worker, in a separate job (#1154).
const RESETS = /@reset-data/;

// basic-journeys.spec.ts reads code hosts and opens folders through this preload, in each
// stack's API only; it fakes nothing outside its fixture repositories and test-owned folders.
const HOSTS_PRELOAD = pathToFileURL(
	join(repoRoot, "scripts/fakes/basic-journey-hosts.mjs"),
).href;
const OUTPUT_DIR = join(__dirname, "test-results");
const BASIC_JOURNEYS = /journeys[\\/]basic-journeys\.spec\.ts$/;

/** Whether the CLI runs `project`: no --project at all, `--project=a`, or `--project a b`. */
function runsProject(argv: string[], project: string): boolean {
	let listing = false;
	let filtered = false;
	for (const arg of argv) {
		if (arg.startsWith("--project=")) {
			filtered = true;
			if (arg.slice("--project=".length) === project) return true;
			listing = false;
		} else if (arg === "--project") listing = filtered = true;
		else if (arg.startsWith("-")) listing = false;
		else if (listing && arg === project) return true;
	}
	return !filtered;
}

// Every stack of the run gets the standby Date (real time plus skips), so other projects in
// the same run share it; it jumps only when a test calls advanceBasicJourneyClock
// (e2e/journeys/basic-journey-clock.ts).
const BASIC_CLOCK =
	!PL_UP && (BASIC_ONLY || runsProject(process.argv, "basic-journeys"));
const stackConditions = [
	...(process.env.PRISMALENS_CONDITIONS ?? "").split(",").filter(Boolean),
	...(BASIC_CLOCK ? ["standby"] : []),
].join(",");

const baseURL = PL_UP ? `http://localhost:${PL_UP_PORT}` : ownStack.frontendURL;

export default defineConfig({
	testDir: "./e2e",
	fullyParallel: !PL_UP,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	// A navigation boots the app from ~320 unbundled module requests: up to 6.7 s with a stack per
	// core. An assertion after one needs 15 s, and a twelve-step scenario took 73 s. #1048
	// One snapshot per gallery state, by id, where `pnpm registry inspect` names it (registry.config.json `aria`).
	expect: {
		timeout: 15_000,
		toMatchAriaSnapshot: { pathTemplate: "{testDir}/aria/{arg}{ext}" },
	},
	timeout: 120_000,
	// One worker against `pl up`: it is a single process with one SQLite file,
	// and the first-run journey mutates global setup state. The dev stack runs
	// one stack per worker, so it parallelises.
	workers: WORKERS,
	// The json report feeds the CI job summary (flaky and failed lists); only CI names a file.
	// The html report never opens itself: on a failure it served and waited, so a local
	// run never exited. `pnpm exec playwright show-report` opens it. In CI each result also
	// prints as it lands, so a job cancelled at its time limit still says what ran.
	// A WARN or ERROR the app logs during a test fails the run unless scripts/warnings/e2e.json names it.
	reporter: [
		...(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME
			? ([["list"], ["html", { open: "never" }], ["json"]] as const)
			: process.env.CI
				? ([["list"], ["html", { open: "never" }]] as const)
				: ([["html", { open: "never" }]] as const)),
		["./e2e/server-warnings.ts"],
	],
	globalTeardown: "./e2e/server-warnings.teardown.ts",
	use: { baseURL },
	webServer: PL_UP
		? [
				{
					// sim boots it through scripts/pl-up-e2e.mjs, with no condition applied (#1101).
					command: `node "${join(repoRoot, "scripts/sim/sim.mjs")}" up --profile bare --foreground`,
					cwd: repoRoot,
					url: `http://localhost:${PL_UP_PORT}/health`,
					env: {
						...process.env,
						PL_UP_PORT,
						PRISMALENS_SIM_DIR: join(
							process.env.PL_UP_PREFIX ?? repoRoot,
							"sim",
						),
					},
					reuseExistingServer: false,
					// Packing + a cold npm install of the tarball.
					timeout: 300_000,
					stdout: "pipe",
				},
			]
		: [
				// One simulated PrismaLens per stack, with no condition applied (#1101). It waits
				// on each server's own ready line, since a URL probe hangs under WSL2 mirrored
				// networking, and Vite keeps --strictPort so a taken port fails the run.
				...stacks.map((stack) => ({
					command: `node "${join(repoRoot, "scripts/sim/sim.mjs")}" up --profile bare --mode ${BUILT ? "built" : "dev"} --foreground${BASIC_ONLY ? " --no-seeds" : ""}`,
					cwd: repoRoot,
					wait: { stdout: /sim: ready/ },
					env: {
						...stackEnv(stack),
						NODE_OPTIONS:
							`${process.env.NODE_OPTIONS ?? ""} --import ${HOSTS_PRELOAD}`.trim(),
						PRISMALENS_E2E_OWNED_ROOTS: [e2eRoot, OUTPUT_DIR].join(delimiter),
						PRISMALENS_LOG_CONSOLE: "verbose",
						PRISMALENS_SIM_DIR: join(stack.workspaceDir, "sim"),
						PRISMALENS_SIM_HOME: stack.workspaceDir,
						PRISMALENS_CONDITIONS: stackConditions,
					},
					reuseExistingServer: false,
					// Each stack's sim, API and Vite lines reach the CI log, so a stack that never
					// prints `sim: ready` shows where it stopped.
					stdout: "pipe" as const,
					timeout: 120_000,
				})),
			],
	projects: PL_UP
		? [
				{
					name: "pl-up",
					testDir: "./e2e/pl-up",
					use: { ...devices["Desktop Chrome"] },
				},
			]
		: [
				{
					// The browser pairs the way the host's own does:
					// one operator link per stack, redeemed once, its cookie shared by
					// that stack's worker.
					name: "pair",
					testMatch: /pair\.setup\.ts/,
					use: { ...devices["Desktop Chrome"] },
				},
				{
					// Note: Firefox and WebKit projects are a deliberate follow-up for broader browser coverage.
					name: "chromium",
					// vitest's own e2e/*.test.ts (stacks.test.ts): Playwright's default
					// testMatch picks up *.test.ts too, so it must be told to skip them.
					// e2e/bar and e2e/sim run on a sim of their own (playwright.bar.config.ts, playwright.sim.config.ts);
					// CI runs e2e/sim in proofs.yml's `sim-specs`.
					testIgnore: [
						/pl-up\//,
						/\.features-gen\//,
						/\.test\.ts$/,
						/e2e[\\/]bar[\\/]/,
						/e2e[\\/]sim[\\/]/,
						BASIC_JOURNEYS,
					],
					grepInvert: [QUARANTINE, RESETS],
					dependencies: ["pair"],
					use: {
						...devices["Desktop Chrome"],
						trace: { mode: "retain-on-failure", screenshots: false },
						storageState: PAIRED_STATE,
					},
				},
				{
					name: "chromium-reset",
					testIgnore: [
						/pl-up\//,
						/\.features-gen\//,
						/\.test\.ts$/,
						/e2e[\\/]bar[\\/]/,
						/e2e[\\/]sim[\\/]/,
						BASIC_JOURNEYS,
					],
					grep: RESETS,
					grepInvert: QUARANTINE,
					dependencies: ["pair"],
					use: { ...devices["Desktop Chrome"], storageState: PAIRED_STATE },
				},
				{
					// One full journey per agent and code host; e2e-browser.yml runs it on the Linux
					// shards and on one Windows built-mode leg.
					name: "basic-journeys",
					testMatch: BASIC_JOURNEYS,
					grepInvert: [QUARANTINE, RESETS],
					dependencies: ["pair"],
					use: {
						...devices["Desktop Chrome"],
						// Keep DOM and network evidence without encoding a continuous filmstrip.
						trace: { mode: "retain-on-failure", screenshots: false },
						viewport: { width: 1440, height: 900 },
						storageState: PAIRED_STATE,
					},
				},
				{
					name: "journeys",
					testDir: journeysDir,
					grepInvert: [QUARANTINE, RESETS],
					dependencies: ["pair"],
					use: {
						...devices["Desktop Chrome"],
						trace: { mode: "retain-on-failure", screenshots: false },
						storageState: PAIRED_STATE,
					},
				},
				{
					name: "journeys-reset",
					testDir: journeysDir,
					grep: RESETS,
					grepInvert: QUARANTINE,
					dependencies: ["pair"],
					use: { ...devices["Desktop Chrome"], storageState: PAIRED_STATE },
				},
				// `@quarantine` tests (rule in docs/contributing/testing.md, "Flaky e2e tests"): the same
				// stacks and specs, run by e2e-browser.yml in a step that cannot fail the job.
				{
					name: "chromium-quarantine",
					testIgnore: [
						/pl-up\//,
						/\.features-gen\//,
						/\.test\.ts$/,
						/e2e[\\/]bar[\\/]/,
						/e2e[\\/]sim[\\/]/,
						BASIC_JOURNEYS,
					],
					grep: QUARANTINE,
					dependencies: ["pair"],
					use: { ...devices["Desktop Chrome"], storageState: PAIRED_STATE },
				},
				{
					name: "journeys-quarantine",
					testDir: journeysDir,
					grep: QUARANTINE,
					dependencies: ["pair"],
					use: { ...devices["Desktop Chrome"], storageState: PAIRED_STATE },
				},
				// Nightly (e2e-browser-mobile.yml), @responsive features only. Chromium for the
				// iPad too: these check layout at its size, and CI installs one browser.
				...(["Pixel 7", "iPad (gen 7)"] as const).map((device) => ({
					name: device,
					testDir: journeysDir,
					grep: /@responsive/,
					dependencies: ["pair"],
					use: {
						...devices[device],
						defaultBrowserType: "chromium" as const,
						storageState: PAIRED_STATE,
					},
				})),
			],
});
