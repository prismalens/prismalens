// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import routes from "@prismalens/wire/contract.min.json";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** The contract's writing procedures, e.g. `threads.rename`. */
const writes = new Set<string>();
(function collect(node: unknown, path: string[]) {
	if (typeof node !== "object" || node === null) return;
	const route = (
		node as { "~orpc"?: { route?: { method?: string; path?: string } } }
	)["~orpc"]?.route;
	if (route?.path) {
		if ((route.method ?? "POST") !== "GET") writes.add(path.join("."));
		return;
	}
	for (const [key, child] of Object.entries(node))
		collect(child, [...path, key]);
})(routes, []);

const MUTATION = new Set(["useMutation", "MutationObserver"]);
/** A reason, not a placeholder: at least three words. */
const isReason = (text: string) => text.trim().split(/\s+/).length >= 3;

/** What a file does that would leave a failed save unsaid. */
function unsaid(name: string, text: string): string[] {
	if (!/\b(orpc|client|fetch|hostFetch|QueryClient|useMutation|ownError)\b/.test(text)) return [];
	const file = ts.createSourceFile(
		name,
		text,
		ts.ScriptTarget.Latest,
		true,
		name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const out: string[] = [];
	const say = (node: ts.Node, what: string) =>
		out.push(
			`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`,
		);
	const plain = (node: ts.Node) => node.getText(file).replace(/[\s?]/g, "");
	// `const api = orpc.agents.managed`, so `api.install.call()` is still seen as that write.
	const alias = new Map<string, string>();
	const full = (called: string) => {
		const [head = "", ...rest] = called.split(".");
		return [alias.get(head) ?? head, ...rest].join(".");
	};
	const callee = (node: ts.Node) =>
		ts.isCallExpression(node) || ts.isNewExpression(node)
			? plain(node.expression)
			: "";
	/** TanStack's observer takes a client and options; the DOM's one of the same name takes a callback. */
	const observesSave = (node: ts.Node) =>
		callee(node) === "MutationObserver" &&
		(node as ts.NewExpression).arguments?.length === 2;
	/** Inside a mutation, a query's read, or a write that names where its failure shows. */
	const covered = (node: ts.Node): boolean => {
		for (let at = node.parent; at; at = at.parent) {
			if (MUTATION.has(callee(at)) || callee(at) === "ownError") return true;
			if (ts.isPropertyAssignment(at) && plain(at.name) === "queryFn")
				return true;
		}
		return false;
	};
	const reasoned = (node: ts.Node | undefined) => {
		if (node && ts.isStringLiteralLike(node) && !isReason(node.text))
			say(node, "ownError gives no reason");
	};
	const visit = (node: ts.Node) => {
		if (
			ts.isVariableDeclaration(node) &&
			node.initializer &&
			ts.isPropertyAccessExpression(node.initializer) &&
			/^(orpc|client)(\.\w+)+$/.test(plain(node.initializer))
		)
			alias.set(plain(node.name), plain(node.initializer));
		if (
			ts.isVariableDeclaration(node) &&
			node.initializer &&
			callee(node.initializer) === "useMutation" &&
			!/\bownError\b/.test(node.initializer.getText(file)) &&
			new RegExp(`\\b${plain(node.name)}\\.error\\b`).test(text)
		)
			say(node, "shows its own error and a toast too");
		if (
			(callee(node) === "useMutation" || observesSave(node)) &&
			!/\b(ownError|mutationKey|mutationOptions|saves)\b/.test(node.getText(file))
		)
			say(node, "a save with no name, so no retry clears its failure");
		if (ts.isPropertyAssignment(node) && plain(node.name) === "ownError")
			reasoned(node.initializer);
		const called = callee(node);
		if (called === "ownError") {
			const [why] = (node as ts.CallExpression).arguments ?? [];
			if (!why || !ts.isStringLiteralLike(why))
				say(node, "ownError gives no reason");
			else reasoned(why);
		}
		if (called === "QueryClient" && !plain(node).includes("mutationCache:saveErrors()"))
			say(node, "a query client without saveErrors()");
		if (called) {
			const path = full(called);
			const procedure = /^(?:orpc\.(.+)\.call|client\.(.+))$/.exec(path);
			const id = procedure?.[1] ?? procedure?.[2];
			const raw =
				/(^|\.)(fetch|hostFetch)$/.test(path) &&
				/method:"(POST|PUT|PATCH|DELETE)"/.test(plain(node));
			if (((id && writes.has(id)) || raw) && !covered(node))
				say(node, `${id ?? "fetch"} outside a mutation`);
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return out;
}

const SRC = join(import.meta.dirname, "..");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
	.map((f) => f.replaceAll("\\", "/"))
	.filter(
		(f) =>
			/\.tsx?$/.test(f) &&
			!/\.(test|stories)\.|\.d\.ts$|^test\/|routeTree\.gen/.test(f),
	);

describe("every write the frontend makes", () => {
	it("is told when it fails, or names where its failure shows", () => {
		expect(
			sources.flatMap((f) => unsaid(f, readFileSync(join(SRC, f), "utf8"))),
		).toEqual([]);
	});
});

describe("the check itself", () => {
	it.each([
		["orpc.threads.rename.call({})", "threads.rename outside a mutation"],
		["client.threads.rename({})", "threads.rename outside a mutation"],
		[
			"const api = orpc.threads; api.rename.call({})",
			"threads.rename outside a mutation",
		],
		[
			"const save = useMutation({ mutationKey: [] }); show(save.error)",
			"shows its own error and a toast too",
		],
		[
			"useMutation({ mutationFn: () => orpc.threads.rename.call({}) })",
			"a save with no name, so no retry clears its failure",
		],
		[
			"new MutationObserver(c, { mutationFn: () => client.threads.rename({}) })",
			"a save with no name, so no retry clears its failure",
		],
		['fetch("/api/x", { method: "PUT" })', "fetch outside a mutation"],
		['hostFetch(at, "/api/x", { method: "PUT" })', "fetch outside a mutation"],
		["new QueryClient()", "a query client without saveErrors()"],
		[
			"new QueryClient({ mutationCache: new MutationCache() })",
			"a query client without saveErrors()",
		],
		['useMutation({ meta: { ownError: "" } })', "ownError gives no reason"],
		[
			'ownError("quiet", client.threads.rename({}))',
			"ownError gives no reason",
		],
	])("names %s", (code, what) => {
		expect(unsaid("a.ts", code)).toEqual([`a.ts:1 ${what}`]);
	});

	it.each([
		'useMutation({ mutationKey: ["a"], mutationFn: () => orpc.threads.rename.call({}) })',
		"new MutationObserver(c, { mutationKey: [], mutationFn: () => client.threads.rename({}) })",
		"new MutationObserver(redraw); client.close()",
		'ownError("The line under it", client.threads.rename({}))',
		"new QueryClient({ mutationCache: saveErrors() })",
		"orpc.threads.list.call({})",
		'fetch("/api/instance")',
	])("passes %s", (code) => {
		expect(unsaid("a.ts", code)).toEqual([]);
	});
});
