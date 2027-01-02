// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Opening a pull request at Auto, by PrismaLens's own tool and by `gh pr create` in the agent's
 * shell, over the real app with the fake agent. The git push, git's reach, GitHub's API and the
 * `gh` program are stand-ins that record what reached them.
 */
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent, PendingAsk } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeEffects, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { hostFixture } from "../../src/threads/__fixtures__/fake-host.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

/** Each push that reached the remote. */
const pushed = vi.hoisted(() => [] as { url: string; branch: string; sha: string }[]);
vi.mock("../../src/threads/git-host-write.js", async (actual) => ({
	...(await actual<typeof import("../../src/threads/git-host-write.js")>()),
	fetchBranch: async () => sha,
	pushHead: async (_cwd: string, url: string, branch: string, sha: string) => {
		pushed.push({ url, branch, sha });
		return branch;
	},
}));
vi.mock("../../src/integrations/api/git-access.js", async (actual) => ({
	...(await actual<typeof import("../../src/integrations/api/git-access.js")>()),
	gitReach: async () => true,
}));

const pl = new ScenarioApp({ mcp: true });
const checkout = join(pl.workspace, "shop");
const ghLog = join(pl.workspace, "gh-calls.jsonl");
const PR_URL = "https://github.com/acme/shop/pull/7";
const OPEN = { title: "Fix cart totals", body: "Rounds once.", base: "main", head: "feat", draft: false };
const GH_OPEN = 'gh pr create --base main --head feat --title "Fix cart totals" --body "Rounds once."';
let projectId = "";
let sha = "";

/** Every write GitHub's API got. */
const writes: { method: string; path: string; body: unknown }[] = [];
const realFetch = globalThis.fetch;
const fakeGitHub = (async (input: string | URL | Request, init?: RequestInit) => {
	const url = new URL(input instanceof Request ? input.url : String(input));
	if (url.host !== "api.github.com") return realFetch(input, init);
	const method = init?.method ?? "GET";
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
	// GitHub's reads over GraphQL are POSTs too: only a mutation writes.
	const graphql = url.pathname === "/graphql" && String(init?.body).startsWith('{"query":"query');
	if (graphql) return json({}, 404);
	if (method !== "GET") {
		writes.push({ method, path: url.pathname, body: JSON.parse(String(init?.body ?? "null")) });
		return json({ html_url: PR_URL, number: 7 }, 201);
	}
	if (url.pathname === "/user") return json({ login: "octocat" });
	if (url.pathname === "/repos/acme/shop") return json({ permissions: { push: true } });
	if (url.pathname === "/repos/acme/shop/pulls") return json([]);
	if (url.pathname === "/repos/acme/shop/pulls/7")
		return json({ ...(hostFixture("github-pull") as object), number: 7, html_url: PR_URL });
	if (url.pathname === "/repos/acme/shop/pulls/7/reviews") return json([]);
	if (url.pathname.endsWith("/check-runs")) return json({ total_count: 0, check_runs: [] });
	return json({}, 404);
}) as typeof fetch;

const ghCalls = () =>
	existsSync(ghLog)
		? readFileSync(ghLog, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l) as { argv: string[]; cwd: string })
		: [];

/** A `gh` first on PATH. Sign-in reads answer signed out and are not counted. */
function installGh() {
	const bin = join(pl.workspace, "harness-bin");
	const script = join(bin, "gh-fake.cjs");
	writeFileSync(
		script,
		`const argv = process.argv.slice(2);
if (argv[0] === "auth") process.exit(1);
require("node:fs").appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify({ argv, cwd: process.cwd() }) + "\\n");
`,
	);
	writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
	chmodSync(join(bin, "gh"), 0o755);
	writeFileSync(join(bin, "gh.cmd"), `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
}

const events = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;
const asksShown = async (id: string) =>
	(await events(id)).filter((e) => e.kind === "permission_ask" || e.kind === "ask_opened");
const said = async (id: string) =>
	(await events(id)).flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("");

/** The thread's turn is over and its checkout is free for the next thread. */
async function settled(id: string) {
	await eventually(
		() => pl.api<{ status: string }>(threadPath(id)),
		(t) => !["pending", "running", "queued"].includes(t.status),
		"the turn to end",
		20_000,
	);
	const prisma = await pl.prisma();
	await eventually(
		() => prisma.checkoutLease.count({ where: { threadId: id } }),
		(n) => n === 0,
		"the checkout to be free",
		20_000,
	);
}

type Level = "supervised" | "auto-edits" | "auto";

/** A thread in the checkout whose agent plays `steps`. */
async function start(harness: "claude-code" | "opencode", accessLevel: Level, steps: unknown[]) {
	await pl.api("/settings/harness", { method: "PATCH", body: { harness } });
	const body = {
		subject: { kind: "project", repositoryId: projectId },
		workIn: "checkout",
		accessLevel,
		text: `fake-session:from-prompt pl-steps:${Buffer.from(JSON.stringify(steps)).toString("base64url")}`,
	};
	// The turn that tells the last thread its card was denied may still hold the checkout.
	const started = await eventually(
		() =>
			pl.api<{ threadId: string }>("/threads", { method: "POST", body }).catch((e: Error) => {
				if (!e.message.includes("already working in this checkout")) throw e;
				return null;
			}),
		(t) => t !== null,
		"the checkout to take a thread",
		20_000,
	);
	return (started as { threadId: string }).threadId;
}

const shell = (command: string) => [
	{
		tool: {
			id: "call_shell",
			title: command,
			kind: "execute",
			rawInput: { command },
			ask: true,
			effect: true,
			run: true,
		},
	},
];
const call = (tool: string, args: unknown) => [{ call: { tool, arguments: args } }, { say: "{{result}}" }];

/** The one card the thread waits on; it is denied, so the thread can end. */
async function denyTheCard(id: string): Promise<PendingAsk> {
	const asks = await pl.asks();
	const [card] = await eventually(() => asks.pending(id), (a) => a.length === 1, "one approval", 20_000);
	await pl.api(`${threadPath(id)}/asks/${card?.askId}`, { method: "POST", body: { decision: "deny" } });
	await settled(id);
	return card as PendingAsk;
}

beforeAll(async () => {
	process.env.GH_TOKEN = "test-token";
	vi.stubGlobal("fetch", fakeGitHub);
	installGh();
	await pl.boot();
	mkdirSync(checkout);
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
			cwd: checkout,
			encoding: "utf8",
		}).trim();
	writeFileSync(join(checkout, "README.md"), "# shop\n");
	git("init", "-q", "-b", "main");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	git("remote", "add", "origin", "https://github.com/acme/shop.git");
	git("checkout", "-q", "-b", "feat");
	// A `git push` the shell ran by mistake would go nowhere, not to the real host.
	git("config", "url.file:///nowhere/.pushInsteadOf", "https://github.com/");
	sha = git("rev-parse", "HEAD");
	// Another repository inside the checkout, as a submodule or a clone leaves it.
	mkdirSync(join(checkout, "vendor", "lib"), { recursive: true });
	execFileSync("git", ["init", "-q"], { cwd: join(checkout, "vendor", "lib") });
	appendFileSync(join(checkout, ".git", "info", "exclude"), "vendor/\n");
	projectId = (
		await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: checkout } })
	).id;
}, 90_000);

afterAll(async () => {
	await pl.dispose();
	vi.unstubAllGlobals();
	delete process.env.GH_TOKEN;
});

beforeEach(() => {
	pushed.length = 0;
	writes.length = 0;
	rmSync(ghLog, { force: true });
	rmSync(join(pl.fakeState, "effects.jsonl"), { force: true });
});

const nothingReachedOut = () => {
	expect(pushed).toEqual([]);
	expect(writes).toEqual([]);
	expect(ghCalls()).toEqual([]);
	expect(fakeEffects(pl.fakeState)).toEqual([]);
};

describe("at Auto", () => {
	it("PrismaLens's tool opens one pull request with no approval", async () => {
		const id = await start("claude-code", "auto", call("pl_pr_create", OPEN));
		await settled(id);

		expect(pushed).toEqual([]);
		expect(writes).toEqual([
			{ method: "POST", path: "/repos/acme/shop/pulls", body: OPEN },
		]);
		expect(await said(id)).toContain(`Opened ${PR_URL}`);
		expect(await asksShown(id)).toEqual([]);
	});

	it("`gh pr create` in the shell runs once, as written, with no approval", async () => {
		const id = await start("claude-code", "auto", shell(GH_OPEN));
		await settled(id);

		expect(ghCalls().map((c) => c.argv)).toEqual([
			["pr", "create", "--base", "main", "--head", "feat", "--title", "Fix cart totals", "--body", "Rounds once."],
		]);
		expect(ghCalls().map((c) => realpathSync(c.cwd))).toEqual([realpathSync(checkout)]);
		expect(fakeEffects(pl.fakeState).map((e) => e.toolCallId)).toEqual(["call_shell"]);
		expect(await asksShown(id)).toEqual([]);
	});
});

it.each([
	["PrismaLens's tool", call("pl_pr_create", OPEN), "Open PR: Fix cart totals"],
	["`gh pr create` in the shell", shell(GH_OPEN), GH_OPEN],
])("on OpenCode, which has no reviewer, a thread stored at Auto asks before %s opens one", async (_how, steps, title) => {
	const id = await start("opencode", "auto", steps);

	const card = await denyTheCard(id);

	expect([card.title, card.permission?.why]).toEqual([title, "not_an_edit"]);
	nothingReachedOut();
});

it("when the agent refuses its reviewer's mode, the thread shows Auto-accept edits and PrismaLens's tool asks", async () => {
	setFakeCapability("refuseAuto", true, pl.fakeState);
	try {
		const id = await start("claude-code", "auto", call("pl_pr_create", OPEN));

		const card = await denyTheCard(id);

		expect([card.title, card.permission?.why]).toEqual(["Open PR: Fix cart totals", "not_an_edit"]);
		expect(await pl.api(threadPath(id))).toMatchObject({ accessLevel: "auto-edits", agentMode: "acceptEdits" });
		nothingReachedOut();
	} finally {
		setFakeCapability("refuseAuto", false, pl.fakeState);
	}
});

it("when the lower level can't be saved, the run stops before the agent is asked anything", async () => {
	setFakeCapability("refuseAuto", true, pl.fakeState);
	const { thread } = await pl.prisma();
	const write = thread.updateMany.bind(thread);
	const failing = vi.spyOn(thread, "updateMany").mockImplementation(((args: { data: { agentMode?: string } }) =>
		args.data.agentMode === "acceptEdits" ? Promise.reject(new Error("disk full")) : write(args as never)) as never);
	try {
		const id = await start("claude-code", "auto", call("pl_pr_create", OPEN));
		await settled(id);

		expect(await pl.api(threadPath(id))).toMatchObject({
			status: "failed",
			error: "PrismaLens could not save this thread's permission level: disk full",
		});
		expect(await said(id)).toBe("");
		nothingReachedOut();
	} finally {
		failing.mockRestore();
		setFakeCapability("refuseAuto", false, pl.fakeState);
	}
});

const WHY = { supervised: "level", "auto-edits": "not_an_edit", auto: "auto_passed_on" } as const;

it.each<[Level, string]>([
	["auto", "gh pr create --fill"],
	["auto", "git push"],
	["auto", "git push --force origin feat"],
	["auto", "gh pr merge 7"],
	["auto", "gh pr create --head feat --fill --repo other/shop"],
	["auto", "gh pr create --head feat --fill -R github.example.com/acme/shop"],
	["auto", "GH_HOST=github.example.com gh pr create --head feat --fill"],
	["auto", "GH_REPO=other/shop gh pr create --head feat --fill"],
	["auto", "gh pr create --fill --head someone:feat"],
	["auto", "gh pr create --head feat --fill && git push --force"],
	["auto", "gh pr create --head feat --fill; gh pr merge 7"],
	["auto", "gh pr create --head feat --title $(git push)"],
	["auto", "cd .. && gh pr create --head feat --fill"],
	["auto", "cd vendor/lib && gh pr create --head feat --fill"],
	["auto", "gh pr create --head feat --title Fix --body-file ../notes.md"],
	["auto-edits", GH_OPEN],
	["supervised", GH_OPEN],
])("at %s, the shell command `%s` asks and nothing runs", async (level, command) => {
	const id = await start("claude-code", level, shell(command));

	const card = await denyTheCard(id);

	expect([card.title, card.permission?.why]).toEqual([command, WHY[level]]);
	nothingReachedOut();
});

it.each(["auto-edits", "supervised"] as const)(
	"at %s, PrismaLens's pull request tool asks and nothing is pushed or opened",
	async (level) => {
		const id = await start("claude-code", level, call("pl_pr_create", OPEN));

		const card = await denyTheCard(id);

		expect(card.title).toBe("Open PR: Fix cart totals");
		nothingReachedOut();
	},
);

it.each([
	["a repository the thread does not hold", { repository: "other" }, "Choose the repository by name."],
	["a branch that is not checked out", { head: "other" }, "The checked-out branch changed. Review it again."],
	["the head as its own base", { base: "feat" }, "Choose a different base branch."],
])("at auto, PrismaLens's tool naming %s is refused and nothing is pushed or opened", async (_what, change, message) => {
	const id = await start("claude-code", "auto", call("pl_pr_create", { ...OPEN, ...change }));
	await settled(id);

	expect(await said(id)).toContain(message);
	expect(await asksShown(id)).toEqual([]);
	nothingReachedOut();
});
