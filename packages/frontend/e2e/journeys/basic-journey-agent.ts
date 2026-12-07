// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errors, expect, type Page, type TestInfo } from "@playwright/test";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import type {
	FakeSession,
	PermissionOption,
} from "../../../../scripts/fakes/fake-acp-agent.d.mts";
import {
	FAKE_AGENT_PATH,
	installFakeAgent,
} from "../../../../scripts/fakes/fake-acp-agent.mjs";

/** What the basic-journey fake says and runs; every prompt is matched as a substring of the person's words. */
export const BASIC_JOURNEY = {
	/** The reply to a first message that names no permission prompt. */
	ready: "The journey is ready.",
	/** The reply to any later message that names none. */
	continued: "The journey continued.",
	/** The execute call each permission prompt asks about: its title and its command. */
	command: "echo journey permission",
	prompts: {
		once: "Check the permission once",
		always: "Check the permission always",
		again: "Check the permission again",
		reject: "Check the permission reject",
	},
	/** What the agent says once the ask is answered; `cancelled` when it was cancelled. */
	reply: (optionId: string) => `Permission reply: ${optionId}.`,
} as const;

/** The option ids to answer this agent's asks with, and whether it reopens a stored session. */
export interface BasicJourneyAgent {
	once: string;
	/** Null when the agent's dialect offers no always option. */
	always: string | null;
	reject: string;
	loadSession: boolean;
	/** Puts back the fakes, settings and state this call changed; safe to call twice. */
	cleanup: () => Promise<void>;
}

interface Profile {
	version: {
		binary: string | null;
		companion: string | null;
		source: string;
	};
	loadSession: boolean;
	modeVia: "modes" | "config" | "none";
	modes: { id: string; name: string }[];
	currentMode: string | null;
	supervisedMode: string | null;
	permission: {
		dialect: string;
		verified: "source" | "synthetic";
		source: string | null;
		options: PermissionOption[];
		once: string;
		always: string | null;
		reject: string;
	};
}

const MANIFEST = new URL(
	"../../../../scripts/fakes/basic-journeys.json",
	import.meta.url,
);

function profileOf(agentId: HarnessId): Profile {
	const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as {
		agents: Record<string, Profile>;
	};
	const profile = manifest.agents[agentId];
	expect(profile, `${agentId} has a basic-journeys.json profile`).toBeTruthy();
	return profile as Profile;
}

/** The profile restates the agent-host row; a row that moved on fails here, not mid-journey. */
function expectProfileMatchesRow(agentId: HarnessId, p: Profile): void {
	const row = HARNESS_REGISTRY[agentId];
	expect(
		{
			supervisedMode: p.supervisedMode,
			modes: p.modes.map((m) => m.id).sort(),
			companion: p.version.companion !== null,
		},
		`${agentId}'s basic-journeys.json profile against its agent-host row`,
	).toEqual({
		supervisedMode: row.levels.supervised.mode,
		modes: Object.keys(row.modeNames).sort(),
		companion: row.companionBinary !== undefined,
	});
	const fact = row.facts?.loadSession?.value;
	if (fact !== undefined)
		expect(p.loadSession, `${agentId} loadSession`).toBe(fact);
}

/** The check names the companion's version only when the row hands a PATH adapter that CLI; a PATH codex-acp keeps its own (#818). */
function pathAdapterReadsCompanion(agentId: HarnessId): boolean {
	const companionPath = "companion-on-path";
	const env = HARNESS_REGISTRY[agentId].acpEnv({
		configDir: "",
		dataDir: "",
		cwd: "",
		companionPath,
	});
	return Object.values(env).includes(companionPath);
}

function sessionFor(agentId: HarnessId, p: Profile): FakeSession {
	const ask = (match: string) => ({
		match,
		steps: [
			{
				tool: {
					id: "journey-permission-{{call}}",
					title: BASIC_JOURNEY.command,
					kind: "execute",
					rawInput: { command: BASIC_JOURNEY.command },
					ask: true,
					permissionOptions: p.permission.options,
					permissionReceipt: true,
					output: "journey permission",
				},
			},
		],
	});
	const modes = p.modes.map((m) => ({ id: m.id, name: m.name }));
	return {
		description: `Basic journey profile for ${agentId}: ${p.permission.dialect} options (${p.permission.verified}).`,
		loadSession: p.loadSession,
		commands: false,
		modes:
			p.modeVia === "none" || p.currentMode === null
				? null
				: { currentModeId: p.currentMode, availableModes: modes },
		...(p.modeVia === "config"
			? {
					configOptions: [
						{
							id: "mode",
							name: "Mode",
							category: "mode",
							type: "select",
							currentValue: p.currentMode,
							options: modes.map((m) => ({ value: m.id, name: m.name })),
						},
					],
				}
			: {}),
		turns: [[{ say: BASIC_JOURNEY.ready }]],
		followUp: [{ say: BASIC_JOURNEY.continued }],
		promptWhen: Object.values(BASIC_JOURNEY.prompts).map(ask),
		// A handoff restates the agent's first reply, so an agent that cannot load continues.
		resumedWhen: BASIC_JOURNEY.ready,
	};
}

/** A file's bytes before the fake was installed over it, or null when it was absent. */
function snapshot(files: string[]): Map<string, Buffer | null> {
	return new Map(
		files.map((f) => [f, existsSync(f) ? readFileSync(f) : null] as const),
	);
}

/**
 * Installs a fake ACP agent as `agentId` in this worker's harness-bin (local: as Settings'
 * local command), selects it at the supervised level and checks it answers ACP.
 */
export async function prepareBasicAgent(
	page: Page,
	agentId: HarnessId,
	testInfo: TestInfo,
): Promise<BasicJourneyAgent> {
	const workspace = process.env.PRISMALENS_E2E_WORKSPACE_DIR ?? "";
	expect(
		workspace,
		"PRISMALENS_E2E_WORKSPACE_DIR names this worker's stack",
	).not.toBe("");
	const profile = profileOf(agentId);
	expectProfileMatchesRow(agentId, profile);
	const row = HARNESS_REGISTRY[agentId];
	testInfo.annotations.push({
		type: "basic-journey-agent",
		description: `${agentId}: ${profile.permission.dialect} options, ${profile.permission.verified}${profile.permission.source ? ` (${profile.permission.source})` : ""}`,
	});

	const before = await page.request.get("/api/settings/harness");
	expect(before.ok(), await before.text()).toBe(true);
	const prior: {
		harness: string;
		accessLevels?: Record<string, string>;
		off?: string[];
		localAgent?: { command: string; args: string[] };
	} = await before.json();

	mkdirSync(join(workspace, "basic-journeys"), { recursive: true });
	const stateDir = mkdtempSync(
		join(workspace, "basic-journeys", `${agentId}-w${testInfo.workerIndex}-`),
	);
	const sessionFile = join(stateDir, "session.json");
	writeFileSync(sessionFile, JSON.stringify(sessionFor(agentId, profile)));

	const binDir = join(workspace, "harness-bin");
	const installs = [
		{ bin: row.binary, version: profile.version.binary },
		{ bin: row.companionBinary ?? "", version: profile.version.companion },
	].filter((i) => i.bin !== "");
	const files = snapshot(
		installs.flatMap((i) => [
			join(binDir, i.bin),
			join(binDir, `${i.bin}.cmd`),
		]),
	);
	for (const i of installs)
		installFakeAgent(binDir, {
			binaries: [i.bin],
			session: sessionFile,
			stateDir,
			...(i.version ? { version: i.version } : {}),
		});

	let cleaned = false;
	const cleanup = async () => {
		if (cleaned) return;
		cleaned = true;
		for (const [f, bytes] of files)
			if (bytes) writeFileSync(f, bytes);
			else rmSync(f, { force: true });
		const restore = () =>
			page.request.patch("/api/settings/harness", {
				maxRetries: 2,
				data: {
					harness: prior.harness,
					accessLevels: { [agentId]: prior.accessLevels?.[agentId] ?? null },
					off: { [agentId]: prior.off?.includes(agentId) ?? false },
					...(installs.length ? {} : { localAgent: prior.localAgent ?? null }),
				},
			});
		const res = await restore().catch(async (error) => {
			if (!(error instanceof errors.TimeoutError)) throw error;
			// The first PATCH may have committed before its response timed out.
			return restore();
		});
		const body = await res.text();
		expect(res.status(), body).toBe(200);
		const restored = JSON.parse(body) as typeof prior;
		expect(restored.harness).toBe(prior.harness);
		expect(restored.accessLevels?.[agentId] ?? null).toBe(
			prior.accessLevels?.[agentId] ?? null,
		);
		expect(restored.off?.includes(agentId) ?? false).toBe(
			prior.off?.includes(agentId) ?? false,
		);
		rmSync(stateDir, { recursive: true, force: true, maxRetries: 5 });
	};

	try {
		const set = await page.request.patch("/api/settings/harness", {
			data: {
				harness: agentId,
				accessLevels: { [agentId]: "supervised" },
				off: { [agentId]: false },
				// No binary: the agent is Settings' local command, so the fake runs as that.
				...(installs.length
					? {}
					: {
							localAgent: {
								command: process.execPath,
								args: [
									FAKE_AGENT_PATH,
									"--session",
									sessionFile,
									"--state-dir",
									stateDir,
									...(profile.version.binary
										? ["--cli-version", profile.version.binary]
										: []),
								],
							},
						}),
			},
		});
		expect(set.ok(), await set.text()).toBe(true);

		const check = await page.request.post("/api/settings/harness/check", {
			data: { id: agentId },
		});
		expect(check.status(), await check.text()).toBe(200);
		const probe: {
			outcome: string;
			version?: string | null;
			companionVersion?: string | null;
			modes?: { id: string }[] | null;
		} = await check.json();
		expect(
			{
				outcome: probe.outcome,
				version: probe.version ?? null,
				companionVersion: probe.companionVersion ?? null,
				modes: (probe.modes ?? []).map((m) => m.id).sort(),
			},
			`${agentId}'s readiness check`,
		).toEqual({
			outcome: "answers-acp",
			version: profile.version.binary,
			companionVersion: pathAdapterReadsCompanion(agentId)
				? profile.version.companion
				: null,
			modes: profile.modes.map((m) => m.id).sort(),
		});

		const settings = await page.request.get("/api/settings/harness");
		const saved: { harness: string; accessLevels?: Record<string, string> } =
			await settings.json();
		expect({
			harness: saved.harness,
			level: saved.accessLevels?.[agentId],
		}).toEqual({ harness: agentId, level: "supervised" });
		const listed = await page.request.get("/api/settings/harnesses");
		const status: {
			harnesses: { id: string; installed: boolean }[];
			selection: { runnable: boolean; harness: string | null };
		} = await listed.json();
		expect({
			installed: status.harnesses.find((h) => h.id === agentId)?.installed,
			selection: {
				runnable: status.selection.runnable,
				harness: status.selection.harness,
			},
		}).toEqual({
			installed: true,
			selection: { runnable: true, harness: agentId },
		});
	} catch (e) {
		await cleanup();
		throw e;
	}

	return {
		once: profile.permission.once,
		always: profile.permission.always,
		reject: profile.permission.reject,
		loadSession: profile.loadSession,
		cleanup,
	};
}
