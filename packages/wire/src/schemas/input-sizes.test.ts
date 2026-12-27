// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a person types is saved whole: only an empty or impossible value is refused. */
import { describe, expect, it } from "vitest";
import { ToolClientLimitsSchema } from "../contracts/tool-clients.js";
import {
	ApproveSharedServerInputSchema,
	SharedMcpDefSchema,
	UpdateSharedSetInputSchema,
} from "./agent-setup.js";
import { BrowserNavigateInputSchema, BrowserOpenInputSchema } from "./browser.js";
import { ProjectScriptInputSchema } from "./repository.js";
import { OsCommandsSchema, RetentionSchema } from "./run-workspace.js";
import { UpdateHarnessSettingsSchema } from "./settings.js";
import { runnableCommand } from "./terminal-values.js";
import { ModelPriceSchema } from "./usage.js";

const many = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));
const long = "x".repeat(40_000);

describe("input sizes", () => {
	it("an app's grant names 501 projects", () => {
		const projects = many(501, (i) => `p${i}`);
		expect(ToolClientLimitsSchema.parse({ scope: "view", level: "auto", projects }).projects).toEqual(projects);
	});

	it("a project script keeps its whole name and command, and Run in terminal takes it", () => {
		const script = { name: "n".repeat(200), command: long, windows: long };
		expect(ProjectScriptInputSchema.parse(script)).toEqual(script);
		expect(runnableCommand(long)).toBe(true);
		expect(OsCommandsSchema.parse({ posix: long })).toEqual({ posix: long });
	});

	it("a shared stdio server takes 65 long arguments and 33 variables", () => {
		const def = { type: "stdio" as const, command: `/${long}`, args: many(65, () => long), env: many(33, (i) => `V${i}`) };
		expect(SharedMcpDefSchema.parse(def)).toEqual(def);
	});

	it("a shared http server takes a long address, 17 query names and 33 headers", () => {
		const def = {
			type: "http" as const,
			url: `https://example.test/${"a".repeat(4_000)}`,
			query: many(17, (i) => `Q${i}`),
			headers: many(33, (i) => `H${i}`),
		};
		expect(SharedMcpDefSchema.parse(def)).toEqual(def);
	});

	it("shared instructions, recipients and values are kept whole", () => {
		const update = { instructions: long, instructionsFor: many(33, (i) => `a${i}`) };
		expect(UpdateSharedSetInputSchema.parse(update)).toEqual(update);
		const approve = {
			name: "docs",
			def: { type: "http" as const, url: "https://example.test/mcp", query: [], headers: ["TOKEN"] },
			values: { TOKEN: long },
			recipients: many(33, (i) => `a${i}`),
			from: null,
		};
		expect(ApproveSharedServerInputSchema.parse(approve)).toEqual(approve);
	});

	it("agent settings take 101 favourites, 51 custom models, 501 hidden ones, a long variable and 33 arguments", () => {
		const patch = {
			favourites: many(101, (i) => ({ harness: "claude-code" as const, model: `m${i}` })),
			customModels: { "claude-code": many(51, (i) => `c${i}`) },
			hiddenModels: { "claude-code": many(501, (i) => `h${i}`) },
			env: { codex: { TOKEN: long } },
			localAgent: { command: "agent", args: many(33, () => long) },
		};
		expect(UpdateHarnessSettingsSchema.parse(patch)).toEqual(patch);
	});

	it("an address for the browser is kept whole", () => {
		const url = `https://example.test/${long}`;
		expect(BrowserOpenInputSchema.parse({ id: "t", url }).url).toBe(url);
		expect(BrowserNavigateInputSchema.parse({ id: "t", tab: "1", to: url }).to).toBe(url);
	});

	it("a price has no ceiling, and is still not negative", () => {
		const price = (input: number) => ({ agent: "codex", provider: null, model: "m", perMillion: { input, output: 1 } });
		expect(ModelPriceSchema.parse(price(5_000_000)).perMillion.input).toBe(5_000_000);
		expect(ModelPriceSchema.safeParse(price(-1)).success).toBe(false);
	});

	it("a workspace is kept for any number of days from 1", () => {
		expect(RetentionSchema.parse({ kind: "keep-days", days: 3_650 })).toEqual({ kind: "keep-days", days: 3_650 });
		expect(RetentionSchema.safeParse({ kind: "keep-days", days: 0 }).success).toBe(false);
	});
});
