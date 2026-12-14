// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { createPairingLink, DEVICE_SCOPES, prismaPairingStore } from "@prismalens/auth";
import type { CanonicalEvent, PendingAsk } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	type FakeAlertmanager,
	startFakeAlertmanager,
} from "../../../../scripts/fakes/fake-alertmanager.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 180_000 });

const pl = new ScenarioApp({ mcp: true });
const TMP = join(pl.workspace, "data", "tmp");
let am: FakeAlertmanager;

beforeAll(async () => {
	am = await startFakeAlertmanager();
	await pl.boot();
	// OpenCode: Claude Code and Codex ask through their own question tool instead.
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
}, 60_000);

afterAll(async () => {
	await am.close();
	await pl.dispose();
});

async function events(runId: string): Promise<CanonicalEvent[]> {
	const page = await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(runId)}/events?limit=200`);
	return page.events;
}

const statusIs = (runId: string, status: string) =>
	eventually(
		async () => (await pl.investigation(runId)).status,
		(s) => s === status,
		`the run to be ${status}`,
		60_000,
	);

async function pairDevice(): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: "phone",
		scopes: DEVICE_SCOPES,
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "phone" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie) throw new Error(`pairing failed: ${res.status}`);
	return cookie.split(";")[0] ?? "";
}

/** A thread whose secret ask is open, its first turn ended unless `held`. */
async function asking(service: string, session: string, { held = false } = {}) {
	await pl.serviceWithRepo(service);
	const alert = am.fire({
		labels: { alertname: `${service}Slow fake-session:${session}`, service, severity: "medium" },
		annotations: { summary: `${service} latency` },
	});
	await am.post(pl.webhookUrl, pl.webhookToken);
	const [incident] = await eventually(
		() => pl.incidentFor(alert.fingerprint),
		(found) => found.length === 1,
		"an incident carrying the alert",
	);
	if (!incident) throw new Error("no incident");
	await pl.api(`/incidents/${incident.id}/investigate`, {
		method: "POST",
		body: { accessLevel: "supervised" },
	});
	const [run] = await eventually(
		() => pl.investigations(incident.id),
		(runs) => runs.length === 1,
		"the run started",
	);
	if (!run) throw new Error("no run");
	if (!held) await statusIs(run.id, "completed");
	return { runId: run.id, askId: await secretAskId(run.id) };
}

async function secretAskId(runId: string) {
	const ask = await eventually(
		async () =>
			(await events(runId))
				.flatMap((e): PendingAsk[] => (e.kind === "ask_opened" ? [e.ask] : []))
				.find((a) => a.kind === "secret"),
		(found) => found !== undefined,
		"the secret ask",
		60_000,
	);
	if (!ask) throw new Error("no secret ask");
	return ask.askId;
}

/** What the fake consumer said of the variable, once it said it `times` times. */
async function consumed(runId: string, times = 1) {
	const found = await eventually(
		async () => {
			const text = await said(runId);
			return [...text.matchAll(/Consumed path=\[(.*?)\] sha256=(\w+)/g)];
		},
		(m) => m.length >= times,
		"the consumer's proof",
		60_000,
	);
	return { path: found[times - 1]?.[1] ?? "", sha256: found[times - 1]?.[2] ?? "" };
}

const said = async (runId: string) =>
	(await events(runId)).flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("");

/** The held turn went on to its end. A follow-up leaves the run `completed` throughout, so status cannot say. */
const finished = (runId: string, times = 1) =>
	eventually(() => said(runId), (text) => text.split("Done.").length > times, "the consuming turn to end", 60_000);

/** How the thread's turns failed, once one did. */
const failure = (runId: string) =>
	eventually(
		async () => (await events(runId)).flatMap((e) => (e.kind === "error" ? [e.message] : [])),
		(messages) => messages.length > 0,
		"the consuming turn to fail",
		60_000,
	);

/** The host answers, and the reopened session reads the file and holds its turn. */
async function deliver(runId: string, askId: string, value = `synthetic-secret-${randomUUID()}`) {
	const res = await pl.fetchAs("POST", `${threadPath(runId)}/secrets/${askId}`, { value });
	expect(res.status).toBe(200);
	const { path, sha256 } = await consumed(runId);
	const parts = path.slice(TMP.length).split(/[\\/]/);
	expect(path.slice(0, TMP.length)).toBe(TMP);
	expect(parts).toEqual(["", expect.stringMatching(/^pl-secret-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/), "value"]);
	expect(sha256).toBe(createHash("sha256").update(value).digest("hex"));
	return { value, path };
}

/** Every file under `dir` whose bytes hold `needle`: the database, its journal, transcripts and logs. */
async function filesHolding(dir: string, needle: string): Promise<string[]> {
	// A file being written or removed can fail one pass; the last failure is thrown, never skipped.
	for (let attempt = 1; ; attempt++) {
		try {
			return readdirSync(dir, { recursive: true, encoding: "utf8" })
				.map((name) => join(dir, name))
				.filter((path) => statSync(path).isFile() && readFileSync(path).includes(needle));
		} catch (error) {
			const { code } = error as NodeJS.ErrnoException;
			if (attempt === 20 || (code !== "EBUSY" && code !== "ENOENT")) throw error;
			await new Promise((r) => setTimeout(r, 100));
		}
	}
}

/** Secret files left under H/tmp. */
const secretFiles = () =>
	(existsSync(TMP) ? readdirSync(TMP) : [])
		.filter((name) => name.startsWith("pl-secret-"))
		.map((name) => join(TMP, name, "value"))
		.filter((path) => existsSync(path));

/** POSIX: the mode bits. Windows: every account the file's ACL names. */
function access(path: string): number | string[] {
	if (process.platform !== "win32") return statSync(path).mode & 0o777;
	return execFileSync("icacls", [path], { encoding: "utf8" })
		.replace(path, "")
		.split(/\r?\n/)
		.flatMap((line) => {
			const account = /^\s*(.+?):\(/.exec(line)?.[1];
			return account ? [account.split("\\").at(-1)?.toLowerCase() ?? ""] : [];
		});
}

const gone = (path: string) =>
	eventually(async () => existsSync(path), (there) => !there, "the secret file to be removed", 30_000);

const noLeak = async (runId: string, value: string) => {
	expect(JSON.stringify(await events(runId))).not.toContain(value);
	expect(await filesHolding(pl.workspace, value)).toEqual([]);
};

describe("A secret delivered as a file (#1365)", () => {
	it("Given delivery file, When a paired device then the host answer, Then only the host's value reaches an owner-only file, which is gone at the consuming turn's end and not made again", async () => {
		const { runId, askId } = await asking("atlas", "secret-file");
		const refused = await fetch(`${pl.url}/api${threadPath(runId)}/secrets/${askId}`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url, cookie: await pairDevice() },
			body: JSON.stringify({ value: "synthetic-paired" }),
		});
		expect(refused.status).toBe(403);
		expect(secretFiles()).toEqual([]);

		const { value, path } = await deliver(runId, askId, "synthetic-recalled-token-1365");
		expect(access(path)).toEqual(
			process.platform === "win32" ? [userInfo().username.toLowerCase()] : 0o600,
		);
		// While the turn holds it, the secret file is the one place the bytes are.
		expect(await filesHolding(pl.workspace, value)).toEqual([path]);

		releaseRun("BOOKS_KEY_FILE", pl.fakeState);
		await finished(runId);
		await gone(path);
		await noLeak(runId, value);

		await pl.api(`${threadPath(runId)}/messages`, { method: "POST", body: { text: "BOOKS_KEY_FILE again" } });
		expect((await consumed(runId, 2)).sha256).toBe("missing");
		await finished(runId, 2);
		expect(await said(runId)).toContain("Recalled: [redacted]");
		expect(secretFiles()).toEqual([]);
		await noLeak(runId, value);
	});

	it("Given delivery file, When the host answers while the asking turn is still live, Then the next launch reads the value and the file is gone at its turn's end", async () => {
		const { runId, askId } = await asking("lyra", "secret-file-live", { held: true });
		const value = `synthetic-secret-${randomUUID()}`;
		const res = await pl.fetchAs("POST", `${threadPath(runId)}/secrets/${askId}`, { value });
		expect(res.status).toBe(200);
		expect((await pl.investigation(runId)).status).toBe("running");

		releaseRun("lyraSlow", pl.fakeState);
		const { path, sha256 } = await consumed(runId);
		expect(sha256).toBe(createHash("sha256").update(value).digest("hex"));
		expect(path.slice(0, TMP.length)).toBe(TMP);
		expect(await filesHolding(pl.workspace, value)).toEqual([path]);

		releaseRun("LIVE_KEY_FILE", pl.fakeState);
		await finished(runId);
		await gone(path);
		expect(secretFiles()).toEqual([]);
		await noLeak(runId, value);
	});

	it("Given a consumer that unlinks the file as its acknowledgement, When its turn ends, Then the turn finishes and no file is left", async () => {
		const { runId, askId } = await asking("orion", "secret-file-ack");
		const { value, path } = await deliver(runId, askId);
		await gone(path);
		releaseRun("ACKED_KEY_FILE", pl.fakeState);
		await finished(runId);
		expect(secretFiles()).toEqual([]);
		await noLeak(runId, value);
	});

	it("retries the host's one file answer when another thread releases the busy folder", async () => {
		const source = join(pl.workspace, "shared-folder");
		mkdirSync(source);
		const project = await pl.api<{ id: string; plain: boolean }>("/repositories/source", {
			method: "POST", body: { source },
		});
		expect(project.plain).toBe(true);
		const start = async (text: string) => (await pl.api<{ investigationId: string }>("/threads", {
			method: "POST", body: { subject: { kind: "project", repositoryId: project.id }, text },
		})).investigationId;
		const target = await start("fake-session:secret-file-ack Read books");
		const askId = await secretAskId(target);
		await statusIs(target, "completed");
		const holder = await start("fake-session:secret-file-live hold-folder");
		await secretAskId(holder);
		const value = `synthetic-secret-${randomUUID()}`;
		const response = await pl.fetchAs("POST", `${threadPath(target)}/secrets/${askId}`, { value });
		expect(response.status).toBe(200);
		expect((await pl.investigation(holder)).status).toBe("running");
		expect(await said(target)).not.toContain("Consumed path=");
		releaseRun("hold-folder", pl.fakeState);
		await statusIs(holder, "completed");
		const { path, sha256 } = await consumed(target);
		expect(sha256).toBe(createHash("sha256").update(value).digest("hex"));
		releaseRun("ACKED_KEY_FILE", pl.fakeState);
		await finished(target);
		expect((await said(target)).match(/Consumed path=/g)).toEqual(["Consumed path="]);
		await gone(path);
		await noLeak(target, value);
	});

	it("Given a turn holding the file, When the run is cancelled, Then the file is removed", async () => {
		const { runId, askId } = await asking("delta", "secret-file-stop");
		const { value, path } = await deliver(runId, askId);
		expect(existsSync(path)).toBe(true);
		await pl.api(`${threadPath(runId)}/cancel`, { method: "POST", body: {} });
		expect(await failure(runId)).toEqual(["investigation cancelled"]);
		await gone(path);
		await noLeak(runId, value);
	});

	it("Given a turn holding the file, When the agent's session fails, Then the file is removed and the automatic continuation gets no secret", async () => {
		const { runId, askId } = await asking("vega", "secret-file-crash");
		const { value, path } = await deliver(runId, askId);
		expect(existsSync(path)).toBe(true);
		releaseRun("CRASHED_KEY_FILE", pl.fakeState);
		expect(await failure(runId)).toEqual(["harness exited early (code=1 signal=null)"]);
		await gone(path);

		// PrismaLens continues an exit mid-turn by itself; wait for that turn to end.
		await finished(runId);
		expect(await consumed(runId, 2)).toEqual({ path: "", sha256: "missing" });
		const after = await events(runId);
		expect(after.flatMap((e) => (e.kind === "error" ? [e.message] : []))).toEqual([
			"harness exited early (code=1 signal=null)",
		]);
		expect(after.flatMap((e) => (e.kind === "run_interrupted" ? [e.reason] : []))).toEqual(["agent_exit"]);
		expect(existsSync(path)).toBe(false);
		expect(secretFiles()).toEqual([]);
		await noLeak(runId, value);
	});

	it("Given a secret file a crashed process left, When PrismaLens starts, Then it is removed and other temporary files stay", async () => {
		await pl.stop();
		const left = join(TMP, `pl-secret-${randomUUID()}`, "value");
		mkdirSync(join(left, ".."), { recursive: true });
		writeFileSync(left, "synthetic-leftover", { mode: 0o600 });
		const other = join(TMP, "young-other");
		writeFileSync(other, "kept");
		await pl.boot();
		await gone(left);
		expect(readFileSync(other, "utf8")).toBe("kept");
	});
});
