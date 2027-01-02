// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// How far the restructuring (Effect services on the backend, one ui/ folder on the UI) has come, as numbers.
// Temporary: delete this script and its test when the restructuring closes.
//
//   node scripts/conversion-scoreboard.mjs [git-ref] [--table]
//   git show origin/main:scripts/conversion-scoreboard.mjs | node - origin/main
//
// Files are read from git at the ref, never from the working tree.
import { execFileSync } from "node:child_process";

const SYSTEM_DIRS = ["packages/system/", "packages/@prismalens/system/"];
const STRICT_FOLDER_FILES = [
	"strict-folders.json",
	"scripts/strict-folders.json",
	"tools/lint/strict-folders.json",
];
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const PRODUCT_ROOT =
	/^(?:apps\/[^/]+\/src|apps\/runtime\/bin|packages\/[^/]+\/src|packages\/@prismalens\/[^/]+\/src)\//;
const TEST_PATH =
	/(?:^|\/)(?:__tests__|__fixtures__|fixtures|test|tests|e2e)\/|\.(?:test|spec)\.|(?:^|\/)test-setup\./;
const GENERATED =
	/(?:^|\/)(?:node_modules|generated|dist)\/|\.gen\.|\.d\.[cm]?ts$/;
const CONFIG_MODULE = /\/config\/|\.config\.[cm]?[jt]s$/;
const OS_NAME = "is(?:Win(?:dows|32)?|Mac(?:OS)?|Darwin|Linux|Posix)";
const OS_SOURCE = String.raw`(?:process\.platform|\bos\.(?:platform|type)\(\))`;
const importOf = (spec) =>
	new RegExp(
		String.raw`(?:^[ \t]*(?:import|export)(?!\s+type\b)(?:[^;'"]*?\bfrom)?|(?<!\btypeof\s+)\bimport\s*\((?!\s*["'][^"'\n]*["']\s*\)\s*\.(?!(?:then|catch|finally)\b))|\brequire\s*\()\s*["'](?:${spec})["']`,
		"gm",
	);

/** Every count's pattern, with what it matches. Correct a count here. */
const PATTERNS = {
	osCheck: {
		about: "process.platform, os.platform(), os.type()",
		re: new RegExp(OS_SOURCE, "g"),
	},
	osHelper: {
		about:
			"an isWindows-style name defined from an OS check; its uses count too",
		re: new RegExp(
			String.raw`\b(?:const|let|function)\s+(${OS_NAME})\b[^;\n]*?(?:\{\s*return\s[^;\n]*?)?${OS_SOURCE}`,
			"g",
		),
	},
	directEnv: {
		about: "process.env reads (not assignments or deletes)",
		re: /(?<!\bdelete\s+)\bprocess\.env\b(?!(?:\.\w+|\[[^\]\n]*\])?\s*=(?!=))/g,
	},
	directTime: {
		about: "Date.now(), new Date(), setTimeout, setInterval",
		re: /\bDate\.now\(|\bnew Date\(\s*\)|(?<![.\w$])(?:globalThis\.)?set(?:Timeout|Interval)\s*\(/g,
	},
	directFsAndProcess: {
		about: "imports of fs, child_process, cross-spawn, execa",
		re: importOf(
			`(?:node:)?(?:fs|fs/promises|child_process)|cross-spawn|execa`,
		),
	},
	prismaCall: {
		about:
			"Prisma query methods and raw queries on prisma/tx/db, or $transaction",
		re: /\b(?:prisma|tx|db)\s*\??\.\s*\w+\s*\??\.\s*(?:findMany|findUnique(?:OrThrow)?|findFirst(?:OrThrow)?|create(?:Many(?:AndReturn)?)?|update(?:Many(?:AndReturn)?)?|upsert|delete(?:Many)?|count|aggregate|groupBy)\s*\(|\.\$(?:queryRaw|executeRaw)(?:Unsafe)?\b|\.\$transaction\s*\(/g,
	},
	transaction: {
		about: "$transaction call sites",
		re: /\.\$transaction\s*\(/g,
	},
	effectImport: {
		about: "imports from effect or @effect/*",
		re: importOf(`effect(?:/[^"']*)?|@effect/[^"']*`),
	},
	radixImport: {
		about: "imports of radix-ui or @radix-ui/*",
		re: importOf(`radix-ui(?:/[^"']*)?|@radix-ui/[^"']*`),
	},
	uiSdkImport: {
		about: "imports of @ui-sdk/*",
		re: importOf(`@ui-sdk/[^"']*`),
	},
	dataHook: {
		about:
			"TanStack data hooks, plus every use* export of apps/web/src/lib/api/hooks",
		names: [
			"useQuery",
			"useQueries",
			"useMutation",
			"useSuspenseQuery",
			"useInfiniteQuery",
		],
	},
	apiHookExport: {
		about: "the app's own api hooks",
		re: /^export\s+(?:async\s+)?(?:function|const)\s+(use[A-Z]\w*)/gm,
	},
	ownModuleMock: {
		about: "vi.mock of a relative path or app alias (@/, ~/, #)",
		re: /\bvi\.mock\(\s*(?:import\(\s*)?["'`](?:\.|@\/|~\/|#)/g,
	},
	testCase: {
		about: "it( and test( calls, including .each, .skip, .only",
		re: /(?<![.\w$])(?:it|test)(?:\.(?:only|skip|each|skipIf|runIf|fails?|fixme|concurrent|sequential|todo|for))*(?:\s*[(`]|(?<=\.(?:each|for))\s*<)/g,
	},
	featureScenario: {
		about: "Scenario lines in .feature journeys",
		re: /^\s*Scenario(?: Outline)?:/gm,
	},
};
const SUPPRESSIONS = {
	"@ts-ignore": { in: "comments", re: /@ts-ignore\b/g },
	"@ts-expect-error": { in: "comments", re: /@ts-expect-error\b/g },
	"biome-ignore": { in: "comments", re: /\bbiome-ignore(?:-all|-start)?\b/g },
	"eslint-disable": { in: "comments", re: /\beslint-disable\b/g },
	"@effect-diagnostics off": {
		in: "comments",
		re: /@effect-diagnostics(?:-next-line)?\b[^\n]*:off\b/g,
	},
	"as any": { in: "bare", re: /\bas\s+any\b/g },
};
const LONG_FUNCTION_LINES = 200;

const git = (args, input) =>
	execFileSync("git", args, { input, maxBuffer: 1024 * 1024 * 1024 });

/**
 * Splits source into `code` (comments blanked), `bare` (comments, strings and regexes blanked)
 * and `comments` (only comments). All keep their line breaks.
 */
function lex(source) {
	const code = source.split("");
	const bare = source.split("");
	const comments = source.replace(/[^\n]/g, " ").split("");
	const blank = (target, from, to) => {
		for (let i = from; i < to; i++) if (target[i] !== "\n") target[i] = " ";
	};
	const templates = [];
	let depth = 0;
	let last = "";
	let i = 0;
	const template = (from) => {
		let j = from;
		while (j < source.length && source[j] !== "`") {
			if (source[j] === "$" && source[j + 1] === "{") {
				blank(bare, from, j);
				templates.push(depth);
				depth++;
				last = "{";
				return j + 2;
			}
			j += source[j] === "\\" ? 2 : 1;
		}
		blank(bare, from, j);
		last = "a";
		return j + 1;
	};
	while (i < source.length) {
		const c = source[i];
		const next = source[i + 1];
		if (c === "/" && (next === "/" || next === "*")) {
			const found = source.indexOf(next === "/" ? "\n" : "*/", i + 2);
			const end = found < 0 ? source.length : found + (next === "/" ? 0 : 2);
			for (let j = i; j < end; j++) comments[j] = source[j];
			blank(code, i, end);
			blank(bare, i, end);
			i = end;
		} else if (c === '"' || c === "'") {
			let j = i + 1;
			while (j < source.length && source[j] !== c && source[j] !== "\n")
				j += source[j] === "\\" ? 2 : 1;
			blank(bare, i + 1, j);
			last = "a";
			i = j + 1;
		} else if (c === "`") {
			i = template(i + 1);
		} else if (c === "/" && /^$|[(,=:[!&|?{};+\-*%^~]|^return$/.test(last)) {
			let j = i + 1;
			let inClass = false;
			while (j < source.length && source[j] !== "\n") {
				if (source[j] === "\\") j++;
				else if (source[j] === "[") inClass = true;
				else if (source[j] === "]") inClass = false;
				else if (source[j] === "/" && !inClass) break;
				j++;
			}
			blank(bare, i + 1, j);
			last = "a";
			i = j + 1;
		} else if (/[\w$]/.test(c)) {
			let j = i + 1;
			while (j < source.length && /[\w$]/.test(source[j])) j++;
			last = source.slice(i, j) === "return" ? "return" : "a";
			i = j;
		} else {
			if (c === "{") depth++;
			if (c === "}") {
				depth--;
				if (templates.at(-1) === depth) {
					templates.pop();
					i = template(i + 1);
					continue;
				}
			}
			if (!/\s/.test(c)) last = c;
			i++;
		}
	}
	return {
		code: code.join(""),
		bare: bare.join(""),
		comments: comments.join(""),
	};
}

/** Whether the `{` at `at` opens a function body: after `=>`, or after a parameter list. */
function opensFunction(bare, at) {
	const head = bare.slice(Math.max(0, at - 400), at).trimEnd();
	if (head.endsWith("=>")) return true;
	const signature = head.match(/\)(?:\s*:\s*[^;={}()]+)?$/);
	if (!signature) return false;
	let open = at - 400 > 0 ? at - 400 + signature.index : signature.index;
	for (let level = 0; open >= 0; open--) {
		if (bare[open] === ")") level++;
		else if (bare[open] === "(" && --level === 0) break;
	}
	const word = bare.slice(Math.max(0, open - 20), open).match(/(\w+)\s*$/)?.[1];
	return !["if", "for", "while", "switch", "catch", "await"].includes(word);
}

function longFunctionCount(bare) {
	const stack = [];
	let line = 0;
	let found = 0;
	for (let i = 0; i < bare.length; i++) {
		if (bare[i] === "\n") line++;
		else if (bare[i] === "{") stack.push({ line, fn: opensFunction(bare, i) });
		else if (bare[i] === "}") {
			const open = stack.pop();
			if (open?.fn && line - open.line + 1 > LONG_FUNCTION_LINES) found++;
		}
	}
	return found;
}

const matches = (text, re) => text.match(re)?.length ?? 0;

/** Hits per file as a total and the ten files with the most. */
function tally(files, hitsIn) {
	const hits = files
		.map((file) => ({ file: file.path, hits: hitsIn(file) }))
		.filter((entry) => entry.hits > 0)
		.sort((a, b) => b.hits - a.hits || (a.file < b.file ? -1 : 1));
	return {
		count: hits.reduce((sum, entry) => sum + entry.hits, 0),
		files: hits.length,
		top: hits.slice(0, 10),
	};
}
/** The same, where the count is the number of files. */
function fileTally(files, hitsIn) {
	const { files: count, top } = tally(files, hitsIn);
	return { count, top };
}
const plain = (files, hitsIn) => {
	const { count, top } = tally(files, hitsIn);
	return { count, top };
};

function readTree(ref) {
	const entries = git(["ls-tree", "-r", "-z", "--full-tree", ref])
		.toString("utf8")
		.split("\0")
		.filter(Boolean)
		.map((row) => {
			const tab = row.indexOf("\t");
			const [mode, type, oid] = row.slice(0, tab).split(" ");
			return { mode, type, oid, path: row.slice(tab + 1) };
		})
		.filter((e) => e.type === "blob" && e.mode !== "120000");
	const wanted = entries.filter(
		(e) =>
			!GENERATED.test(e.path) &&
			(STRICT_FOLDER_FILES.includes(e.path) ||
				(/^(?:apps|packages|scripts)\//.test(e.path) &&
					(CODE.test(e.path) || e.path.endsWith(".feature")))),
	);
	const out = git(
		["cat-file", "--batch"],
		wanted.map((e) => `${e.oid}\n`).join(""),
	);
	let at = 0;
	return wanted.map((e) => {
		const end = out.indexOf(10, at);
		const size = Number(out.toString("utf8", at, end).split(" ")[2]);
		const source = out.toString("utf8", end + 1, end + 1 + size);
		at = end + size + 2;
		return { path: e.path, source, ...lex(source) };
	});
}

function testTier(path) {
	if (path.endsWith(".feature") || /^apps\/web\/e2e\/.*\.spec\./.test(path))
		return "journeys";
	if (/^apps\/runtime\/test\/journeys\/.*\.spec\./.test(path))
		return "journeys";
	if (/^scripts\/journeys\/.*\.test\./.test(path)) return "journeys";
	if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)) return null;
	if (path.startsWith("apps/runtime/test/scenarios/")) return "scenarios";
	if (path.startsWith("apps/web/"))
		return path.startsWith("apps/web/e2e/") ? null : "uiUnit";
	if (!/^(?:apps|packages)\//.test(path)) return null;
	return /\.int\.spec\./.test(path) ? "backendIntegration" : "backendSmall";
}

function scoreboard(ref = "HEAD") {
	const commit = git(["rev-parse", "--verify", `${ref}^{commit}`])
		.toString()
		.trim();
	const date = git(["show", "-s", "--format=%cI", commit]).toString().trim();
	const all = readTree(commit);
	const product = all.filter(
		(f) =>
			PRODUCT_ROOT.test(f.path) && CODE.test(f.path) && !TEST_PATH.test(f.path),
	);
	const backend = product.filter((f) => !f.path.startsWith("apps/web/"));
	const web = product.filter((f) => f.path.startsWith("apps/web/src/"));
	const tests = all.filter(
		(f) =>
			/^(?:apps|packages)\//.test(f.path) &&
			CODE.test(f.path) &&
			TEST_PATH.test(f.path),
	);
	const inSystem = (f) => SYSTEM_DIRS.some((dir) => f.path.startsWith(dir));
	const outsideSystem = (files) => files.filter((f) => !inSystem(f));

	const helpers = new Set(
		product.flatMap((f) =>
			[...f.code.matchAll(PATTERNS.osHelper.re)].map((m) => m[1]),
		),
	);
	const helperUse = helpers.size
		? new RegExp(
				String.raw`(?<!\b(?:const|let|function)\s+)\b(?:${[...helpers].join("|")})\b`,
				"g",
			)
		: null;
	const osHits = (f) => {
		const body = f.code.replace(
			/^\s*(?:import|export)\s*\{[^}]*\}[^\n]*/gm,
			"",
		);
		const bareImport =
			/\{[^}]*\bplatform\b[^}]*\}\s*from\s*["'](?:node:)?os["']/;
		return (
			matches(f.bare, PATTERNS.osCheck.re) +
			(bareImport.test(f.code)
				? matches(f.bare, /(?<![.\w$])platform\(\)/g)
				: 0) +
			(helperUse ? matches(body, helperUse) : 0)
		);
	};

	const apiHooks = web
		.filter((f) => f.path.startsWith("apps/web/src/lib/api/hooks/"))
		.flatMap((f) =>
			[...f.code.matchAll(PATTERNS.apiHookExport.re)].map((m) => m[1]),
		);
	const hookCall = new RegExp(
		String.raw`(?<![.\w$])(?<!\bfunction\s+)(?:${[...new Set([...PATTERNS.dataHook.names, ...apiHooks])].join("|")})\s*(?:<[^()]*>)?\(`,
		"g",
	);

	const split = (re) => {
		const ui = (f) => f.path.startsWith("apps/web/src/components/ui/");
		const hits = (f) => matches(f.code, re);
		return {
			insideUi: fileTally(web.filter(ui), hits),
			outsideUi: fileTally(
				web.filter((f) => !ui(f)),
				hits,
			),
		};
	};

	const suppressions = (files) =>
		Object.fromEntries(
			Object.entries(SUPPRESSIONS).map(([name, p]) => [
				name,
				plain(files, (f) => matches(f[p.in], p.re)),
			]),
		);

	const tiers = Object.fromEntries(
		[
			"backendSmall",
			"backendIntegration",
			"scenarios",
			"uiUnit",
			"journeys",
		].map((tier) => {
			const { count, files, top } = tally(
				all.filter((f) => testTier(f.path) === tier),
				(f) =>
					f.path.endsWith(".feature")
						? matches(f.source, PATTERNS.featureScenario.re)
						: matches(f.bare, PATTERNS.testCase.re),
			);
			return [tier, { files, cases: count, top }];
		}),
	);

	const strictFile = all.find((f) => STRICT_FOLDER_FILES.includes(f.path));
	const strict = strictFile && JSON.parse(strictFile.source);

	return {
		commit,
		date,
		osChecksOutsideSystem: {
			...plain(outsideSystem(product), osHits),
			...(product.some(inSystem)
				? {}
				: { note: "No system package yet: every OS check is counted." }),
		},
		directEnv: {
			...plain(
				product.filter((f) => !CONFIG_MODULE.test(f.path)),
				(f) => matches(f.bare, PATTERNS.directEnv.re),
			),
			note: "Config modules: any config/ folder and *.config.* files.",
		},
		directTime: plain(backend, (f) => matches(f.bare, PATTERNS.directTime.re)),
		directFsAndProcess: plain(outsideSystem(backend), (f) =>
			matches(f.code, PATTERNS.directFsAndProcess.re),
		),
		prismaOutsideStores: {
			...fileTally(
				backend.filter(
					(f) =>
						!f.path.startsWith("apps/runtime/src/store/") &&
						!f.path.endsWith(".store.ts"),
				),
				(f) => matches(f.bare, PATTERNS.prismaCall.re),
			),
			transactionSites: plain(backend, (f) =>
				matches(f.bare, PATTERNS.transaction.re),
			),
			note: "count is files; transactionSites covers all backend product code, stores included.",
		},
		effectFiles: {
			...fileTally(backend, (f) => matches(f.code, PATTERNS.effectImport.re)),
			backendFiles: backend.length,
		},
		radixImports: split(PATTERNS.radixImport.re),
		uiSdkImports: split(PATTERNS.uiSdkImport.re),
		componentsFetchingData: fileTally(
			web.filter((f) => f.path.startsWith("apps/web/src/components/")),
			(f) => matches(f.bare, hookCall),
		),
		ownModuleMocks: {
			backend: plain(
				tests.filter((f) => !f.path.startsWith("apps/web/")),
				(f) => matches(f.code, PATTERNS.ownModuleMock.re),
			),
			ui: plain(
				tests.filter((f) => f.path.startsWith("apps/web/")),
				(f) => matches(f.code, PATTERNS.ownModuleMock.re),
			),
		},
		suppressions: {
			product: suppressions(product),
			tests: suppressions(tests),
		},
		strictFolders: strictFile
			? {
					file: strictFile.path,
					folders: Array.isArray(strict) ? strict : strict.folders,
				}
			: {
					file: null,
					folders: null,
					note: `No list of strict folders on this ref (looked for ${STRICT_FOLDER_FILES.join(", ")}).`,
				},
		tests: {
			...tiers,
			note: "Backend small is every backend *.spec.ts and *.test.ts that is not *.int.spec.ts or a scenario. Tests of repo tooling are not counted.",
		},
		longFunctions: {
			...plain(backend, (f) => longFunctionCount(f.bare)),
			note: `Brace depth: a block after => or a parameter list, over ${LONG_FUNCTION_LINES} lines from its { to its }. A function whose return type contains braces is missed.`,
		},
	};
}

/** One row per number. */
function rows(board) {
	const out = [];
	const walk = (name, value) => {
		if (typeof value === "number") out.push([name, String(value)]);
		else if (name === "strictFolders.folders")
			out.push([name, value?.join(", ") ?? "null"]);
		else if (value && typeof value === "object" && !Array.isArray(value)) {
			for (const [key, inner] of Object.entries(value)) {
				if (["top", "note", "file"].includes(key)) continue;
				if (key === "count") walk(name, inner);
				else walk(name ? `${name}.${key}` : key, inner);
			}
		}
	};
	const { commit, date, ...counts } = board;
	walk("", counts);
	return out;
}

function table(board) {
	const body = rows(board).map(([name, value]) => `| ${name} | ${value} |`);
	return [
		`commit ${board.commit} (${board.date})`,
		"",
		"| count | value |",
		"| --- | ---: |",
		...body,
	].join("\n");
}

const script = process.argv[1]?.endsWith("conversion-scoreboard.mjs");
const args = process.argv.slice(script ? 2 : 1);
const board = scoreboard(args.find((a) => !a.startsWith("-")) ?? "HEAD");
process.stdout.write(
	`${args.includes("--table") ? table(board) : JSON.stringify(board, null, "\t")}\n`,
);
