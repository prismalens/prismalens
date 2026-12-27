#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import type { Manifest } from "../../../packages/wire/src/registry/manifest.ts";
import { behaviourBrief, behaviourIds, coverage } from "./gen/behaviour.ts";
import {
	apply,
	ls,
	planEntry,
	planKind,
	reader,
	where,
} from "./gen/commands.ts";
import { repoPaths } from "./gen/git.ts";
import { ratchetGuard } from "./gen/guard.ts";
import { type Config, generate, loadConfig } from "./gen/index.ts";
import { inspect, inspectText } from "./gen/inspect.ts";
import { guardLabelCheck, labelCheck, sharedOrigins } from "./gen/label-run.ts";
import { ratchet } from "./gen/ratchet-run.ts";
import { generateWorkspace, workspaceOf } from "./gen/workspace.ts";
import { profileConditions, profileSeeds } from "./ui/quality.ts";
import {
	briefRun,
	judgePackRun,
	renderRun,
	scoreCheckRun,
} from "./ui/quality-run.ts";

export const USAGE = `usage: registry [--config <file>] <command>
  gen [--write-ledger] [--own-host]
                                write registry.gen.ts and registry.manifest.json (not in git) for
                                every host, or only this config's; --write-ledger appends new claims
  where "<thing>"               which kind it is, the file to create, an example and the guards
  ls [kind] [--surface <id>]    what exists
  inspect <id> [--state <s>] [--json]
                                one entry: why, its data, its words, its tests, and each gallery state
                                with its ARIA snapshot (the config's aria folder)
  new <kind> <object.name> [--said "<quote>" --date <utc> --where <source>]
                                scaffold an entry, a test stub and a gallery stub, then regenerate
  new behaviour <id> --rows <a,b,…>
                                scaffold a behaviour owner's entry and one test stub per row
  new kind <name>               scaffold a kind, its place in the kinds list and its L1 plugin
  ratchet [--write] [--own-host] [--report <json> --report-cwd <dir>]
                                check, or write, the lint and suppression counts of every host that
                                keeps them and of the workspace guard, or only this config's;
                                --report reads a Biome JSON report instead of running Biome again
  label-check --base <sha> [--head <sha>] [--no-paths]   what fails the PR, and what the operator's label waives (PR_LABELS=a,b); --no-paths skips the guard-path ask
  render bar [--apply]          print #1101's category, walk and condition tables and each category's
                                numbered bar items (barItem); --apply writes them into the bar issue's
                                <!-- registry:... --> blocks
  judge-pack <cp> --template <dir> --out <dir> --references <dir> --calibration <file>
             --since <file> [--evidence <dir>] [--body-file <bar.md>] [--no-checks]
                                fill each judge template's slots and write kit.md beside them; refuses
                                on a stale bar, a category with no reference shots and no "none", no
                                calibration anchors, no merge or stop rule, an empty since list, or
                                no known false alarms, or no checks.md in the evidence (unless --no-checks)
  score-check <scores.json> <stamps/> [--sha <sha>] [--run <id>] [--sim]
                                null each category resting on an unstamped cell; --sim fails a
                                sim run that left an active condition unstamped
  brief <surface…>              the conditions and lenses in force on those surfaces, with a hash
  brief <behaviour…>            a behaviour owner's class, standard, rows, lint rule and literal tests, with a hash
  coverage --report <json> [--report <json>…]
                                fail when a registered behaviour row has no passed test in the
                                Playwright or Vitest JSON reports (skipped counts as not run)
  profile <name> [--seeds] [--json]
                                the conditions a sim profile applies: bare, ci, all, or one condition
                                id; --seeds lists the data it seeds after them`;

const fail = (lines: readonly string[]) => {
	for (const l of lines) console.error(l);
	return lines.length ? 1 : 0;
};

const opt = (args: string[], name: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args.splice(i, 2)[1] : undefined;
};

/** `--said "<quote>" --date <utc> --where <session>`: who asked for a condition or lens, for its said field. */
function intake(args: string[]): Record<string, string> {
	const esc = (v: string) => JSON.stringify(v).slice(1, -1);
	return {
		said: esc(opt(args, "--said") ?? ""),
		date: opt(args, "--date") ?? new Date().toISOString().slice(0, 10),
		where: esc(opt(args, "--where") ?? ""),
	};
}

/** Always fresh: the generated files are not in git, so a read regenerates them first; over the workspace when the host names one. */
const readManifest = (cfg: Config): Manifest => {
	const ws = workspaceOf(cfg);
	return ws ? generateWorkspace(ws).manifest : generate(cfg).manifest;
};

/** The host that declares a kind: in a workspace, the one whose manifest lists it. */
const hostOf = (cfg: Config, kind: string): Config =>
	workspaceOf(cfg)?.hosts.find((h) => generate(h).manifest.kinds[kind]) ?? cfg;

/** The host's folder in the repo and the way back to its top; the host itself outside a git checkout. */
const placeOf = (root: string) => {
	try {
		return repoPaths(root);
	} catch {
		return { prefix: "", toRoot: "" };
	}
};

/** Formats what `new` wrote, the way the pre-commit hook would. */
function format(cfg: Config, files: readonly string[]) {
	const biome = createRequire(join(cfg.root, "package.json")).resolve(
		"@biomejs/biome/bin/biome",
	);
	spawnSync(process.execPath, [biome, "check", "--write", ...files], {
		windowsHide: true,
		cwd: cfg.root,
		stdio: "ignore",
	});
}

/** Adds a plugin entry to the repo's biome.json, keeping its \u escapes. */
function addPlugin(top: string, path: string, includes: string[]) {
	const file = join(top, "biome.json");
	const json = JSON.parse(readFileSync(file, "utf8")) as {
		plugins: { path: string; includes?: string[] }[];
	};
	json.plugins.push({ path: `./${path}`, includes });
	const BS = String.fromCharCode(92);
	writeFileSync(
		file,
		`${JSON.stringify(json, null, "\t")}\n`.replace(
			/[\u0080-￿]/g,
			(c) => `${BS}u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
		),
	);
}

export function main(argv: string[]): number {
	const args = [...argv];
	const cfg = loadConfig(opt(args, "--config") ?? "registry.config.json");
	const [cmd, ...rest] = args;
	if (cmd === "gen") {
		const ws = workspaceOf(cfg);
		const writeLedger = rest.includes("--write-ledger");
		const only = rest.includes("--own-host") ? cfg.root : undefined;
		const code = fail(
			ws
				? generateWorkspace(ws, { writeLedger, only }).problems
				: generate(cfg, { writeLedger }).problems,
		);
		if (!code) console.log("registry: generated");
		return code;
	}
	if (cmd === "where") {
		if (!rest.length) return fail([USAGE]);
		const m = readManifest(cfg);
		const asked = rest.join(" ");
		const surface = (m.entries.surface ?? []).some((e) => e.id === asked);
		console.log(surface ? briefRun(m, [asked]) : where(m, asked));
		return 0;
	}
	if (cmd === "profile") {
		const json = rest.includes("--json");
		const name = rest.find((x) => !x.startsWith("--"));
		if (!name) return fail([USAGE]);
		if (rest.includes("--seeds")) {
			const seeds = profileSeeds(readManifest(cfg), name);
			console.log(json ? JSON.stringify(seeds, null, 2) : seeds.join("\n"));
			return 0;
		}
		const r = profileConditions(readManifest(cfg), name);
		if (!r.problems.length)
			console.log(
				json
					? JSON.stringify(r.conditions, null, 2)
					: r.conditions.map((c) => c.id).join("\n"),
			);
		return fail(r.problems);
	}
	if (cmd === "brief") {
		if (!rest.length) return fail([USAGE]);
		const m = readManifest(cfg);
		const owned = behaviourIds(m);
		console.log(
			rest.every((id) => owned.has(id))
				? behaviourBrief(m, rest)
				: briefRun(m, rest),
		);
		return 0;
	}
	if (cmd === "coverage") {
		const files: string[] = [];
		for (let f = opt(rest, "--report"); f; f = opt(rest, "--report"))
			files.push(f);
		if (!files.length) return fail([USAGE]);
		const r = coverage(
			readManifest(cfg),
			files.map((f) => JSON.parse(readFileSync(f, "utf8")) as unknown),
		);
		console.log(`behaviour rows: ${r.covered} of ${r.total} passed`);
		return fail(r.problems);
	}
	if (cmd === "render") {
		if (rest[0] !== "bar") return fail([USAGE]);
		const { out, problems } = renderRun(
			cfg,
			readManifest(cfg),
			rest.includes("--apply"),
		);
		if (out) console.log(out);
		return fail(problems);
	}
	if (cmd === "judge-pack") {
		const template = opt(rest, "--template");
		const out = opt(rest, "--out");
		const bodyFile = opt(rest, "--body-file");
		const references = opt(rest, "--references");
		const calibration = opt(rest, "--calibration");
		const since = opt(rest, "--since");
		const evidence = opt(rest, "--evidence");
		const cp = rest[0];
		if (!cp || !template || !out || !references) return fail([USAGE]);
		const r = judgePackRun(cfg, readManifest(cfg), cp, {
			template,
			out,
			bodyFile,
			references,
			calibration,
			since,
			evidence,
			noChecks: rest.includes("--no-checks"),
		});
		for (const f of r.written) console.log(`wrote ${f}`);
		return fail(r.problems);
	}
	if (cmd === "score-check") {
		const sha = opt(rest, "--sha");
		const run = opt(rest, "--run");
		const sim = rest.includes("--sim");
		const [scores, stamps] = rest.filter((a) => a !== "--sim");
		if (!scores || !stamps) return fail([USAGE]);
		const r = scoreCheckRun(readManifest(cfg), scores, stamps, {
			sha,
			run,
			sim,
		});
		console.log(JSON.stringify(r.scores, null, 2));
		for (const [cat, why] of Object.entries(r.why))
			console.error(`category ${cat} is not tested: ${why.join("; ")}`);
		return fail(r.problems);
	}
	if (cmd === "inspect") {
		const state = opt(rest, "--state");
		const json = rest.includes("--json");
		const id = rest.find((a) => !a.startsWith("--"));
		if (!id) return fail([USAGE]);
		const { toRoot } = placeOf(cfg.root);
		const r = inspect(readManifest(cfg), id, {
			state,
			aria: (g, kind) => {
				const host = hostOf(cfg, kind);
				const { prefix } = placeOf(host.root);
				return posix.join(prefix, host.aria ?? "e2e/aria", `${g}.aria.yml`);
			},
			exists: (p) => existsSync(join(cfg.root, toRoot, p)),
		});
		if (r.found.length && !r.problems.length)
			console.log(
				json ? JSON.stringify(r.found, null, 2) : inspectText(r.found),
			);
		return fail(r.problems);
	}
	if (cmd === "ls") {
		const surface = opt(rest, "--surface");
		console.log(ls(readManifest(cfg), rest[0], surface));
		return 0;
	}
	if (cmd === "new") {
		const [kind, id] = rest;
		if (!kind || !id) return fail([USAGE]);
		const read = reader(cfg.root);
		try {
			if (kind === "kind") {
				const { prefix, toRoot } = repoPaths(cfg.root);
				const plan = planKind(
					id,
					{
						kinds: cfg.kinds,
						plugins: cfg.plugins ?? "biome-plugins/registry",
						src: posix.join(prefix, cfg.src),
					},
					read,
				);
				apply(cfg.root, plan.edits);
				addPlugin(
					join(realpathSync(cfg.root), toRoot),
					posix.join(prefix, plan.plugin.path),
					plan.plugin.includes,
				);
				format(cfg, [
					posix.join(toRoot, "biome.json"),
					...plan.edits.map((e) => e.file),
				]);
				generate(cfg);
				console.log(
					[
						...plan.edits.map((e) => `wrote ${e.file}`),
						"added its L1 plugin to biome.json",
						...plan.next,
					].join("\n"),
				);
				return 0;
			}
			const host = hostOf(cfg, kind);
			const plan = planEntry(readManifest(cfg), kind, id, reader(host.root), {
				dir: opt(rest, "--dir"),
				gallery: host.newGallery,
				extra: { ...intake(rest), rows: opt(rest, "--rows") ?? "" },
			});
			apply(host.root, plan.edits);
			format(
				host,
				plan.edits.map((e) => e.file).filter((f) => /\.[jt]sx?$/.test(f)),
			);
			const { problems } = generate(host);
			console.log(
				[
					...plan.edits.map(
						(e) => `${e.created ? "wrote" : "updated"} ${e.file}`,
					),
					...plan.next,
				].join("\n"),
			);
			return fail(problems);
		} catch (e) {
			return fail([(e as Error).message]);
		}
	}
	if (cmd === "ratchet") {
		const write = rest.includes("--write");
		const file = opt(rest, "--report");
		const report = file
			? { file, cwd: opt(rest, "--report-cwd") ?? "." }
			: undefined;
		const ws = rest.includes("--own-host") ? undefined : workspaceOf(cfg);
		const hosts = [
			...(cfg.ratchet || !ws?.guard ? [cfg] : []),
			...(ws?.hosts ?? []).filter((h) => h.ratchet && h.root !== cfg.root),
		];
		const code = fail([
			...hosts.flatMap((h) =>
				ratchet(h, write, h === cfg ? report : undefined),
			),
			...(ws ? ratchetGuard(ws, write) : []),
		]);
		if (!code) console.log(write ? "ratchet: written" : "ratchet: holds");
		return code;
	}
	if (cmd === "label-check") {
		const base = opt(rest, "--base") ?? "";
		const head = opt(rest, "--head") ?? "HEAD";
		const ws = workspaceOf(cfg);
		const labels = process.env.PR_LABELS ?? "";
		// CI drops the guard-path ask: the label is owed for ledger rows, not for touching a path (docs/contributing/registry.md).
		const paths = !rest.includes("--no-paths");
		const open = <T extends { protected?: readonly string[] }>(c: T): T =>
			paths ? c : { ...c, protected: [] };
		const code = fail([
			...sharedOrigins(ws?.hosts ?? [cfg]),
			...(ws?.hosts ?? [cfg]).flatMap((h) =>
				labelCheck(open(h), base, head, labels),
			),
			...(ws
				? guardLabelCheck(
						ws.guard ? { ...ws, guard: open(ws.guard) } : ws,
						base,
						head,
						labels,
					)
				: []),
		]);
		if (!code) console.log("label check: passes");
		return code;
	}
	return fail([USAGE]);
}

// Run only when invoked directly as a script, not when imported by tests.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
	process.exitCode = main(process.argv.slice(2));
