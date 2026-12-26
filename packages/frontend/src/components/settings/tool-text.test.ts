// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SharedMcpServerView, SharedSource } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	agentsLine,
	copySource,
	DOTS,
	definitionLines,
	freeName,
	nameProblem,
	readTool,
	serverLine,
} from "./tool-text";

describe("readTool", () => {
	it.each([
		["https://mcp.linear.app/sse", "https://mcp.linear.app/sse", "linear"],
		["http://api.example.com", "http://api.example.com", "example"],
		["localhost:8080/mcp", "http://localhost:8080/mcp", "localhost"],
		["mcp.example.com/path", "https://mcp.example.com/path", "example"],
	])("reads %s as the address %s named %s", (line, url, name) => {
		expect(readTool(line)).toEqual({
			kind: "address",
			url,
			name,
			removed: [],
		});
	});

	it("takes the sign-in part, query and fragment off an address and names each", () => {
		expect(readTool("https://me:pw@mcp.example.com/v1?key=1#top")).toEqual({
			kind: "address",
			url: "https://mcp.example.com/v1",
			name: "example",
			removed: ["sign-in", "query", "fragment"],
		});
	});

	it.each([
		["server.exe", "server.exe", [], "server"],
		["npx -y @scope/server-files", "npx", ["-y", "@scope/server-files"], "files"],
		["uvx mcp-server-fetch", "uvx", ["mcp-server-fetch"], "fetch"],
		[
			"docker run -i --rm -e TOKEN ghcr.io/acme/notes-mcp:latest",
			"docker",
			["run", "-i", "--rm", "-e", "TOKEN", "ghcr.io/acme/notes-mcp:latest"],
			"notes",
		],
		["node /srv/wiki/index.js", "node", ["/srv/wiki/index.js"], "wiki"],
	])("reads %s as a command", (line, command, args, name) => {
		expect(readTool(line)).toEqual({ kind: "command", command, args, name });
	});

	it.each([
		["ftp://example.com", "Use an address that starts with https."],
		["https://mcp.example.com/a b", "This address isn't complete."],
		["https://", "This address isn't complete."],
	])("refuses %s: %s", (line, problem) => {
		expect(readTool(line)).toEqual({ kind: "problem", problem });
	});

	it("reads nothing from an empty line", () => {
		expect(readTool("   ")).toBeNull();
	});
});

describe("a server's name", () => {
	it("gives the next free name after the taken ones", () => {
		expect([
			freeName("docs", []),
			freeName("docs", ["docs"]),
			freeName("docs", ["docs", "docs-2"]),
		]).toEqual(["docs", "docs-2", "docs-3"]);
	});

	it("keeps a numbered name within 40 characters", () => {
		const long = "a".repeat(40);
		expect(freeName(long, [long])).toBe(`${"a".repeat(38)}-2`);
	});

	it.each([
		["Docs", "Lowercase letters, digits and -, up to 40."],
		["a".repeat(41), "Lowercase letters, digits and -, up to 40."],
		["docs", "You already have docs."],
		["wiki", null],
	])("says what is wrong with %s", (name, problem) => {
		expect(nameProblem(name, ["docs"])).toBe(problem);
	});
});

describe("a row's words", () => {
	const view = (over: Partial<SharedMcpServerView>): SharedMcpServerView => ({
		name: "docs",
		transport: "stdio",
		command: "/usr/bin/node",
		argCount: 2,
		host: null,
		valueNames: [],
		missingValues: [],
		recipients: [],
		changedInSource: false,
		fromAgent: null,
		fromSource: null,
		...over,
	});

	it.each([
		[view({}), "node, 2 arguments"],
		[view({ argCount: 1 }), "node, 1 argument"],
		[view({ argCount: 0 }), "node"],
		[
			view({ transport: "http", command: null, host: "mcp.example.com" }),
			"mcp.example.com",
		],
	])("says what the server is", (server, line) => {
		expect(serverLine(server)).toBe(line);
	});

	const a = { id: "a", label: "A" };
	const b = { id: "b", label: "B" };
	const c = { id: "c", label: "C" };
	it.each([
		[[], [a, b], "No agents"],
		[["b"], [a, b], "B"],
		[["a"], [a], "A"],
		[["a", "b"], [a, b], "All agents"],
		[["a", "b"], [a, b, c], "2 agents"],
	])("says %j of the installed agents as %s", (recipients, agents, line) => {
		expect(agentsLine(recipients, agents, (id) => id.toUpperCase())).toBe(line);
	});

	const source = (agent: string, path: string, key: string): SharedSource => ({
		agent,
		path,
		key,
	});
	const sources = [
		source("codex", "~/a", "Docs"),
		source("codex", "~/b", "Docs"),
		source("codex", "~/b", "wiki"),
	];

	it("finds the recorded entry by agent, path and key", () => {
		expect(
			copySource(sources, {
				name: "docs",
				fromAgent: "codex",
				fromSource: source("codex", "~/b", "Docs"),
			}),
		).toBe(sources[1]);
	});

	it("finds no entry once the recorded one is gone", () => {
		expect(
			copySource(sources, {
				name: "docs",
				fromAgent: "codex",
				fromSource: source("codex", "~/gone", "Docs"),
			}),
		).toBeUndefined();
	});

	it("matches the agent's entry of the same name when none is recorded", () => {
		expect(
			copySource(sources, {
				name: "wiki",
				fromAgent: "codex",
				fromSource: null,
			}),
		).toBe(sources[2]);
	});
});

describe("definitionLines", () => {
	it("shows a command as typed, with env values and secret arguments as dots and a spaced argument quoted", () => {
		expect(
			definitionLines({
				type: "stdio",
				command: "/usr/bin/node",
				args: ["server.js", "two words", "", { value: "ARG_1" }],
				env: ["TOKEN"],
			}),
		).toEqual([
			`TOKEN=${DOTS}`,
			`/usr/bin/node server.js "two words" "" ${DOTS}`,
		]);
	});

	it("shows an address with its query and header values as dots", () => {
		expect(
			definitionLines({
				type: "http",
				url: "https://mcp.example.com/v1",
				query: ["key", "team"],
				headers: ["Authorization"],
			}),
		).toEqual([
			`https://mcp.example.com/v1?key=${DOTS}&team=${DOTS}`,
			`Authorization: ${DOTS}`,
		]);
	});
});
