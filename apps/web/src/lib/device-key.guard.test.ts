// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Where `text` calls the browser's own fetch in a way that may write: `hostFetch` sends the key. */
function keyless(name: string, text: string): string[] {
	if (!/\bfetch\(/.test(text)) return [];
	const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
	const out: string[] = [];
	const reads = (options: ts.Expression | undefined) =>
		!options ||
		(ts.isObjectLiteralExpression(options) &&
			options.properties.every(
				(p) => p.name !== undefined && p.name.getText(file) !== "method",
			));
	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			/^((window|globalThis|self)\.)?fetch$/.test(
				node.expression.getText(file),
			) &&
			!reads(node.arguments[1])
		)
			out.push(
				`${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
			);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return out;
}

const SRC = join(import.meta.dirname, "..");

describe("a request that may write", () => {
	it("goes through hostFetch everywhere but in hostFetch itself", () => {
		const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
			.map((f) => f.replaceAll("\\", "/"))
			.filter(
				(f) =>
					/\.tsx?$/.test(f) &&
					!/\.(test|stories)\.|\.d\.ts$|^test\//.test(f) &&
					f !== "lib/device-key.ts",
			)
			.flatMap((f) => keyless(f, readFileSync(join(SRC, f), "utf8")));
		expect(found).toEqual([]);
	});

	it.each([
		'fetch("/api/x", { method: "PUT" })',
		'window.fetch("/api/x", { ...init })',
		'fetch("/api/x", init)',
	])("is named when it is %s", (code) => {
		expect(keyless("a.ts", code)).toEqual(["a.ts:1"]);
	});

	it.each([
		'fetch("/api/instance")',
		'fetch("/", { cache: "no-store" })',
		'hostFetch("/api/x", { method: "PUT" })',
	])("is not %s", (code) => {
		expect(keyless("a.ts", code)).toEqual([]);
	});
});
