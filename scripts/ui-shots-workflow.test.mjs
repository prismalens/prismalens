// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

function evaluate(value, context) {
	if (typeof value === "boolean") return value;
	assert.equal(
		typeof value,
		"string",
		"cancel-in-progress must be a boolean or expression",
	);
	const match = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(value);
	assert.ok(match, `Unsupported cancel-in-progress expression: ${value}`);
	const source = match[1];
	const tokens = [];
	const pattern =
		/\s*(==|!=|&&|\|\||\(|\)|'[^']*'|"[^"]*"|github\.event_name|github\.ref)/y;
	let position = 0;
	while (position < source.length) {
		if (!source.slice(position).trim()) break;
		pattern.lastIndex = position;
		const token = pattern.exec(source);
		assert.ok(
			token,
			`Unsupported expression syntax near: ${source.slice(position)}`,
		);
		tokens.push(token[1]);
		position = pattern.lastIndex;
	}
	let index = 0;
	function atom() {
		const token = tokens[index++];
		if (token === "(") {
			const result = or();
			assert.equal(tokens[index++], ")", "Expected closing parenthesis");
			return result;
		}
		if (token === "github.event_name") return context.event_name;
		if (token === "github.ref") return context.ref;
		if (token?.startsWith("'") || token?.startsWith('"'))
			return token.slice(1, -1);
		assert.fail(`Unsupported expression token: ${token}`);
	}
	function comparison() {
		let result = atom();
		if (tokens[index] === "==" || tokens[index] === "!=") {
			const operator = tokens[index++];
			const right = atom();
			result = operator === "==" ? result === right : result !== right;
		}
		return result;
	}
	function and() {
		let result = comparison();
		while (tokens[index] === "&&") {
			index++;
			const right = comparison();
			assert.equal(typeof result, "boolean", "&& requires boolean operands");
			assert.equal(typeof right, "boolean", "&& requires boolean operands");
			result = result && right;
		}
		return result;
	}
	function or() {
		let result = and();
		while (tokens[index] === "||") {
			index++;
			const right = and();
			assert.equal(typeof result, "boolean", "|| requires boolean operands");
			assert.equal(typeof right, "boolean", "|| requires boolean operands");
			result = result || right;
		}
		return result;
	}
	const result = or();
	assert.equal(
		index,
		tokens.length,
		`Unsupported expression token: ${tokens[index]}`,
	);
	assert.equal(
		typeof result,
		"boolean",
		"cancel-in-progress expression must evaluate to a boolean",
	);
	return result;
}

function checkWorkflow(workflow) {
	const value = workflow.concurrency?.["cancel-in-progress"];
	assert.equal(
		evaluate(value, { event_name: "push", ref: "refs/heads/main" }),
		false,
		"push to main",
	);
	assert.equal(
		evaluate(value, { event_name: "pull_request", ref: "refs/pull/123/merge" }),
		true,
		"pull request",
	);
}

test("UI shots preserves main pushes and cancels superseded pull requests", () => {
	const path = new URL("../.github/workflows/ui-shots.yml", import.meta.url);
	checkWorkflow(parse(readFileSync(path, "utf8")));
});
