// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { guard, stringsIn } from "../../registry/index.ts";
import {
	type EntryPointDef,
	FAMILIES,
	isSecret,
	type ProviderDef,
} from "../descriptor.ts";

const MEMBER = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const providers = (live: ReadonlyMap<string, unknown>) =>
	Array.from(live.values()) as ProviderDef[];

const JOURNEYS = "scripts/fakes/basic-journeys.json";
/** The code-host fixture for a project with no host; never a registry member. */
const NO_HOST = "none";
const KIND = z.enum([
	"allow_once",
	"allow_always",
	"reject_once",
	"reject_always",
]);
const MODE = z
	.object({ id: z.string().min(1), name: z.string().min(1) })
	.strict();
const VERSION = z
	.string()
	.regex(/^\d+\.\d+\.\d+/)
	.nullable();
const PROFILE = z
	.object({
		version: z
			.object({
				binary: VERSION,
				companion: VERSION,
				source: z.string().min(1),
			})
			.strict(),
		loadSession: z.boolean(),
		loadSessionSource: z.string().min(1),
		modeVia: z.enum(["modes", "config", "none"]),
		modes: z.array(MODE),
		currentMode: z.string().nullable(),
		supervisedMode: z.string().nullable(),
		modesSource: z.string().min(1),
		permission: z
			.object({
				dialect: z.string().min(1),
				verified: z.enum(["source", "synthetic"]),
				source: z.string().url().nullable(),
				note: z.string().optional(),
				options: z.array(
					z
						.object({
							optionId: z.string().min(1),
							name: z.string().min(1),
							kind: KIND,
						})
						.strict(),
				),
				once: z.string(),
				always: z.string().nullable(),
				reject: z.string(),
			})
			.strict(),
	})
	.strict();
const JOURNEY_FILE = z
	.object({
		about: z.string(),
		agents: z.record(z.string(), PROFILE),
		codeHosts: z.record(
			z.string(),
			z.object({ prPath: z.string().min(1).nullable() }).strict(),
		),
	})
	.strict();

/** What is wrong inside one agent profile: each answer an offered option of the right kind, modes that agree. */
function profileProblems(id: string, p: z.infer<typeof PROFILE>): string[] {
	const out: string[] = [];
	const offered = (
		optionId: string | null,
		kinds: readonly string[],
		what: string,
	) => {
		const o = p.permission.options.find((x) => x.optionId === optionId);
		if (optionId !== null && !kinds.includes(o?.kind ?? ""))
			out.push(
				`agent.${id} answers ${what} with "${optionId}", which is not an offered ${kinds.join(" or ")} option`,
			);
	};
	offered(p.permission.once, ["allow_once"], "once");
	offered(p.permission.always, ["allow_always"], "always");
	offered(p.permission.reject, ["reject_once", "reject_always"], "reject");
	if (
		p.permission.always === null &&
		p.permission.options.some((option) => option.kind === "allow_always")
	)
		out.push(`agent.${id} offers allow_always but has no always answer`);
	if ((p.permission.verified === "source") !== (p.permission.source !== null))
		out.push(
			`agent.${id} permission is "${p.permission.verified}" but its source is ${p.permission.source ?? "null"}`,
		);
	const ids = p.modes.map((m) => m.id);
	if ((p.modeVia === "none") !== (ids.length === 0))
		out.push(`agent.${id} modes are "${p.modeVia}" with ${ids.length} modes`);
	for (const [field, mode] of [
		["currentMode", p.currentMode],
		["supervisedMode", p.supervisedMode],
	] as const)
		if (mode !== null && !ids.includes(mode))
			out.push(`agent.${id} ${field} "${mode}" is not one of its modes`);
	if ((p.currentMode === null) !== (ids.length === 0))
		out.push(
			`agent.${id} currentMode is ${p.currentMode ?? "null"} with ${ids.length} modes`,
		);
	return out;
}

/**
 * The workspace root, when this kind is the workspace's provider host and `entries` are its own
 * files. Kind tests run these guards over hand-made or copied hosts, which hold no fixtures.
 */
function journeyRoot(entries: readonly { file: string }[]): string | null {
	const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
	for (let dir = pkg; dir !== dirname(dir); dir = dirname(dir)) {
		const ws = join(dir, "registry.workspace.json");
		if (!existsSync(ws)) continue;
		const host = (
			JSON.parse(readFileSync(ws, "utf8")) as { ids?: { host?: string } }
		).ids?.host;
		const own = host !== undefined && resolve(dir, dirname(host)) === pkg;
		return own &&
			entries.length > 0 &&
			entries.every((e) => existsSync(join(pkg, e.file)))
			? dir
			: null;
	}
	return null;
}

/** Every agent and code host has exactly one basic-journey fixture, and code hosts also the no-host one. */
export const journeyFixtures = guard(
	"basic-journey-fixtures",
	`Give each agent and code-host member one entry in ${JOURNEYS}, keep "${NO_HOST}" under codeHosts, and drop entries for removed members.`,
	(c) => {
		const root = journeyRoot(c.entries);
		if (!root) return [];
		const path = join(root, JOURNEYS);
		if (!existsSync(path)) return [`${JOURNEYS} is missing`];
		const parsed = JOURNEY_FILE.safeParse(
			JSON.parse(readFileSync(path, "utf8")),
		);
		if (!parsed.success)
			return parsed.error.issues.map(
				(i) => `${JOURNEYS} ${i.path.join(".") || "(root)"}: ${i.message}`,
			);
		const members = (family: string) =>
			providers(c.live("provider"))
				.filter((p) => p.family === family)
				.map((p) => p.id.slice(family.length + 1));
		const sets = [
			{
				family: "agent",
				members: members("agent"),
				fixtures: Object.keys(parsed.data.agents),
			},
			{
				family: "code-host",
				members: [...members("code-host"), NO_HOST],
				fixtures: Object.keys(parsed.data.codeHosts),
			},
		];
		return [
			...(members("code-host").includes(NO_HOST)
				? [
						`code-host.${NO_HOST} is a member, so it cannot be the no-host fixture`,
					]
				: []),
			...(parsed.data.codeHosts[NO_HOST]?.prPath
				? [`codeHosts.${NO_HOST} must have prPath null`]
				: []),
			...Object.entries(parsed.data.codeHosts)
				.filter(([id, h]) => id !== NO_HOST && h.prPath === null)
				.map(([id]) => `codeHosts.${id} has no prPath`),
			...sets.flatMap(({ family, members, fixtures }) => [
				...members
					.filter((id) => !fixtures.includes(id))
					.map((id) => `${family}.${id} has no basic journey fixture`),
				...fixtures
					.filter((id) => !members.includes(id))
					.map(
						(id) =>
							`${family}.${id} has a basic journey fixture but no registry entry`,
					),
			]),
			...Object.entries(parsed.data.agents).flatMap(([id, p]) =>
				profileProblems(id, p),
			),
		];
	},
);

/** `<family>.<member>`: the family is a known one and matches the entry's `family`. */
export const idInFamily = guard(
	"id-in-family",
	"Name it <family>.<member> with a lower-case member, e.g. code-host.gitea.",
	(c) =>
		providers(c.live("provider")).flatMap((p) => {
			const [family, ...rest] = p.id.split(".");
			const member = rest.join(".");
			if (!(FAMILIES as readonly string[]).includes(p.family))
				return [
					`provider "${p.id}" names family "${p.family}", which is not one of ${FAMILIES.join(", ")}`,
				];
			if (family !== p.family || !MEMBER.test(member))
				return [`provider "${p.id}" is not "${p.family}.<member>"`];
			return [];
		}),
);

/** `order` is the only sort key, so two members of a family never share one. */
export const orderUnique = guard(
	"order-unique",
	"Give each member of a family its own order; new members take the family's highest plus 10.",
	(c) => {
		const seen = new Map<string, string>();
		return providers(c.live("provider")).flatMap((p) => {
			const key = `${p.family}:${p.order}`;
			const other = seen.get(key);
			if (!other) seen.set(key, p.id);
			return other
				? [`provider "${p.id}" and "${other}" share order ${p.order}`]
				: [];
		});
	},
);

/** Each member offers every required entry point of its family, or names a skip; none offers another family's. */
export const entryPointsDeclared = guard(
	"entry-point-required",
	'Add the entry point to the provider\'s entryPoints, or a skip { case: "entry-point:<id>", reason } saying why it cannot be offered there.',
	(c) => {
		const points = Array.from(c.live("entryPoint").values()) as EntryPointDef[];
		return providers(c.live("provider")).flatMap((p) => {
			const skipped = new Set((p.skips ?? []).map((s) => s.case));
			const out: string[] = [];
			for (const e of points) {
				if (e.family !== p.family) {
					if (p.entryPoints.includes(e.id))
						out.push(
							`provider "${p.id}" lists entry point "${e.id}", which belongs to family ${e.family}`,
						);
					continue;
				}
				if (
					e.required &&
					!p.entryPoints.includes(e.id) &&
					!skipped.has(`entry-point:${e.id}`)
				)
					out.push(`${p.id} misses ${e.id}`);
			}
			return out;
		});
	},
);

/** True when a JSON Schema marks any field secret. */
const marksSecret = (s: z.ZodType): boolean =>
	JSON.stringify(z.toJSONSchema(s, { unrepresentable: "any" })).includes(
		'"secret":true',
	);

/** Secrets live only in auth scheme fields, each built with `secret()`, because redaction reads only those. */
export const secretsMarked = guard(
	"secret-fields",
	"Declare a credential with secret() directly in an auth scheme's fields; keep config free of secrets.",
	(c) =>
		providers(c.live("provider")).flatMap((p) => {
			const out: string[] = [];
			if (p.config && marksSecret(p.config))
				out.push(`provider "${p.id}" config declares a secret field`);
			for (const s of p.auth?.schemes ?? [])
				for (const [name, f] of Object.entries(s.fields))
					if (marksSecret(f) && !isSecret(f))
						out.push(
							`provider "${p.id}" scheme ${s.id} field ${name} is marked secret but not built with secret() (wrapped or nested)`,
						);
			return out;
		}),
);

/** An entry point's family is a known one, and its screen is a component file. */
export const entryPointShape = guard(
	"entry-point-shape",
	"Give the entry point a family from the closed list and a screen path ending in .tsx.",
	(c) =>
		(Array.from(c.live("entryPoint").values()) as EntryPointDef[]).flatMap(
			(e) => [
				...((FAMILIES as readonly string[]).includes(e.family)
					? []
					: [`entry point "${e.id}" names unknown family "${e.family}"`]),
				...(e.screen.endsWith(".tsx")
					? []
					: [`entry point "${e.id}" screen "${e.screen}" is not a .tsx file`]),
			],
		),
);

/** Ids a provider's `aliases` keep alive never collide with a live id. */
export const aliasesFree = guard(
	"aliases",
	"Drop the alias, or rename the provider that now holds that id.",
	(c) => {
		const ids = new Set(c.entries.map((e) => e.id));
		return c.entries.flatMap((e) =>
			stringsIn(e.fields.aliases)
				.filter((a) => ids.has(a))
				.map((a) => `provider "${e.id}" aliases "${a}", which is a live id`),
		);
	},
);
