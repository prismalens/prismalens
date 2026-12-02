// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The ratchet: one sorted TSV, one `file<TAB>rule<TAB>count` fact per line, so
 * parallel fixes don't collide. A count may only fall, and a stale line fails
 * until it is lowered; a rise is fixed in the code.
 */

export type Facts = ReadonlyMap<string, number>;

const key = (file: string, rule: string) => `${file}\t${rule}`;

export const HEADER =
	"# file\trule\tcount (only lowered; a rise is fixed in the code)";

/** `*.test.*`, `*.spec.*` (`*.int.spec.*` included) and anything under an `e2e/` folder. */
export const isTestFile = (file: string) =>
	/(^|\/)e2e\//.test(file) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file);

/** Whether a `file<TAB>rule` fact is outside the ratchet: a test file's T rules, suppressions and casts. */
export function exempt(k: string): boolean {
	const [file = "", rule = ""] = k.split("\t");
	return (
		(/^T\d+$/.test(rule) || TEXT_RULES.some((t) => t.rule === rule)) &&
		isTestFile(file)
	);
}

/** The facts the ratchet holds: all but a test file's exempt rules. */
export const held = (facts: Facts): [string, number][] =>
	Array.from(facts).filter(([k]) => !exempt(k));

export function parseTsv(text: string): {
	facts: Map<string, number>;
	problems: string[];
} {
	const facts = new Map<string, number>();
	const problems: string[] = [];
	const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith("#"));
	lines.forEach((line, i) => {
		const [file, rule, count, ...rest] = line.split("\t");
		const n = Number(count);
		if (!file || !rule || rest.length || !Number.isInteger(n) || n <= 0) {
			problems.push(
				`ratchet line ${i + 1} is not "file<TAB>rule<TAB>count>0": ${line}`,
			);
			return;
		}
		const k = key(file, rule);
		if (facts.has(k)) problems.push(`ratchet lists ${file} ${rule} twice`);
		facts.set(k, n);
	});
	const sorted = [...lines].sort();
	if (lines.some((l, i) => l !== sorted[i]))
		problems.push("ratchet lines are not sorted");
	return { facts, problems };
}

export function formatTsv(facts: Facts): string {
	const lines = held(facts)
		.filter(([, n]) => n > 0)
		.map(([k, n]) => `${k}\t${n}`)
		.sort();
	return `${[HEADER, ...lines].join("\n")}\n`;
}

/** Adds one hit of `rule` in `file`. */
export function bump(
	facts: Map<string, number>,
	file: string,
	rule: string,
	by = 1,
) {
	const k = key(file, rule);
	facts.set(k, (facts.get(k) ?? 0) + by);
}

/** Text patterns counted per file, beside the lint rules. */
export const TEXT_RULES: readonly {
	readonly rule: string;
	readonly pattern: RegExp;
}[] = [
	{ rule: "biome-ignore", pattern: /biome-ignore/g },
	{ rule: "as-never", pattern: /\bas never\b/g },
];

export function countText(
	facts: Map<string, number>,
	file: string,
	text: string,
) {
	for (const { rule, pattern } of TEXT_RULES) {
		const n = text.match(pattern)?.length ?? 0;
		if (n) bump(facts, file, rule, n);
	}
}

/** The kernel's own size, counted from the manifest: each kind or closed set adds guards, lint and generated code (#1101). */
export const KERNEL = "kernel";
export const KERNEL_FIX =
	"The registry kernel grows only with the operator's approval: undo the new one (reuse an existing kind, object kind or closed set, or a plain union), or ask the operator";

export function kernelFacts(
	manifest: {
		readonly kinds: Readonly<Record<string, unknown>>;
		readonly closed?: Readonly<Record<string, unknown>>;
		readonly objects?: readonly unknown[];
	},
	facts: Map<string, number>,
) {
	bump(facts, KERNEL, "kinds", Object.keys(manifest.kinds).length);
	bump(facts, KERNEL, "closed-sets", Object.keys(manifest.closed ?? {}).length);
	bump(facts, KERNEL, "object-kinds", manifest.objects?.length ?? 0);
}

/** Every rise and every stale line, each with its fix. */
export function compare(
	listed: Facts,
	actual: Facts,
	fixes: ReadonlyMap<string, string> = new Map(),
): string[] {
	const out: string[] = [];
	for (const [k, n] of held(actual)) {
		const was = listed.get(k) ?? 0;
		if (n > was) {
			const [file, rule] = k.split("\t");
			out.push(
				`${file}: ${rule} rose from ${was} to ${n}. ${file === KERNEL ? KERNEL_FIX : (fixes.get(rule ?? "") ?? (TEXT_RULES.some((t) => t.rule === rule) ? "Fix the cause instead of suppressing or casting it" : "Fix the new hit as its lint message says"))}.`,
			);
		}
	}
	for (const [k, was] of held(listed)) {
		const n = actual.get(k) ?? 0;
		if (n < was) {
			const [file, rule] = k.split("\t");
			out.push(
				`${file}: ${rule} fell from ${was} to ${n}. Lower the ratchet: run \`pnpm registry ratchet --write\` and commit it.`,
			);
		}
	}
	return out;
}

/** The lint rules' hits from Biome's JSON report: plugin messages that start `[L<n>]` or `[T<n>]`. */
export function lintFacts(
	report: {
		diagnostics: readonly {
			category?: string;
			message?: string;
			location?: { path?: string };
		}[];
	},
	toFile: (path: string) => string,
	facts: Map<string, number>,
) {
	for (const d of report.diagnostics) {
		const rule =
			d.category === "plugin"
				? d.message?.match(/^\[([LT]\d+)\]/)?.[1]
				: undefined;
		if (rule && d.location?.path) bump(facts, toFile(d.location.path), rule);
	}
}
