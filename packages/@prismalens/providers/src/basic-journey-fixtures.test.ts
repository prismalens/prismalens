// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync as realRead } from "node:fs";
import { collect } from "@prismalens/registry";
import { describe, expect, it, vi } from "vitest";
import { kinds } from "./kinds/index.ts";
import manifest from "./registry.manifest.json" with { type: "json" };
import { builtIn as agentBuiltIn } from "./registry.agent.gen.ts";
import { builtIn as codeHostBuiltIn } from "./registry.code-host.gen.ts";

/** Replaces the one fixture file the guard reads; the file on disk is never touched. */
const seam = vi.hoisted(() => ({ text: null as string | null }));
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const readFileSync = ((path: unknown, ...rest: unknown[]) =>
		seam.text !== null && String(path).replaceAll("\\", "/").endsWith("scripts/fakes/basic-journeys.json")
			? seam.text
			: (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)) as typeof real.readFileSync;
	return { ...real, readFileSync, default: { ...real, readFileSync } };
});

type Fixture = {
	agents: Record<string, { permission: Record<string, unknown> & { options: Record<string, unknown>[] } } & Record<string, unknown>>;
	codeHosts: Record<string, { prPath: string | null }>;
};

const NAME = "basic-journey-fixtures";
const valid = (): Fixture => JSON.parse(realRead(new URL("../../../../scripts/fakes/basic-journeys.json", import.meta.url), "utf8"));
const guardOf = () => {
	const g = kinds.find((k) => k.name === "provider")?.guards.find((x) => x.name === NAME);
	if (!g) throw new Error(`provider kind has no ${NAME} guard`);
	return g;
};

function run(edit: (f: Fixture) => void = () => {}, live = collect(kinds, { ...agentBuiltIn, ...codeHostBuiltIn } as never)) {
	const f = valid();
	edit(f);
	seam.text = JSON.stringify(f);
	try {
		return guardOf().check({
			manifest: manifest as never,
			kind: "provider",
			entries: manifest.entries.provider as never,
			live: live.of,
		});
	} finally {
		seam.text = null;
	}
}

const own = () => collect(kinds, { ...agentBuiltIn, ...codeHostBuiltIn } as never);
const FILE = "scripts/fakes/basic-journeys.json";
const perm = (f: Fixture, id: string) => f.agents[id]?.permission as Fixture["agents"][string]["permission"];

describe("basic-journey-fixtures guard", () => {
	it("is registered on the provider kind", () => {
		expect(guardOf().name).toBe(NAME);
	});

	it("passes the real fixture over every registered agent, code host and the none host", () => {
		const live = own();
		expect(Array.from(live.of("provider").keys()).filter((id) => id.startsWith("agent.")).length).toBe(11);
		expect(Array.from(live.of("provider").keys()).filter((id) => id.startsWith("code-host.")).length).toBe(3);
		expect(run()).toEqual([]);
	});

	it("names a registered agent with no fixture", () => {
		expect(run((f) => delete f.agents.codex)).toEqual(["agent.codex has no basic journey fixture"]);
	});

	it("names a registered code host with no fixture", () => {
		expect(run((f) => delete f.codeHosts.gitlab)).toEqual(["code-host.gitlab has no basic journey fixture"]);
	});

	it("requires the none host fixture", () => {
		expect(run((f) => delete f.codeHosts.none)).toEqual(["code-host.none has no basic journey fixture"]);
	});

	it("names every code host when the host table is empty", () => {
		expect(run((f) => (f.codeHosts = {}))).toEqual([
			"code-host.bitbucket has no basic journey fixture",
			"code-host.github has no basic journey fixture",
			"code-host.gitlab has no basic journey fixture",
			"code-host.none has no basic journey fixture",
		]);
	});

	it("names a fixture whose agent or host is no longer registered", () => {
		expect(
			run((f) => {
				f.agents.ghost = f.agents.codex as never;
				f.codeHosts.ghosthost = { prPath: "pull/1" };
			}),
		).toEqual([
			"agent.ghost has a basic journey fixture but no registry entry",
			"code-host.ghosthost has a basic journey fixture but no registry entry",
		]);
	});

	it("reports a synthetic live member inserted into the registry as missing its fixture", () => {
		const live = own();
		const agents = new Map(live.of("provider"));
		agents.set("agent.missing-fixture", { ...agents.get("agent.codex"), id: "agent.missing-fixture" } as never);
		agents.set("code-host.missing-fixture", { ...agents.get("code-host.github"), id: "code-host.missing-fixture" } as never);
		const synthetic = { ...live, of: (k: string) => (k === "provider" ? agents : live.of(k)) };
		expect(run(() => {}, synthetic as never)).toEqual([
			"agent.missing-fixture has no basic journey fixture",
			"code-host.missing-fixture has no basic journey fixture",
		]);
	});

	it("refuses a registered code host that takes the no-host sentinel's id", () => {
		const live = own();
		const members = new Map(live.of("provider"));
		members.set("code-host.none", { ...members.get("code-host.github"), id: "code-host.none" } as never);
		const synthetic = { ...live, of: (k: string) => (k === "provider" ? members : live.of(k)) };
		expect(run(() => {}, synthetic as never)).toEqual(["code-host.none is a member, so it cannot be the no-host fixture"]);
	});

	it("requires the none host to carry prPath null and a real host to carry a path", () => {
		expect(run((f) => (f.codeHosts.none = { prPath: "pull/1" }))).toEqual(["codeHosts.none must have prPath null"]);
		expect(run((f) => (f.codeHosts.github = { prPath: null }))).toEqual(["codeHosts.github has no prPath"]);
	});

	it("names the field of an invalid shape", () => {
		expect(run((f) => ((f.agents.codex as Record<string, unknown>).loadSession = "yes"))).toEqual([
			`${FILE} agents.codex.loadSession: Invalid input: expected boolean, received string`,
		]);
		expect(run((f) => ((f.agents.codex as Record<string, unknown>).modes = "x"))).toEqual([
			`${FILE} agents.codex.modes: Invalid input: expected array, received string`,
		]);
		expect(run((f) => delete (f.agents.codex as Record<string, unknown>).permission)).toEqual([
			`${FILE} agents.codex.permission: Invalid input: expected object, received undefined`,
		]);
	});

	it("refuses an option kind outside the ACP permission kinds", () => {
		expect(run((f) => (perm(f, "codex").options[0]!.kind = "nope"))).toEqual([
			`${FILE} agents.codex.permission.options.0.kind: Invalid option: expected one of "allow_once"|"allow_always"|"reject_once"|"reject_always"`,
		]);
	});

	it("refuses an answer id that is not an offered option of the matching kind", () => {
		expect(run((f) => (perm(f, "codex").once = "missing-id"))).toEqual([
			'agent.codex answers once with "missing-id", which is not an offered allow_once option',
		]);
		expect(run((f) => (perm(f, "codex").always = "zzz"))).toEqual([
			'agent.codex answers always with "zzz", which is not an offered allow_always option',
		]);
		expect(run((f) => (perm(f, "codex").reject = "zzz"))).toEqual([
			'agent.codex answers reject with "zzz", which is not an offered reject_once or reject_always option',
		]);
		const p = (f: Fixture) => perm(f, "codex");
		expect(run((f) => (p(f).once = p(f).reject as string))).toEqual([
			`agent.codex answers once with "${perm(valid(), "codex").reject}", which is not an offered allow_once option`,
		]);
	});

	it("requires an Always allow answer only when the profile offers it", () => {
		expect(
			run((f) => {
				perm(f, "codex").always = null;
			}),
		).toEqual([
			"agent.codex offers allow_always but has no always answer",
		]);
		expect(
			run((f) => {
				const p = perm(f, "codex");
				p.always = null;
				p.options = p.options.filter((option) => option.kind !== "allow_always");
			}),
		).toEqual([]);
	});

	it("does not read the repository fixture for a copied or hand-made host", () => {
		const live = own();
		const copied = manifest.entries.provider.map((e) => ({ ...e, file: `src/copied/${e.file}` }));
		seam.text = "{}";
		try {
			const ctx = (entries: unknown) => ({ manifest: manifest as never, kind: "provider", entries: entries as never, live: live.of });
			expect(guardOf().check(ctx(copied))).toEqual([]);
			expect(guardOf().check(ctx([]))).toEqual([]);
		} finally {
			seam.text = null;
		}
	});

	it("throws on a fixture that is not JSON", () => {
		seam.text = "{not json";
		try {
			expect(() => guardOf().check({ manifest: manifest as never, kind: "provider", entries: manifest.entries.provider as never, live: own().of })).toThrow(SyntaxError);
		} finally {
			seam.text = null;
		}
	});
});
