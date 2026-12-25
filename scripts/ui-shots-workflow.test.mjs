// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

function evaluateExpression(source, context) {
	const tokens = [];
	const pattern =
		/\s*(==|!=|&&|\|\||\(|\)|'[^']*'|"[^"]*"|github\.event_name|github\.ref|github\.sha)/y;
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
		if (token === "github.sha") return context.sha;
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
			result = result && right;
		}
		return result;
	}
	function or() {
		let result = and();
		while (tokens[index] === "||") {
			index++;
			const right = and();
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
	return result;
}

function evaluate(value, context) {
	if (typeof value === "boolean") return value;
	assert.equal(
		typeof value,
		"string",
		"cancel-in-progress must be a boolean or expression",
	);
	const match = /^\s*\$\{\{([\s\S]*?)\}\}\s*$/.exec(value);
	assert.ok(match, `Unsupported cancel-in-progress expression: ${value}`);
	const result = evaluateExpression(match[1], context);
	assert.equal(
		typeof result,
		"boolean",
		"cancel-in-progress expression must evaluate to a boolean",
	);
	return result;
}

function evaluateGroup(value, context) {
	assert.equal(typeof value, "string", "concurrency group must be a string");
	const result = value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, source) =>
		String(evaluateExpression(source, context)),
	);
	assert.ok(
		!result.includes("${{") && !result.includes("}}"),
		`Unsupported concurrency group syntax: ${value}`,
	);
	return result;
}

function checkWorkflow(workflow) {
	const group = workflow.concurrency?.group;
	const push = (sha) =>
		evaluateGroup(group, { event_name: "push", ref: "refs/heads/main", sha });
	const pull = (ref, sha) =>
		evaluateGroup(group, { event_name: "pull_request", ref, sha });
	assert.notEqual(
		push("aaa111"),
		push("bbb222"),
		"main pushes with different commits must use different concurrency groups",
	);
	assert.equal(
		pull("refs/pull/7/merge", "ccc333"),
		pull("refs/pull/7/merge", "ddd444"),
		"runs of the same pull request must share a concurrency group",
	);
	assert.notEqual(
		pull("refs/pull/7/merge", "ccc333"),
		pull("refs/pull/8/merge", "ccc333"),
		"different pull requests must use different concurrency groups",
	);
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
