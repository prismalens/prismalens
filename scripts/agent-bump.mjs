#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One pin bump per agent (#1082 P1). Each agent's pin.json names its CLI and the adapter it
 * moves with; a release becomes a candidate only after it has soaked `minimumReleaseAgeDays`.
 *
 *   agent-bump.mjs matrix                          the agents with a pin, as a JSON array
 *   agent-bump.mjs legs                            proofs.yml's qualification legs, one per pin
 *   agent-bump.mjs affected-legs                   those legs, or on a pull request the ones its changes can affect
 *   agent-bump.mjs pick --agent <id>               the candidate as JSON, { agent, cli, adapter }, or null
 *   agent-bump.mjs apply --agent <id> [--cli <v>] [--adapter <v>] [--date <d>]
 *                                                  write the pin, the adapter dependency and tested
 *   agent-bump.mjs package|probe|body --agent <id> its CLI package; the zero-token probe at its pin; its PR body
 *   agent-bump.mjs moves --agent <id> --base <ref>  what moved since <ref>, as agent-facts' MOVED list
 *   agent-bump.mjs gate --legs <dir> --digest <d>  verdict=publish only when the candidate built and every OS leg passed it
 *   agent-bump.mjs hold --agent <id> [--cli <v>] [--adapter <v>] --legs <dir> --digest <d> --run <url>
 *                                                  edit or add the held candidate's comment on the pin-bump issue
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { agentPins, pinFile, ROOT } from "./agent-pins.mjs";

// Loaded on use: `matrix`, `legs`, `gate`, `body` and `hold` run in jobs that install nothing.
const require = createRequire(import.meta.url);

const DAY = 86_400_000;
const ADAPTERS = "packages/agent-adapters/package.json";

/** One qualification leg per pin, in the shape proofs.yml's harness-admission matrix reads. */
export const admissionLegs = (pins) =>
	pins.map((p) => ({
		harness: p.agent,
		pin: p.cli.package,
		binary: p.cli.bin,
		tier: p.tier,
	}));

/**
 * Paths no pinned agent's run reads; any other path, an unknown one included, runs every leg.
 * The stub gateway loads the runtime's own tools, so transport/gateway and what it imports stay off this list.
 */
const UNQUALIFIED = [
	/^(docs\/|[^/]+\.md$)/,
	/^(apps|packages)\/.+\.(test|spec)\.tsx?$/,
	/^apps\/(web|desktop)\/(?!package\.json$)/,
	/^apps\/runtime\/(test|src\/(automation|cli|projects|store))\//,
	/^apps\/runtime\/src\/threads\/(?!asks\/|thread-titles\.ts$)/,
	/^apps\/runtime\/src\/transport\/(?!gateway\/)/,
	/^packages\/@prismalens\/database\/prisma\//,
	// The scripted ACP agent's sessions; the real agents' scripts are in scripts/fakes/scenarios/.
	/^scripts\/fakes\/sessions\/[^/]+\.json$/,
];

/** The files that belong to one agent: its provider and pin, its registry row, its lock. */
const agentFile = (pin) => (file) =>
	file.startsWith(`packages/wire/src/providers/agent/${pin.agent}/`) ||
	file === `packages/agent-host/src/registry/agents/${pin.agent}.ts` ||
	file.startsWith(`scripts/agent-locks/${pin.cli.package.split("/").pop()}/`);

/**
 * The pins a pull request's changes can affect, and why. `files` is null when the change could not
 * be read; that, an empty list, an opt-in or a path on no rule keeps every pin.
 * @param {{ pins: any[], files: string[] | null, headRef?: string, labels?: string[] }} change
 */
export function affectedPins({ pins, files, headRef = "", labels = [] }) {
	const all = (why) => ({ pins, why: `every agent: ${why}` });
	const label = ["full-ci", "tool-search"].find((l) => labels.includes(l));
	if (label) return all(`label ${label}`);
	if (/^(release-please--|pin-bump\/)/.test(headRef))
		return all(`branch ${headRef}`);
	if (!files?.length) return all("the changed files could not be listed");
	const hit = new Set();
	for (const file of files) {
		if (UNQUALIFIED.some((p) => p.test(file))) continue;
		const pin = pins.find((p) => agentFile(p)(file));
		if (!pin) return all(file);
		hit.add(pin);
	}
	const kept = pins.filter((p) => hit.has(p));
	return {
		pins: kept,
		why: kept.length
			? `only ${kept.map((p) => p.agent).join(", ")}: the change is in its own files`
			: "no agent: no changed file is one a pinned agent's run reads",
	};
}

/** A PR merge commit's changes against its base, both names of a rename; null when HEAD is no readable merge. */
export function mergeFiles(cwd = ROOT) {
	const git = (...args) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
	try {
		git("rev-parse", "--verify", "HEAD^2");
		return git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD")
			.split("\0")
			.filter(Boolean);
	} catch {
		return null;
	}
}

/**
 * The newest stable release older than `days` and newer than `current`, or null. `times` maps a
 * version to its publish time; a version with no time is never picked (a registry that omits it
 * is not evidence of age).
 */
export function pickVersion(times, { current, days, now }) {
	const semver = require("semver");
	const cutoff = now - days * DAY;
	const soaked = Object.entries(times)
		.filter(
			([v, at]) =>
				semver.valid(v) &&
				!semver.prerelease(v) &&
				at &&
				Date.parse(at) <= cutoff,
		)
		.map(([v]) => v)
		.filter((v) => semver.gt(v, current))
		.sort(semver.rcompare);
	return soaked[0] ?? null;
}

/** npm's `time` map, without its `created` and `modified` keys. */
export function npmTimes(pkg, run = execFileSync) {
	const out = run("npm", ["view", pkg, "time", "--json"], {
		encoding: "utf8",
		shell: process.platform === "win32",
	});
	const { created: _c, modified: _m, ...times } = JSON.parse(out);
	return times;
}

/** PyPI's release times: the earliest upload of each release's files. */
export async function pypiTimes(
	pkg,
	fetchJson = (u) => fetch(u).then((r) => r.json()),
) {
	const { releases } = await fetchJson(`https://pypi.org/pypi/${pkg}/json`);
	return Object.fromEntries(
		Object.entries(releases)
			.filter(([, files]) => files.length && !files.every((f) => f.yanked))
			.map(([v, files]) => [
				v,
				files.map((f) => f.upload_time_iso_8601).sort()[0],
			]),
	);
}

/** The candidate for one agent: a new CLI, a new adapter, or both; null when neither moved. */
export async function pick(pin, { now = Date.now(), timesOf } = {}) {
	const times =
		timesOf ??
		((p, channel) => (channel === "pypi" ? pypiTimes(p) : npmTimes(p)));
	const days = pin.minimumReleaseAgeDays;
	const cli = pickVersion(await times(pin.cli.package, pin.cli.channel), {
		current: pin.cli.version,
		days,
		now,
	});
	const adapter = pin.adapter
		? pickVersion(await times(pin.adapter.package, "npm"), {
				current: pin.adapter.version,
				days,
				now,
			})
		: null;
	return cli || adapter ? { agent: pin.agent, cli, adapter } : null;
}

/** The pin.json and adapter manifest a bump writes; `tested` moves with the pin it proves. */
export function applied(pin, adapters, { cli, adapter, date }) {
	const { agent: _a, minimumReleaseAgeDays, ...file } = pin;
	const next = {
		...file,
		cli: { ...file.cli, ...(cli ? { version: cli } : {}) },
	};
	if (minimumReleaseAgeDays !== 3)
		next.minimumReleaseAgeDays = minimumReleaseAgeDays;
	if (adapter) next.adapter = { ...file.adapter, version: adapter };
	if (file.tested && next.cli.channel === "npm")
		next.tested = next.adapter
			? { version: next.adapter.version, date, companion: next.cli.version }
			: { version: next.cli.version, date };
	const deps = adapter
		? { ...adapters, [next.adapter.package]: adapter }
		: adapters;
	return { pin: next, adapters: deps };
}

/** What moved between two copies of a pin, as agent-facts' MOVED list: `[{ package, current, version }]`. */
export function moves(before, after) {
	const out = [];
	if (before.cli.version !== after.cli.version)
		out.push({
			package: after.cli.package,
			current: before.cli.version,
			version: after.cli.version,
		});
	if (after.adapter && before.adapter?.version !== after.adapter.version)
		out.push({
			package: after.adapter.package,
			current: before.adapter?.version,
			version: after.adapter.version,
		});
	return out;
}

/** The OS legs a candidate must pass on before it publishes (A8). */
export const REQUIRED_LEGS = [
	"ubuntu-latest",
	"macos-latest",
	"windows-latest",
];

/**
 * Publish only when every required leg ran, passed, and tested this same candidate; anything
 * missing or stale holds it, so absent state never publishes.
 */
export function gateVerdict(legs, digest, required = REQUIRED_LEGS) {
	const failing = required.filter((os) => {
		const leg = legs.find((l) => l.os === os);
		return leg?.ok !== true || leg.digest !== digest;
	});
	return { verdict: failing.length ? "hold" : "publish", failing };
}

/** What the candidate job leaves beside the legs when it could not build the candidate. */
export const CANDIDATE_ERROR = "candidate-error.txt";

/** The gate over everything the bump left: a candidate that never built holds, since no leg ran it. */
export function bumpVerdict({ legs, digest, candidateError }) {
	if (candidateError !== undefined)
		return { verdict: "hold", failing: ["candidate"] };
	return gateVerdict(legs, digest);
}

/** The probe's arguments for a pin: the adapter with its CLI as companion, or the CLI alone. */
export const probeArgs = (pin) =>
	pin.adapter
		? [
				"--agent",
				pin.agent,
				"--version",
				pin.adapter.version,
				"--companion",
				pin.cli.version,
			]
		: ["--agent", pin.agent, "--version", pin.cli.version];

/** What a pin names, for a title or a comment: `claude-code 2.1.330 (adapter 0.109.1)`. */
export const pinName = (pin) =>
	`${pin.agent} ${pin.cli.version}${pin.adapter ? ` (adapter ${pin.adapter.version})` : ""}`;

export const HELD_TITLE = "Agent pin bumps held";
export const heldMarker = (pin) => `<!-- pin-held:${pinName(pin)} -->`;

/** The one comment a held candidate keeps on the pin-bump issue, edited on each repeat. */
export function heldComment(pin, failing, run, candidateError) {
	if (candidateError !== undefined)
		return [
			heldMarker(pin),
			`**${pinName(pin)} is held.** Its candidate could not be built, so no conformance leg ran, its pin.json stays where it was and no PR opens.`,
			"",
			// Indented, the error is a code block whatever fences its own text holds.
			...(candidateError.trim() || "(the candidate job left no error text)")
				.split("\n")
				.map((l) => `    ${l}`),
			"",
			`Run: ${run}. The candidate job's log has the full output.`,
		].join("\n");
	return [
		heldMarker(pin),
		`**${pinName(pin)} is held.** It failed conformance on ${failing.join(", ")}, so its pin.json stays where it was and no PR opens.`,
		"",
		`Run: ${run}. The legs' logs name each failing probe fact or matrix row.`,
	].join("\n");
}

/** The pin-bump PR's body: what moved and what proved it. */
export function prBody(pin) {
	return [
		`Moves ${pinName(pin)}: the newest release past its ${pin.minimumReleaseAgeDays}-day soak.`,
		"",
		"Before this PR opened, the candidate passed on Linux, macOS and Windows: its locks, an install into a path with a space, the zero-token probe held to the descriptor's facts, and on Linux the admission (R1-R11) and behaviour matrix against the scripted model.",
		"",
		"- [ ] A real-model recording on this pin (#914)",
		"",
		"Docs: none, not on the contract.",
	].join("\n");
}

/** The legs and the candidate's error in the downloaded folder; a missing folder is no legs, so the gate holds. */
export function readBump(dir) {
	if (!existsSync(dir)) return { legs: [] };
	const files = readdirSync(dir);
	return {
		legs: files
			.filter((f) => /^leg-.+\.json$/.test(f))
			.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))),
		...(files.includes(CANDIDATE_ERROR)
			? { candidateError: readFileSync(join(dir, CANDIDATE_ERROR), "utf8") }
			: {}),
	};
}

function gh(args, input) {
	return execFileSync("gh", args, {
		encoding: "utf8",
		input,
		stdio: [input ? "pipe" : "ignore", "pipe", "inherit"],
	});
}

/**
 * Finds or files the held-bumps issue, then edits this candidate's comment or adds it. The
 * checkout still holds the old pin, so the candidate's versions come from the caller.
 */
export function reportHeld(
	pin,
	legs,
	{ cli, adapter, digest, run, candidateError },
	api = gh,
) {
	const held = {
		...pin,
		cli: { ...pin.cli, version: cli ?? pin.cli.version },
		...(adapter ? { adapter: { ...pin.adapter, version: adapter } } : {}),
	};
	const { failing } = bumpVerdict({ legs, digest, candidateError });
	const body = heldComment(held, failing, run, candidateError);
	const found = JSON.parse(
		api([
			"issue",
			"list",
			"--state",
			"open",
			"--search",
			`"${HELD_TITLE}" in:title`,
			"--json",
			"number,title",
		]),
	);
	const issue =
		found.find((i) => i.title === HELD_TITLE)?.number ??
		Number(
			api([
				"issue",
				"create",
				"--title",
				HELD_TITLE,
				"--body",
				"Each candidate the pin-bump pipeline held, one comment per agent and version (#1082).",
			])
				.trim()
				.split("/")
				.pop(),
		);
	const repo = api([
		"repo",
		"view",
		"--json",
		"nameWithOwner",
		"--jq",
		".nameWithOwner",
	]).trim();
	const comments = JSON.parse(
		api(["api", `repos/${repo}/issues/${issue}/comments`, "--paginate"]),
	);
	const mine = comments.find((c) => c.body.startsWith(heldMarker(held)));
	if (mine)
		api([
			"api",
			"-X",
			"PATCH",
			`repos/${repo}/issues/comments/${mine.id}`,
			"-f",
			`body=${body}`,
		]);
	else api(["issue", "comment", String(issue), "--body", body]);
}

/**
 * Edits the branch's open PR or opens one. `gh pr view <branch>` also finds a merged PR, so a
 * new bump on a reused branch once retitled an old merged PR instead of opening its own.
 */
export function publishPr(branch, title, bodyFile, api = gh) {
	const [open] = JSON.parse(
		api([
			"pr",
			"list",
			"--head",
			branch,
			"--state",
			"open",
			"--json",
			"number",
		]),
	);
	const what = ["--title", title, "--body-file", bodyFile];
	if (open) api(["pr", "edit", String(open.number), ...what]);
	else api(["pr", "create", "--head", branch, ...what]);
}

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			agent: { type: "string" },
			cli: { type: "string" },
			adapter: { type: "string" },
			date: { type: "string" },
			legs: { type: "string" },
			digest: { type: "string" },
			run: { type: "string" },
			base: { type: "string" },
			branch: { type: "string" },
			title: { type: "string" },
			"body-file": { type: "string" },
		},
	});
	const [command] = positionals;
	const pins = agentPins();
	if (command === "matrix")
		return console.log(JSON.stringify(pins.map((p) => p.agent)));
	if (command === "legs")
		return console.log(JSON.stringify(admissionLegs(pins)));
	if (command === "affected-legs") {
		const { env } = process;
		const { pins: kept, why } =
			env.GITHUB_EVENT_NAME === "pull_request"
				? affectedPins({
						pins,
						files: mergeFiles(),
						headRef: env.GITHUB_HEAD_REF,
						labels: JSON.parse(env.LABELS || "[]"),
					})
				: { pins, why: "every agent: not a pull request" };
		console.error(`qualification: ${why}`);
		return console.log(JSON.stringify(admissionLegs(kept)));
	}
	if (command === "gate") {
		const { verdict, failing } = bumpVerdict({
			...readBump(values.legs),
			digest: values.digest,
		});
		const why =
			verdict === "hold" ? `held: ${failing.join(", ")}` : "every leg passed";
		console.log(`verdict=${verdict}\nwhy=${why}`);
		console.error(why);
		return;
	}
	if (command === "pr")
		return publishPr(values.branch, values.title, values["body-file"]);
	const pin = pins.find((p) => p.agent === values.agent);
	if (!pin) {
		console.error(
			`agent-bump: no pin.json for agent ${values.agent ?? "(none)"}`,
		);
		process.exit(2);
	}
	if (command === "package") return console.log(pin.cli.package);
	if (command === "moves") {
		const before = JSON.parse(
			execFileSync("git", ["show", `${values.base}:${pinFile(pin.agent)}`], {
				cwd: ROOT,
				encoding: "utf8",
			}),
		);
		return console.log(JSON.stringify(moves(before, pin)));
	}
	if (command === "body") return console.log(prBody(pin));
	if (command === "probe") {
		const r = spawnSync(
			process.execPath,
			[join(ROOT, "scripts/agent-probe.mjs"), ...probeArgs(pin)],
			{ stdio: "inherit" },
		);
		process.exit(r.status ?? 1);
	}
	if (command === "hold") {
		const { legs, candidateError } = readBump(values.legs);
		return reportHeld(pin, legs, { ...values, candidateError });
	}
	if (command === "pick") return console.log(JSON.stringify(await pick(pin)));
	if (command === "apply") {
		const file = join(ROOT, ADAPTERS);
		const manifest = JSON.parse(readFileSync(file, "utf8"));
		const out = applied(pin, manifest.devDependencies, {
			cli: values.cli,
			adapter: values.adapter,
			date: values.date ?? new Date().toISOString().slice(0, 10),
		});
		// Loaded here: the commands a job runs before install must need only this file and agent-pins.mjs.
		const { writeJsonFormatted } = await import("./lib/write-json.mjs");
		writeJsonFormatted([
			[join(ROOT, pinFile(pin.agent)), out.pin],
			...(values.adapter
				? [[file, { ...manifest, devDependencies: out.adapters }]]
				: []),
		]);
		return console.log(
			`agent-bump: ${pin.agent} pinned to ${out.pin.cli.version}`,
		);
	}
	console.error(
		"usage: agent-bump.mjs matrix | legs | affected-legs | package|pick|probe|body --agent <id> | apply --agent <id> --cli <v> [--adapter <v>] | gate --legs <dir> --digest <d> | hold --agent <id> [--cli <v>] [--adapter <v>] --legs <dir> --digest <d> --run <url> | pr --branch <b> --title <t> --body-file <f>",
	);
	process.exit(2);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
