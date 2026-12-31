// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { needsNewerClient, probeAgent } from "./probe.js";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "ah-protocol-")));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

// INIT is the `initialize` result, sent as is; LOG gets every message the client wrote.
// With ASK set, session/new is answered only after the client answers the agent's own request.
const agent = join(cwd, "protocol-agent.mjs");
writeFileSync(
	agent,
	`import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (msg) => process.stdout.write(\`\${JSON.stringify({ jsonrpc: "2.0", ...msg })}\\n\`);
let sessionId;

createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	appendFileSync(process.env.LOG, \`\${line}\\n\`);
	if (msg.method === "initialize") send({ id: msg.id, result: JSON.parse(process.env.INIT) });
	else if (msg.method === "authenticate") send({ id: msg.id, result: {} });
	else if (msg.method === "session/new") {
		if (!process.env.ASK) return send({ id: msg.id, result: { sessionId: "s1" } });
		sessionId = msg.id;
		send({ method: "vendor/notice", params: {} });
		send({ method: "_vendor/notice", params: {} });
		send({ id: "agent-ask", method: process.env.ASK, params: {} });
	} else if (msg.method === undefined) send({ id: sessionId, result: { sessionId: "s1" } });
});
`,
);

let runs = 0;
async function probe(
	init: Record<string, unknown>,
	env: Record<string, string> = {},
	nonInteractive?: boolean,
) {
	const log = join(cwd, `wire-${++runs}.log`);
	const result = await probeAgent({
		// Cursor's row sends `authenticate` when `initialize` lists `cursor_login`.
		agent: "cursor",
		command: process.execPath,
		args: [agent],
		cwd,
		nonInteractive,
		env: {
			PATH: process.env.PATH ?? "",
			LOG: log,
			INIT: JSON.stringify(init),
			...env,
		},
		budgets: { initialize: 10_000, authenticate: 5_000, session: 5_000 },
	});
	const wire = readFileSync(log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));
	return { result, wire };
}

const methodsIn = (wire: { method?: string }[]) =>
	wire.flatMap((m) => (m.method ? [m.method] : []));
const listed = [{ id: "cursor_login", name: "Log in" }];

describe("probeAgent: the ACP protocol version is verified at initialize", () => {
	it("control: version 1 goes on to authenticate and session/new", async () => {
		const { result, wire } = await probe({
			protocolVersion: 1,
			authMethods: listed,
		});
		expect(result.outcome).toBe("answers-acp");
		expect(methodsIn(wire)).toEqual([
			"initialize",
			"authenticate",
			"session/new",
		]);
	});

	it.each([
		["missing", {}],
		["null", { protocolVersion: null }],
		["a string", { protocolVersion: "1" }],
		["a non-numeric string", { protocolVersion: "latest" }],
		["an object", { protocolVersion: { major: 1 } }],
		["a fraction", { protocolVersion: 1.5 }],
		["0", { protocolVersion: 0 }],
		["2", { protocolVersion: 2 }],
		["999", { protocolVersion: 999 }],
	])(
		"a version that is %s is not ready, and nothing follows initialize",
		async (_name, version) => {
			const { result, wire } = await probe({ ...version, authMethods: listed });
			expect(methodsIn(wire)).toEqual(["initialize"]);
			expect(result.outcome).toBe("failed-to-start");
			expect(result.authRequired).toBe(false);
		},
	);

	it("an unsupported version is not read as sign-in-needed when initialize says signed out", async () => {
		const { result, wire } = await probe({
			protocolVersion: 2,
			_meta: { authenticated: false },
		});
		expect(methodsIn(wire)).toEqual(["initialize"]);
		expect(result.outcome).toBe("failed-to-start");
		expect(result.authRequired).toBe(false);
	});

	it("an unsupported version keeps the agent's version, with no authenticate or session", async () => {
		const { result, wire } = await probe({
			protocolVersion: 2,
			agentInfo: { name: "protocol-agent", version: "9.8.7" },
			authMethods: listed,
		});
		expect(methodsIn(wire)).toEqual(["initialize"]);
		expect(result.outcome).toBe("failed-to-start");
		expect(result.agentInfo?.version).toBe("9.8.7");
	});
});

describe("probeAgent: a non-interactive check starts no sign-in (#1486)", () => {
	it("sends neither authenticate nor a prompt to a v1 agent advertising cursor_login", async () => {
		const { wire } = await probe(
			{ protocolVersion: 1, authMethods: listed },
			{},
			true,
		);
		// `session/new` is allowed, not required.
		expect(methodsIn(wire).filter((m) => m !== "session/new")).toEqual([
			"initialize",
		]);
	});
});

describe("probeAgent: what the agent sends that the probe does not handle", () => {
	it.each(["vendor/ask", "_vendor/ask", "terminal/create"])(
		"%s is answered -32601 under its own id, and notifications are not answered",
		async (method) => {
			const { result, wire } = await probe(
				{ protocolVersion: 1 },
				{ ASK: method },
			);
			expect(wire.filter((m) => m.method === undefined)).toEqual([
				{
					jsonrpc: "2.0",
					id: "agent-ask",
					error: expect.objectContaining({ code: -32601 }),
				},
			]);
			expect(result.outcome).toBe("answers-acp");
		},
	);
});

describe("needsNewerClient", () => {
	it.each([
		["Unsupported ACP protocol version 2; expected 1", true],
		["Codex: Unsupported ACP protocol version 999; expected 1.", true],
		["Unsupported ACP protocol version 1; expected 1", false],
		["Unsupported ACP protocol version 0; expected 1", false],
		["Missing or malformed ACP protocol version; expected 1", false],
		["bad build", false],
	])("reads %s as %s", (text, newer) => {
		expect(needsNewerClient(text)).toBe(newer);
	});
});
