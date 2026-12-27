// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The managed-install nightly's wiring: probe and conformance install as the product does,
// the report job writes the compat manifest, and adapters publish over OIDC alone.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import { managedComponents } from "../packages/@prismalens/config/dist/providers/harness.js";
import { agentPins } from "./agent-pins.mjs";
import { finished, OSES, rowsToBatch } from "./agent-report-rows.mjs";

const load = (name) =>
	parse(
		readFileSync(
			new URL(`../.github/workflows/${name}`, import.meta.url),
			"utf8",
		),
	);
const watch = load("agent-release-watch.yml");
const bump = load("agent-bump.yml");
const publisher = load("publish-agent-adapters.yml");

const steps = (job) => job.steps ?? [];
const runs = (job) =>
	steps(job)
		.map((step) => step.run ?? "")
		.join("\n");

test("the probe job probes pins and product installs of every agent, read-only", () => {
	const { probe } = watch.jobs;
	assert.match(runs(probe), /node scripts\/agent-probe\.mjs --all/);
	assert.match(
		runs(probe),
		/node scripts\/agent-install-as-product\.mjs --all/,
	);
	assert.deepEqual(probe.permissions, { contents: "read" });
});

test("the report job waits on every job it reports, and applies both kinds of evidence", () => {
	const { report } = watch.jobs;
	assert.deepEqual([report.needs].flat().sort(), [
		"bump",
		"opencode-levels",
		"probe",
	]);
	const applying = steps(report).find((step) =>
		/node \S*scripts\/agent-compat\.mjs apply/.test(step.run ?? ""),
	);
	assert.ok(applying, "no step applies the evidence to the manifest");
	assert.match(applying.run, /probe-failures-\*\.tsv/);
	assert.match(applying.run, /leg-\*\.json/);

	const downloaded = steps(report)
		.filter((step) => step.uses?.startsWith("actions/download-artifact@"))
		.map((step) => new RegExp(`^${step.with.pattern.replaceAll("*", ".*")}$`));
	const covered = [
		[watch.jobs.probe, "probe-failures-"],
		[bump.jobs.conformance, "leg-"],
	].map(([job, file]) => {
		const uploaded = steps(job)
			.filter((step) => step.with?.path?.includes(file))
			.map((step) => step.with.name.replace(/\$\{\{.*?\}\}/g, "x"));
		return uploaded.some((name) => downloaded.some((glob) => glob.test(name)));
	});
	assert.deepEqual(covered, [true, true]);
});

test("a dry run neither pushes the manifest nor files issues", () => {
	const { report } = watch.jobs;
	const pushes = steps(report).filter((step) =>
		/git\b.*\bpush\b/.test(step.run ?? ""),
	);
	assert.deepEqual(
		pushes.map((step) => step.if),
		[`\${{ !inputs.dry-run && github.ref == 'refs/heads/main' }}`],
	);
	const filing = steps(report).filter(
		(step) => step.uses === "./.github/actions/report-failure",
	);
	assert.deepEqual(
		filing.map((step) => step.if),
		[
			`\${{ !inputs.dry-run && (github.event_name == 'workflow_run' || inputs.file-issues) }}`,
			`\${{ !cancelled() && !inputs.dry-run && (github.event_name == 'workflow_run' || inputs.file-issues) }}`,
		],
	);
});

test("OpenCode 2.x runs every level on its oldest supported and its newest release, and a failure is filed", () => {
	const levels = watch.jobs["opencode-levels"];
	assert.deepEqual(levels.strategy.matrix.release, ["tags/v2.6.7", "latest"]);
	assert.match(
		runs(levels),
		/scripts\/opencode-levels\.ts "\$RUNNER_TEMP\/opencode\/opencode"$/m,
	);
	assert.match(runs(levels), /sha256sum -c -/);
	assert.deepEqual(levels.permissions, { contents: "read" });
	const filed = steps(watch.jobs.report).find(
		(step) => step.with?.title === "OpenCode 2.x permission levels failing",
	);
	assert.equal(
		filed?.with.ok,
		`\${{ needs.opencode-levels.result == 'success' }}`,
	);
});

test("the catalogue PR copies the compat branch's manifest into the bundled fallback", () => {
	const { models } = watch.jobs;
	const bundled = "packages/@prismalens/config/src/agent-compat.json";
	assert.ok(
		steps(models).some(
			({ run = "" }) => /\bagent-compat\b/.test(run) && run.includes(bundled),
		),
		"no step writes the bundled fallback",
	);
	const pr = steps(models).find((step) =>
		step.uses?.startsWith("peter-evans/create-pull-request@"),
	);
	assert.ok(pr.with["add-paths"].split("\n").includes(bundled));
});

test("conformance installs the candidate as the product does and admits it from that bin", () => {
	const { conformance } = bump.jobs;
	const all = steps(conformance);
	const installer = all.findIndex((step) =>
		/node scripts\/agent-install-as-product\.mjs .*--candidate/.test(
			step.run ?? "",
		),
	);
	assert.notEqual(installer, -1, "no product install of the candidate");
	assert.equal(all[installer].if, undefined, "every OS leg installs");
	const admission = all.findIndex((step) =>
		step.run?.includes("scripts/admission-fake.mjs"),
	);
	assert.equal(all[admission].shell, "bash");
	assert.ok(installer < admission, "install precedes admission");
	assert.match(all[admission].run, /PATH="\$MANAGED_AGENT_BIN:\$PATH"/);
	assert.doesNotMatch(all[admission].run, /agent-locks\.mjs install/);
	// The installer is what exports the bin the admission step reads.
	const script = readFileSync(
		new URL("agent-install-as-product.mjs", import.meta.url),
		"utf8",
	);
	assert.match(script, /GITHUB_ENV, `MANAGED_AGENT_BIN=/);
});

test("the adapter publisher runs on a schedule and as a called workflow", () => {
	assert.ok(Object.hasOwn(publisher.on, "workflow_call"));
	assert.equal(publisher.on.schedule.length, 1);
});

test("only the separate publish job holds OIDC, and publishes with provenance and no token", () => {
	assert.equal(publisher.permissions["id-token"], undefined);
	const holders = Object.entries(publisher.jobs)
		.filter(([, job]) => job.permissions?.["id-token"] === "write")
		.map(([name]) => name);
	assert.deepEqual(holders, ["publish"]);
	const { publish } = publisher.jobs;
	assert.ok(
		!steps(publish).some((step) => step.uses?.startsWith("actions/checkout@")),
		"the OIDC job checks out no repository code",
	);
	assert.match(runs(publish), /npm publish .*--provenance/);
	assert.doesNotMatch(
		JSON.stringify(publisher),
		/NODE_AUTH_TOKEN|NPM_TOKEN|_authToken|secrets\./,
	);
});

// Stands in for the two API modules the probe imports; FAULT picks how codex fails.
const CHANNELS = `
export class AgentChannels {
	async newest(component) {
		if (component === "codex") {
			if (process.env.FAULT === "network") throw new TypeError("fetch failed");
			return { version: "0.9990.0" };
		}
		return component === "opencode" ? { version: "1.2.3" } : null;
	}
}
`;
const installStub = (config) => `
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homePaths } from ${JSON.stringify(config)};

const cause = (code) => Object.assign(new Error(code + ": install failed"), { code });
const FAULTS = {
	eperm: ["qualification", cause("EPERM")],
	ebusy: ["qualification", cause("EBUSY")],
	"qualification-timeout": ["qualification", new Error("initialize timed out")],
	"version-timeout": ["version", undefined],
	download: ["unavailable", cause("ECONNRESET")],
};

export const qualifyAgent = async ({component}, report) => {
	report?.(component === "codex" ? ["images: registry true, agent false"] : []);
};
export class AgentInstallService {
	constructor({ home, qualify }) {
		this.qualify = qualify;
		this.home = home;
	}
	async install(component, version) {
		if (component === "codex" && process.env.FAULT !== "facts") {
			const [code, reason] = FAULTS[process.env.FAULT];
			throw Object.assign(new Error(code, { cause: reason }), { code });
		}
		await this.qualify({component});
		const paths = homePaths({ PRISMALENS_HOME: this.home }, process.platform, { inspect: false });
		const dir = join(paths.agentBin(component), version);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, ".complete"), JSON.stringify({ entry: "agent", pathDirs: [] }));
	}
}
`;

function probeAll(t, fault) {
	const dir = mkdtempSync(join(tmpdir(), "agent-probe-all-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const stub = (name, source) => {
		writeFileSync(join(dir, name), source);
		return pathToFileURL(join(dir, name)).href;
	};
	const config = new URL(
		"../packages/@prismalens/config/dist/index.js",
		import.meta.url,
	).href;
	const stubs = {
		"agent-channels.js": stub("channels.mjs", CHANNELS),
		"agent-install.service.js": stub("install.mjs", installStub(config)),
	};
	const hooks = stub(
		"hooks.mjs",
		`import { registerHooks } from "node:module";
const stubs = ${JSON.stringify(stubs)};
registerHooks({
	resolve(specifier, context, nextResolve) {
		const url = specifier.includes("/api/dist/") && stubs[specifier.split("/").at(-1)];
		return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
	},
});
`,
	);
	const out = join(dir, "probe-results.tsv");
	const failures = join(dir, "probe-failures-windows-latest.tsv");
	writeFileSync(failures, "");
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			hooks,
			fileURLToPath(new URL("agent-install-as-product.mjs", import.meta.url)),
			"--all",
			out,
			failures,
		],
		{
			encoding: "utf8",
			timeout: 30_000,
			env: { ...process.env, FAULT: fault, TMP: dir, TEMP: dir, TMPDIR: dir },
		},
	);
	const rows = readFileSync(out, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => line.split("\t"));
	const failing = readFileSync(failures, "utf8");
	return { ...result, rows, failing };
}

test("a managed initialize fact mismatch fails only the affected component", (t) => {
	const result = probeAll(t, "facts");
	assert.deepEqual(
		result.rows.filter(([id]) => id === "codex"),
		[["codex", "0.9990.0", "fail", "images: registry true, agent false"]],
	);
	assert.deepEqual(
		result.rows.filter(([id]) => id === "opencode"),
		[["opencode", "1.2.3", "pass", ""]],
	);
	assert.equal(result.status, 1);
	assert.equal(
		result.failing,
		`codex\tmanaged install 0.9990.0\timages: registry true, agent false\n${finished("managed install")}`,
	);
});

for (const [fault, name, reported] of [
	[
		"eperm",
		"an EPERM during qualification",
		"0.9990.0\tqualification: EPERM: install failed",
	],
	[
		"ebusy",
		"an EBUSY during qualification",
		"0.9990.0\tqualification: EBUSY: install failed",
	],
	[
		"qualification-timeout",
		"a qualification timeout",
		"0.9990.0\tqualification: initialize timed out",
	],
	["version-timeout", "a version check with no answer", "0.9990.0\tversion"],
	[
		"download",
		"a failed download",
		"0.9990.0\tunavailable: ECONNRESET: install failed",
	],
	["network", "a network error reading the channel", "newest\tfetch failed"],
]) {
	test(`${name} fails the probe run without rating that agent incompatible`, (t) => {
		const result = probeAll(t, fault);
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /^codex /m);
		assert.deepEqual(
			result.rows.filter(([component]) => component !== "codex"),
			[["opencode", "1.2.3", "pass", ""]],
		);
		assert.deepEqual(
			result.rows.filter(([component]) => component === "codex"),
			fault === "network" ? [] : [["codex", "0.9990.0", "unrated", ""]],
		);
		assert.equal(
			result.failing,
			`codex\tmanaged install ${reported}\n${finished("managed install")}`,
		);
		const [report, ...others] = rowsToBatch(
			[["probe-failures-windows-latest.tsv", result.failing]],
			"https://example.test/run",
		);
		assert.deepEqual(others, []);
		assert.equal(report.title, "Agent probe failing: codex on windows-latest");
		assert.ok(
			report.body.includes(
				`- managed install ${reported.replace("\t", ": `")}\`\n`,
			),
			report.body,
		);
	});
}

for (const [name, registry, status, expected] of [
	[
		"marks its rows finished when it gets to the end",
		"{}",
		0,
		finished("protocol probe"),
	],
	["leaves no such mark when it breaks off", "null", 1, ""],
]) {
	test(`the protocol probe ${name}`, (t) => {
		const dir = mkdtempSync(join(tmpdir(), "agent-probe-built-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		for (const [file, source] of [
			["agent-host/dist/index.js", ""],
			["agent-adapters/dist/index.js", ""],
			[
				"config/dist/providers/harness.js",
				`export const HARNESS_REGISTRY = ${registry};`,
			],
		]) {
			const path = join(dir, "packages/@prismalens", file);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, source);
		}
		writeFileSync(join(dir, "package.json"), '{"type":"module"}');
		const failures = join(dir, "failures.tsv");
		writeFileSync(failures, "");
		const env = { ...process.env };
		delete env.GITHUB_STEP_SUMMARY;
		const result = spawnSync(
			process.execPath,
			[
				fileURLToPath(new URL("agent-probe.mjs", import.meta.url)),
				"--all",
				"--failures",
				failures,
				"--built",
				dir,
			],
			{ encoding: "utf8", timeout: 30_000, env },
		);
		assert.equal(result.status, status, result.stderr);
		assert.equal(readFileSync(failures, "utf8"), expected);
	});
}

test("the report expects a finished check from every OS the nightly probes", () => {
	const nightly = /'(\[[^']*\])'\) \}\}$/.exec(
		watch.jobs.probe.strategy.matrix.os,
	)?.[1];
	assert.deepEqual(JSON.parse(nightly), OSES);
});

test("the managed install and the probe write failing rows to the one file the report reads", () => {
	const all = steps(watch.jobs.probe);
	const uploaded = all.find((step) =>
		step.with?.name?.startsWith("probe-failures-"),
	).with.path;
	const at = (script) => all.findIndex((step) => step.run?.includes(script));
	const install = at("agent-install-as-product.mjs --all");
	const probe = at("agent-probe.mjs --all");
	assert.deepEqual(
		[all[install].env.FAILURES, all[probe].env.FAILURES],
		[uploaded, uploaded],
	);
	assert.match(all[install].run, /--all "\$RESULTS" "\$FAILURES"/);
	assert.match(all[probe].run, /--failures "\$FAILURES"/);
	assert.ok(install < probe, "the install step runs first");
	assert.match(all[install].run, /: > "\$FAILURES"/);
	assert.doesNotMatch(all[probe].run, /: > /);
});

// The verdict step's inline module, run as the workflow runs it: piped to node from the repo root.
function recordVerdict(t, env, logs) {
	const step = steps(bump.jobs.conformance).find(
		({ name }) => name === "Record the observed compatibility verdict",
	);
	const script = /<<'NODE'\n([\s\S]*?)\nNODE(?:\n|$)/.exec(step.run)?.[1];
	assert.ok(script, "the verdict step has no inline node module");
	const dir = mkdtempSync(join(tmpdir(), "agent-verdict-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "ratings"));
	for (const [stage, log] of Object.entries(logs))
		writeFileSync(join(dir, `agent-${stage}.log`), log);
	const inherited = { ...process.env };
	delete inherited.PROBE_MISMATCH;
	delete inherited.ADMISSION_MISMATCH;
	const result = spawnSync(process.execPath, ["--input-type=module"], {
		cwd: fileURLToPath(new URL("..", import.meta.url)),
		input: script,
		encoding: "utf8",
		timeout: 30_000,
		env: {
			...inherited,
			RUNNER_TEMP: dir,
			AGENT: "codex",
			OS: "windows-latest",
			CLI: "0.9990.0",
			ADAPTER: "1.9.0",
			...env,
		},
	});
	assert.equal(result.status, 0, result.stderr);
	return Object.fromEntries(
		readdirSync(join(dir, "ratings")).map((name) => [
			name,
			JSON.parse(readFileSync(join(dir, "ratings", name), "utf8")),
		]),
	);
}

const codexTier = agentPins().find((pin) => pin.agent === "codex").tier;
const verdicts = (tier, ok, note) =>
	Object.fromEntries(
		[
			["codex", "0.9990.0"],
			[managedComponents.codex.adapter, "1.9.0"],
		].map(([component, version]) => [
			`leg-${component}.json`,
			{ component, version, os: "windows-latest", tier, ok, note },
		]),
	);

const STAGES = {
	probe: {
		env: { PROBE: "failure", ADMISSION: "skipped" },
		tier: 1,
		flag: "PROBE_MISMATCH",
		otherFlag: "ADMISSION_MISMATCH",
	},
	admission: {
		env: { PROBE: "success", ADMISSION: "failure" },
		tier: codexTier,
		flag: "ADMISSION_MISMATCH",
		otherFlag: "PROBE_MISMATCH",
	},
};

for (const [stage, { env, tier, flag, otherFlag }] of Object.entries(STAGES)) {
	for (const [cause, line] of [
		["a logged error", "Error: the agent exited"],
		["a network error", "TypeError: fetch failed"],
		["a timeout", "initialize: timeout after 30000ms"],
		["an EPERM", "Error: EPERM: operation not permitted"],
		["an EBUSY", "Error: EBUSY: resource busy or locked"],
	]) {
		test(`the ${stage} failure from ${cause}, with no mismatch reported, is unrated`, (t) => {
			const out = recordVerdict(t, env, { [stage]: `starting\n${line}\n` });
			assert.deepEqual(out, verdicts(tier, null, line));
		});
	}

	const line = "Error: descriptor fact differs";
	for (const [name, flags, ok] of [
		[`${flag}=true rates it incompatible`, { [flag]: "true" }, false],
		[`${flag}=false leaves it unrated`, { [flag]: "false" }, null],
		[`${otherFlag}=true leaves it unrated`, { [otherFlag]: "true" }, null],
	]) {
		test(`on the ${stage} failure, ${name}`, (t) => {
			const out = recordVerdict(
				t,
				{ ...env, ...flags },
				{ [stage]: `${line}\n` },
			);
			assert.deepEqual(out, verdicts(tier, ok, line));
		});
	}
}

test("a probe and admission that succeed rate the candidate compatible", (t) => {
	const out = recordVerdict(t, { PROBE: "success", ADMISSION: "success" }, {});
	assert.deepEqual(out, verdicts(codexTier, true, ""));
});
