// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * X9a (spec-git-actions Ã‚Â§3, Ã‚Â§5): the app does the git work, once.
 *  1. An action that the app runs declares `executor: "app"` and never puts a message in the composer.
 *  2. Button and agent tool share one server operation, and only git-host-write.ts writes to the host.
 *  3. GitActionsService finds sign-ins through the credential service, with no sign-in path of its own.
 * Deferred 2b controls (Restore branch, Compare, Resolve conflicts, Send again, Mark ready, and the
 * Fix/Ask agent actions) are left out: they are not in APP_ACTIONS and declare no executor yet.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const ts = createRequire(
	join(ROOT, "packages/@prismalens/registry/package.json"),
)("typescript");

const THREADS = "packages/api/src/modules/threads";
const WRITER = `${THREADS}/git-host-write.ts`;
const SERVICE = `${THREADS}/git-actions.service.ts`;

/** The controls that must be done by the app, not asked of the agent. */
const APP_ACTIONS = [
	"details.push",
	"details.createPr",
	"details.branchAndPush",
	"details.commit",
	"details.createBranch",
];

const parse = (file, text) =>
	ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const walk = (node, fn) => {
	fn(node);
	ts.forEachChild(node, (c) => walk(c, fn));
};
const SKIP = /(\.(test|spec)\.|__fixtures__|\/e2e\/|\.d\.m?ts$|node_modules)/;

function sourceFiles(dir, pattern) {
	const listed = execFileSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", dir],
		{ cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 },
	);
	return [...new Set(listed.split("\0"))].filter(
		(f) => f && pattern.test(f) && !SKIP.test(f) && existsSync(join(ROOT, f)),
	);
}

const propName = (p) =>
	p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
		? p.name.text
		: undefined;

/** Each `defineAction({...})` in a file: its id, its executor literal and its run function. */
export function actionsIn(file, text) {
	const found = [];
	walk(parse(file, text), (n) => {
		if (
			!ts.isCallExpression(n) ||
			!ts.isIdentifier(n.expression) ||
			n.expression.text !== "defineAction" ||
			!n.arguments[0] ||
			!ts.isObjectLiteralExpression(n.arguments[0])
		)
			return;
		const def = { file, id: undefined, executor: undefined, run: undefined };
		for (const p of n.arguments[0].properties) {
			if (!ts.isPropertyAssignment(p)) continue;
			const name = propName(p);
			if (name === "id" && ts.isStringLiteralLike(p.initializer))
				def.id = p.initializer.text;
			if (name === "executor" && ts.isStringLiteralLike(p.initializer))
				def.executor = p.initializer.text;
			if (name === "run") def.run = p.initializer;
		}
		found.push(def);
	});
	return found;
}

/** Names in a `run` that put a message in the composer: `ask`, `composeÃ¢â‚¬Â¦`, however the context is reached. */
export function composerUses(run) {
	const hits = [];
	if (run)
		walk(run, (n) => {
			if (ts.isIdentifier(n) && /^(ask|compose\w*)$/.test(n.text))
				hits.push(n.text);
		});
	return hits;
}

const frontendActions = () =>
	sourceFiles("packages/frontend/src", /\.actions\.tsx?$/).flatMap((f) =>
		actionsIn(f, read(f)),
	);

test("ActionDef declares an optional executor of exactly app | agent", () => {
	const src = parse(
		"actions.ts",
		read("packages/frontend/src/components/kit/actions.ts"),
	);
	let member;
	walk(src, (n) => {
		if (ts.isInterfaceDeclaration(n) && n.name.text === "ActionDef")
			member = n.members.find((m) => m.name?.getText() === "executor");
	});
	assert.ok(member, "ActionDef has no `executor` member");
	assert.ok(member.questionToken, "executor must be optional");
	const kinds = ts.isUnionTypeNode(member.type)
		? member.type.types
		: [member.type];
	assert.deepEqual(kinds.map((t) => t.literal?.text).sort(), ["agent", "app"]);
});

test("details.push, createPr, branchAndPush, commit and createBranch are declared and run by the app", () => {
	const byId = new Map(frontendActions().map((a) => [a.id, a]));
	const wrong = APP_ACTIONS.filter(
		(id) => byId.get(id)?.executor !== "app",
	).map((id) =>
		byId.has(id)
			? `${id}: executor is ${byId.get(id).executor ?? "undeclared"}, not "app"`
			: `${id}: no defineAction declares it`,
	);
	assert.deepEqual(wrong, []);
});

test("an action whose executor is app never composes or asks the agent", () => {
	const all = frontendActions();
	const apps = all.filter((a) => a.executor === "app");
	assert.ok(
		apps.length >= APP_ACTIONS.length,
		`only ${apps.length} app actions found, the scan is not seeing them`,
	);
	const bad = apps.flatMap((a) =>
		composerUses(a.run).map((u) => `${a.id} (${a.file}) calls ${u}`),
	);
	assert.deepEqual(bad, []);
});

test("every named app action also sends nothing to the composer, whatever it declares", () => {
	const bad = frontendActions()
		.filter((a) => APP_ACTIONS.includes(a.id))
		.flatMap((a) =>
			composerUses(a.run).map((u) => `${a.id} (${a.file}) calls ${u}`),
		);
	assert.deepEqual(bad, []);
});

test("the action scanner reads executor and composer calls (fixture)", () => {
	const [a] = actionsIn(
		"x.actions.ts",
		`export const a = defineAction({ id: "x.y", executor: "app", run: (c) => c.ask("hi") });`,
	);
	assert.equal(a.id, "x.y");
	assert.equal(a.executor, "app");
	assert.deepEqual(composerUses(a.run), ["ask"]);
	const [b] = actionsIn(
		"x.actions.ts",
		`export const b = defineAction({ id: "x.z", run: ({ composeDraft }) => composeDraft() });`,
	);
	assert.deepEqual(composerUses(b.run), ["composeDraft", "composeDraft"]);
});

// One operation ---------------------------------------------------------------

for (const [file, entry] of [
	["threads.controller.ts", "gitAction"],
	["thread-watches.service.ts", "createPr"],
]) {
	test(file + " delegates " + entry + " to GitActionsService.execute", () => {
		const src = parse(file, read(THREADS + "/" + file));
		const calls = [];
		walk(src, (n) => {
			if (
				!(ts.isMethodDeclaration(n) || ts.isPropertyAssignment(n)) ||
				n.name.getText() !== entry
			)
				return;
			walk(n, (c) => {
				if (
					ts.isCallExpression(c) &&
					c.expression.getText() === "this.gitActions.execute"
				)
					calls.push(c.expression.getText());
			});
		});
		assert.deepEqual(calls, ["this.gitActions.execute"]);
	});
}

/** Static text of a string or template literal, with each `${Ã¢â‚¬Â¦}` as `{}`. */
const staticText = (n) =>
	ts.isStringLiteralLike(n)
		? n.text
		: ts.isTemplateExpression(n)
			? n.head.text + n.templateSpans.map((s) => `{}${s.literal.text}`).join("")
			: undefined;

const WRITE_METHOD = /^(POST|PUT|PATCH)$/;
// Open or merge a change request: POST Ã¢â‚¬Â¦/pulls, Ã¢â‚¬Â¦/merge_requests, Ã¢â‚¬Â¦/pulls/{n}/merge, Ã¢â‚¬Â¦/merge_requests/{n}/merge.
// A reply (Ã¢â‚¬Â¦/comments, Ã¢â‚¬Â¦/notes) is another operation and is not matched.
const HOST_WRITE_PATH = /(^|\/)(pulls|merge_requests)(\/\{\})?(\/merge)?$/;

// Cheap text prefilter: a file that names none of these cannot hold a write the scanner flags.
const HOST_WRITE_LITERAL = /\b(POST|PUT|PATCH|push|git push|pr|mr)\b/;

/** What in a file creates or merges a change request, or pushes with git, as `line: what`. */
export function hostWrites(file, text) {
	const src = parse(file, text);
	const hits = [];
	const at = (n, what) =>
		hits.push(
			`${file}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${what}`,
		);
	walk(src, (n) => {
		if (ts.isCallExpression(n)) {
			const args = n.arguments;
			const method = args.some(
				(a) =>
					(ts.isStringLiteralLike(a) && WRITE_METHOD.test(a.text)) ||
					(ts.isObjectLiteralExpression(a) &&
						a.properties.some(
							(p) =>
								ts.isPropertyAssignment(p) &&
								propName(p) === "method" &&
								ts.isStringLiteralLike(p.initializer) &&
								WRITE_METHOD.test(p.initializer.text),
						)),
			);
			if (method)
				for (const a of args) {
					const t = staticText(a);
					if (t !== undefined && HOST_WRITE_PATH.test(t.split("?")[0]))
						at(n, `${t} written to the host`);
				}
		}
		if (ts.isArrayLiteralExpression(n)) {
			const words = n.elements.map((e) =>
				ts.isStringLiteralLike(e) ? e.text : undefined,
			);
			if (words.includes("push") && ts.isCallExpression(n.parent))
				at(n, "git push");
			words.forEach((w, i) => {
				if (
					(w === "pr" || w === "mr") &&
					/^(create|merge)$/.test(words[i + 1] ?? "")
				)
					at(n, `${w} ${words[i + 1]} through a host CLI`);
			});
		}
		// A command string handed to a call; a string shown to a person is not a push.
		if (
			ts.isStringLiteralLike(n) &&
			ts.isCallExpression(n.parent) &&
			/\bgit push\b/.test(n.text)
		)
			at(n, "git push");
	});
	return hits;
}

test("only git-host-write.ts creates or merges a change request or pushes", () => {
	assert.ok(existsSync(join(ROOT, WRITER)), `${WRITER} does not exist`);
	const stray = sourceFiles("packages", /\.(m?[jt]sx?)$/)
		.filter((f) => /\/src\//.test(f) && f !== WRITER)
		.map((f) => [f, read(f)])
		.filter(([, text]) => HOST_WRITE_LITERAL.test(text))
		.flatMap(([f, text]) => hostWrites(f, text));
	assert.deepEqual(stray, []);
	assert.notDeepEqual(
		hostWrites(WRITER, read(WRITER)),
		[],
		"git-host-write.ts writes nothing, so the guard has nothing to protect",
	);
});

test("the write scanner flags a create, a merge and a push, and passes a reply (fixture)", () => {
	const flagged = hostWrites(
		"f.ts",
		[
			'req("POST", `repos/${repo}/pulls`, {});',
			'req("PUT", `repos/${repo}/pulls/${n}/merge`, {});',
			'fetch(url, { method: "POST" }); req("POST", `projects/${p}/merge_requests`);',
			'git(["push", "-u", "origin", b], cwd);',
			'run(["pr", "create", "--fill"]);',
		].join("\n"),
	);
	assert.equal(flagged.length, 5);
	assert.equal(
		hostWrites("f.ts", 'exec("git push origin HEAD");').length,
		1,
		"a git push command string passed to a call is a push",
	);
	assert.deepEqual(
		hostWrites(
			"f.ts",
			'const m = { text: "commit and push with: git push origin HEAD" };',
		),
		[],
		"a git push string shown to a person is not a push",
	);
	assert.deepEqual(
		hostWrites(
			"f.ts",
			'req("POST", `projects/${p}/merge_requests/${i}/discussions/${d}/notes`); req("GET", `repos/${r}/pulls/${n}`);',
		),
		[],
	);
});

// Exhaust first ---------------------------------------------------------------

/** The body of a class method, by class and method name. */
function methodBody(src, cls, method) {
	let body;
	walk(src, (n) => {
		if (ts.isClassDeclaration(n) && n.name?.text === cls)
			for (const m of n.members)
				if (ts.isMethodDeclaration(m) && m.name.getText() === method) body = m;
	});
	return body;
}

function assertAccessFirst(code) {
	const src = parse(SERVICE, code);
	const execute = methodBody(src, "GitActionsService", "execute");
	assert.ok(execute, "GitActionsService has no execute method");
	const calls = [];
	walk(execute, (n) => {
		if (ts.isCallExpression(n))
			calls.push({ text: n.expression.getText(), pos: n.getStart() });
	});
	const check = calls.find((c) =>
		/^this\.\w*credential\w*\.checkAccess$/i.test(c.text),
	);
	assert.ok(check, "execute never calls this.<credentials>.checkAccess");
	const write = calls.find(
		(c) =>
			/^this\.\w*(write|host)\w*\./i.test(c.text) ||
			/^(publishRepository|pushHead|openRequest)$/.test(c.text),
	);
	assert.ok(write, "no host write found");
	assert.ok(check.pos < write.pos, `${write.text} runs before checkAccess`);
}
test("GitActionsService.execute checks access through the credential service before it writes", () => {
	assertAccessFirst(read(SERVICE));
	assert.throws(
		() =>
			assertAccessFirst(
				"class GitActionsService { execute(){ pushHead(); this.credentials.checkAccess(); }}",
			),
		/pushHead runs before/,
	);
});

test("the service and the writer read no token and run no sign-in of their own", () => {
	const own = [];
	for (const f of [SERVICE, WRITER]) {
		assert.ok(existsSync(join(ROOT, f)), `${f} does not exist`);
		walk(parse(f, read(f)), (n) => {
			if (ts.isPropertyAccessExpression(n) && /^process\.env/.test(n.getText()))
				own.push(`${f}: reads ${n.getText()}`);
			if (
				ts.isStringLiteralLike(n) &&
				/^(GH_TOKEN|GITHUB_TOKEN|GITLAB_TOKEN|TWG_BBC_TOKEN)$/.test(n.text)
			)
				own.push(`${f}: names ${n.text}`);
			if (
				ts.isArrayLiteralExpression(n) &&
				n.elements.some((e) => ts.isStringLiteralLike(e) && e.text === "auth")
			)
				own.push(`${f}: runs a CLI auth command`);
		});
	}
	assert.deepEqual(own, []);
});
