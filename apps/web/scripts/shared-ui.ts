// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// One component per job (GUIDELINES rule 26): raw elements that have a shared component are
// counted per file in shared-ui.ratchet.tsv, and a count may only fall. `--write` stores
// today's counts, for a fall or a use that moved to another file; `--base <ref>` replaces origin/main.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "scripts/shared-ui.ts";
const STORE = "shared-ui.ratchet.tsv";
const HEADER =
	"# file\trule\tcount (only lowered; a rise is fixed in the code)";

/** The stored counts: one sorted `file<TAB>kind<TAB>count` line each, so parallel fixes don't collide. */
export function parseStore(text: string): {
	facts: Map<string, number>;
	problems: string[];
} {
	const facts = new Map<string, number>();
	const problems: string[] = [];
	const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith("#"));
	for (const line of lines) {
		const [file, kind, count, ...rest] = line.split("\t");
		const n = Number(count);
		if (!file || !kind || rest.length || !Number.isInteger(n) || n <= 0) {
			problems.push(`${STORE}: not "file<TAB>kind<TAB>count>0": ${line}`);
			continue;
		}
		const key = `${file}\t${kind}`;
		if (facts.has(key)) problems.push(`${STORE} lists ${file} ${kind} twice`);
		facts.set(key, n);
	}
	const sorted = [...lines].sort();
	if (lines.some((l, i) => l !== sorted[i]))
		problems.push(`${STORE} lines are not sorted`);
	return { facts, problems };
}

const formatStore = (rows: ReadonlyMap<string, number>) =>
	`${[HEADER, ...[...rows].map(([k, n]) => `${k}\t${n}`).sort()].join("\n")}\n`;

/** What is counted, and what to use instead. */
export const KINDS = {
	"raw-button": {
		use: "Use <Button> from components/ui/button, kit/ActionButton for a registered action, or shared/Press for a row or chip with its own look.",
	},
	"raw-key": { use: "Use <Keys> from components/shared/Hint." },
	"raw-input": {
		use: "Use components/ui/input, ui/textarea, ui/checkbox or ui/radio-group.",
	},
	"raw-alert": {
		use: "Use shared/MutationError for a failed write, <Problem> from shared/State for a failed read, or settings/Field's error.",
	},
	"raw-pre": {
		use: "Use the views in run/step-views (OutputView, CommandView), or a kit/Block with its spec in a *.blocks.ts.",
	},
	"raw-tooltip": { use: "Use shared/Hint, never the DOM title." },
	"raw-spin": { use: "Use shared/Ring, or shared/RingTick." },
} as const;
type Kind = keyof typeof KINDS;

/** One line per real exception: a file that may draw the raw element, and why. */
const EXCEPTIONS: readonly [file: string, kind: Kind, reason: string][] = [
	["src/components/shared/Hint.tsx", "raw-key", "draws <Keys>"],
	["src/components/shared/HintTip.tsx", "raw-key", "is Hint's floating half"],
	["src/components/shared/MutationError.tsx", "raw-alert", "is the shared one"],
	["src/components/shared/State.tsx", "raw-alert", "draws <Problem>"],
	["src/components/settings/Field.tsx", "raw-alert", "draws a field's error"],
	["src/components/shared/Ring.tsx", "raw-spin", "is the spinner"],
	["src/components/shared/Press.tsx", "raw-button", "is the shared bare one"],
];

const TAGS: Readonly<Record<string, Kind>> = {
	button: "raw-button",
	kbd: "raw-key",
	input: "raw-input",
	textarea: "raw-input",
	pre: "raw-pre",
};
/** Input types with no shared control. */
const PLAIN_INPUTS = new Set(["file", "hidden"]);

/** The lines of each `file<TAB>kind`. */
export type Hits = ReadonlyMap<string, readonly number[]>;

/** The lines on which `file` draws each kind by hand. */
export function hitsIn(file: string, text: string): Map<Kind, number[]> {
	const hits = new Map<Kind, number[]>();
	const sf = ts.createSourceFile(
		file,
		text,
		ts.ScriptTarget.Latest,
		false,
		file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const add = (kind: Kind, n: ts.Node) => {
		if (EXCEPTIONS.some(([f, k]) => f === file && k === kind)) return;
		const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
		hits.set(kind, [...(hits.get(kind) ?? []), line]);
	};
	/** Whether any string inside `n` passes `test`. */
	const says = (n: ts.Node, test: (s: string) => boolean): boolean =>
		(ts.isStringLiteralLike(n) && test(n.text)) ||
		(ts.forEachChild(n, (c) => says(c, test)) ?? false);
	const element = (n: ts.JsxOpeningElement | ts.JsxSelfClosingElement) => {
		const tag = n.tagName.getText(sf);
		if (!/^[a-z]/.test(tag)) return;
		const attr = (name: string) =>
			n.attributes.properties.find(
				(a): a is ts.JsxAttribute =>
					ts.isJsxAttribute(a) && a.name.getText(sf) === name,
			);
		const type = attr("type")?.initializer;
		const plain =
			tag === "input" &&
			!!type &&
			ts.isStringLiteral(type) &&
			PLAIN_INPUTS.has(type.text);
		const kind = TAGS[tag];
		if (kind && !plain) add(kind, n);
		const role = attr("role");
		if (role && says(role, (s) => s === "alert")) add("raw-alert", role);
		const title = attr("title");
		if (title && tag !== "iframe") add("raw-tooltip", title);
	};
	const visit = (n: ts.Node) => {
		if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) element(n);
		if (
			(ts.isStringLiteralLike(n) || ts.isTemplateLiteralToken(n)) &&
			/\banimate-spin\b/.test(n.text)
		)
			add("raw-spin", n);
		ts.forEachChild(n, visit);
	};
	visit(sf);
	return hits;
}

/** `known`: the kinds main already counts; a kind it does not may bring its first rows. */
interface Base {
	readonly rows: ReadonlyMap<string, number>;
	readonly known: ReadonlySet<string>;
}

const totals = (rows: ReadonlyMap<string, number>) => {
	const out = new Map<string, number>();
	for (const [k, n] of rows) {
		const kind = k.split("\t")[1] ?? "";
		out.set(kind, (out.get(kind) ?? 0) + n);
	}
	return out;
};

/** What fails, and how many stored rows today's code is under. */
export function judge(i: {
	stored: ReadonlyMap<string, number>;
	actual: Hits;
	base: Base;
}): { errors: string[]; fell: number } {
	const errors: string[] = [];
	for (const [k, lines] of i.actual) {
		const was = i.stored.get(k) ?? 0;
		if (lines.length <= was) continue;
		const [file, kind] = k.split("\t");
		errors.push(
			`${file}: ${kind} rose from ${was} to ${lines.length} (line${lines.length > 1 ? "s" : ""} ${lines.join(", ")}). ${KINDS[kind as Kind].use}`,
		);
	}
	const before = totals(i.base.rows);
	for (const [kind, n] of totals(i.stored)) {
		const was = before.get(kind) ?? 0;
		if (n > was && i.base.known.has(kind))
			errors.push(
				`${STORE}: ${kind} rose from ${was} to ${n} in all, against main. A stored count only falls.`,
			);
	}
	const fell = [...i.stored].filter(
		([k, n]) => (i.actual.get(k)?.length ?? 0) < n,
	).length;
	return { errors, fell };
}

const gitIn =
	(cwd: string) =>
	(...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
const git = gitIn(ROOT);

/** Counts the app's own files under `root`; throws when it finds none, so a moved folder never passes. */
export function measure(root: string = ROOT): Hits {
	const out = new Map<string, number[]>();
	const files = gitIn(root)("ls-files", "-co", "--exclude-standard", "src")
		.split("\n")
		.filter(
			(f) =>
				/\.tsx?$/.test(f) &&
				!/\.(test|spec|gen)\.tsx?$/.test(f) &&
				!f.startsWith("src/components/ui/"),
		);
	if (!files.length) throw new Error(`No .ts or .tsx file under ${root}/src.`);
	for (const f of new Set(files)) {
		let text: string;
		try {
			text = readFileSync(join(root, f), "utf8");
		} catch (e) {
			// Deleted in the working tree and not staged yet: git still lists it.
			if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw e;
		}
		if (f.endsWith(".ts") && !text.includes("animate-spin")) continue;
		for (const [kind, lines] of hitsIn(f, text))
			out.set(`${f}\t${kind}`, lines);
	}
	return out;
}

/** The merge base's rows and kinds; throws when main cannot be read, so the check never passes unread. */
function baseOf(ref: string): Base {
	const at = git("merge-base", "HEAD", ref).trim();
	const has = git("ls-tree", "--name-only", at, STORE, SELF).split("\n");
	const show = (f: string) =>
		has.includes(f) ? git("show", `${at}:./${f}`) : "";
	const script = show(SELF);
	return {
		rows: parseStore(show(STORE)).facts,
		known: new Set(
			Object.keys(KINDS).filter((k) => script.includes(`"${k}": {`)),
		),
	};
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const { values: args } = parseArgs({
		options: {
			write: { type: "boolean", default: false },
			base: { type: "string", default: "origin/main" },
		},
	});
	const actual = measure();
	const store = join(ROOT, STORE);
	if (args.write)
		writeFileSync(
			store,
			formatStore(new Map([...actual].map(([k, l]) => [k, l.length]))),
		);
	const { facts: stored, problems } = parseStore(readFileSync(store, "utf8"));
	const { errors, fell } = judge({ stored, actual, base: baseOf(args.base) });
	const all = [...problems, ...errors];
	const write = "pnpm --filter @prismalens/frontend lint:shared --write";
	if (all.length) {
		console.error(all.join("\n"));
		console.error(`A use that only moved to another file: ${write}`);
		process.exitCode = 1;
	} else
		console.log(
			`shared ui: ${[...totals(stored)].map(([k, n]) => `${k} ${n}`).join(", ")}${fell ? `; ${fell} rows can be lowered: ${write}` : ""}`,
		);
}
