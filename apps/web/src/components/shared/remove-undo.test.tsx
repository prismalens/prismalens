// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeFields } from "@/components/settings/AgentDetail";
import { SharedSetSettings } from "@/components/settings/SharedSetSettings";
import { KindTab } from "@/components/thread/panel/KindTab";
import type { Confirmation, Failure } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { Route as ScheduleRoute } from "@/routes/_authenticated/schedules/$id";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";

const told = vi.hoisted(() => ({
	done: [] as Confirmation[],
	failed: [] as Failure[],
}));
vi.mock("@/lib/feedback", async (original) => ({
	...(await original<typeof import("@/lib/feedback")>()),
	confirmed: (c: Confirmation) => told.done.push(c),
	failed: (f: Failure) => told.failed.push(f),
}));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	createFileRoute: () => (options: object) => ({
		options,
		useParams: () => ({ id: "id-1" }),
	}),
	useNavigate: () => () => Promise.resolve(),
	useRouter: () => ({
		state: { location: { href: "/", pathname: "/" } },
		subscribe: () => () => {},
		navigate: () => Promise.resolve(),
	}),
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
beforeEach(() => {
	told.done.length = 0;
	told.failed.length = 0;
});

const UNDO = "0d9e3a52-7c1f-4b0a-9a53-2f3c9f0b6a11";
const ENDED = "It was removed too long ago to undo. Add it again.";
const json = (text: string) => JSON.parse(text);
const button = (name: string) =>
	[...document.querySelectorAll<HTMLElement>("button")].find(
		(b) => b.textContent?.trim() === name,
	);
const tid = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: () => HTMLElement | null | undefined) => {
	await waitForUi(() => expect(el()).toBeTruthy());
	await act(async () => el()?.click());
};
const press = (el: Element | null | undefined, type: string) =>
	act(async () => {
		el?.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				button: 0,
				ctrlKey: false,
				pointerType: "mouse",
			}),
		);
	});

const harnesses = json(
	'{"harnesses":[{"id":"local","label":"Local agent","binary":"acp","installed":false,"runnable":false,"tested":null,"install":"","defaultModel":null,"localDefault":{"permission":null},"modelVia":"acp","loginHint":"","envModel":null,"windowsOnlyPath":null,"cliBinary":"","configDir":null,"providerKeys":[],"envVars":[],"models":{"source":"harness","asOf":"","entries":[]},"checked":null}],"instances":[],"selection":{"harness":"claude-code"}}',
);
const set = (servers: string) =>
	json(
		`{"unreadable":false,"decided":"shared","instructions":"","instructionsFor":[],"revision":"r1","servers":[${servers}]}`,
	);
const SERVER =
	'{"name":"docs","transport":"stdio","command":"node","argCount":0,"host":null,"valueNames":[],"missingValues":[],"recipients":[],"changedInSource":false,"fromAgent":null,"fromSource":null}';
const SCRIPT =
	'{"id":"s-1","runner":"custom","name":"unit tests","command":"pnpm test:unit"}';
const context = json(
	`{"threadId":"th-1","title":"Thread","machine":{"hostName":"h","os":"linux","isHost":true,"isOwner":true},"agent":{"harness":"agent","model":"m","effort":null},"workspace":null,"lineage":[],"plan":null,"pullRequests":[],"kind":"project","project":{"id":"proj-1","name":"Webapp"},"scripts":[${SCRIPT}]}`,
);
const schedules = json(
	'{"canEdit":true,"schedules":[{"id":"id-1","name":"Check","brief":"Look","repositoryId":null,"repositoryName":null,"recurrence":{"type":"interval","everyMinutes":60,"anchorAt":"2026-11-10T00:00:00.000Z"},"description":"Every hour","enabled":true,"pausedReason":null,"nextRunAt":"2027-03-03T09:00:00.000Z","lastTick":null,"waitsFor":null,"harness":"opencode","model":null,"effort":null,"accessLevel":null}],"inThreads":[]}',
);

interface Removal {
	name: string;
	mount: () => ReactNode;
	api: ApiMap;
	remove: { route: string; sends: object; answer: object };
	restore: { route: string; sends: object; answer: object };
	open: () => Promise<void>;
	what: string;
}

const Schedule = ScheduleRoute.options.component as () => ReactNode;

const REMOVALS: Removal[] = [
	{
		name: "a shared server",
		mount: () => <SharedSetSettings />,
		api: {
			"settings.harnesses.getSettings": { harness: "claude-code" },
			"settings.harnesses.getHarnesses": harnesses,
			"settings.agentSetup.sharedSources": [],
			"settings.agentSetup.sharedSet": set(SERVER),
		},
		remove: {
			route: "settings.agentSetup.removeSharedServer",
			sends: { name: "docs" },
			answer: { ...set(""), undo: UNDO },
		},
		restore: {
			route: "settings.agentSetup.restoreSharedServer",
			sends: { undo: UNDO },
			answer: set(SERVER),
		},
		open: () => click(() => button("Remove")),
		what: "Removed docs",
	},
	{
		name: "a schedule",
		mount: () => <Schedule />,
		api: {
			"schedules.list": schedules,
			"schedules.messages": { messages: [], nextCursor: null },
			"schedules.preview": { next: [] },
			"threads.asks": { asks: [] },
			"repositories.list": { data: [], total: 0 },
			"sources.gitHosts": [],
			"sources.hostImages": { enabled: true },
			"runWorkspaces.get": {},
			"drafts.get": null,
			"threads.getSettings": {},
			"settings.harnesses.getSettings": { harness: "claude-code" },
			"settings.harnesses.getHarnesses": harnesses,
		},
		remove: {
			route: "schedules.remove",
			sends: { id: "id-1" },
			answer: { ok: true, undo: UNDO },
		},
		restore: {
			route: "schedules.restore",
			sends: { undo: UNDO },
			answer: schedules.schedules[0],
		},
		open: async () => {
			await waitForUi(() => expect(tid("schedule.header-more")).toBeTruthy());
			await press(tid("schedule.header-more"), "pointerdown");
			await click(() => tid("menu-delete"));
		},
		what: "Removed Check",
	},
	{
		name: "a project script",
		mount: () => <KindTab context={context} />,
		api: {},
		remove: {
			route: "repositories.removeScript",
			sends: { id: "proj-1", scriptId: "s-1" },
			answer: { scripts: [], undo: UNDO },
		},
		restore: {
			route: "repositories.restoreScript",
			sends: { id: "proj-1", undo: UNDO },
			answer: { scripts: [json(SCRIPT)] },
		},
		open: () => click(() => tid("script-remove-open")),
		what: "Removed unit tests",
	},
	{
		name: "the local agent",
		mount: () => <RuntimeFields id={"local" as never} />,
		api: {
			"settings.harnesses.getHarnesses": harnesses,
			"settings.harnesses.getSettings": {
				harness: "claude-code",
				canEditRuntime: true,
				localAgent: { command: "/bin/acp", args: [] },
			},
		},
		remove: {
			route: "settings.harnesses.updateSettings",
			sends: { localAgent: null },
			answer: { harness: "claude-code", undo: UNDO },
		},
		restore: {
			route: "settings.harnesses.restoreLocalAgent",
			sends: { undo: UNDO },
			answer: { harness: "claude-code" },
		},
		open: () => click(() => button("Remove local agent")),
		what: "Removed the local agent",
	},
];

/** Removes, then answers the offered Undo; `refusal` is what the restore says instead. */
async function removeThenUndo(use: Removal, refusal?: string) {
	const sent: { route: string; body: unknown }[] = [];
	const answer =
		(route: string, value: object, error?: string) => (req: ApiRequest) => {
			sent.push({
				route,
				body: { ...req.params, ...(req.body as object | undefined) },
			});
			if (error) throw new Error(error);
			return value;
		};
	await renderWithApp(use.mount(), {
		queryClient: new QueryClient({
			mutationCache: saveErrors(),
			defaultOptions: { queries: { retry: false } },
		}),
		api: {
			...use.api,
			[use.remove.route]: answer(use.remove.route, use.remove.answer),
			[use.restore.route]: answer(
				use.restore.route,
				use.restore.answer,
				refusal,
			),
		},
	});
	await use.open();
	await waitForUi(() =>
		expect(told.done.map((c) => c.what)).toEqual([use.what]),
	);
	expect(document.querySelector("[role=alertdialog]")).toBeNull();
	const action = told.done[0]?.action;
	if (!action || !("onClick" in action)) throw new Error("no Undo offered");
	expect(action.label).toBe("Undo");
	await act(async () => action.onClick());
	await waitForUi(() =>
		expect(sent).toEqual([
			{ route: use.remove.route, body: use.remove.sends },
			{ route: use.restore.route, body: use.restore.sends },
		]),
	);
}

describe.each(REMOVALS)("removing $name", (use) => {
	it("happens at once, and Undo asks the server to put it back", async () => {
		await removeThenUndo(use);
		expect(told.failed).toEqual([]);
	});

	it.each([
		ENDED,
		"Something with that name was added again. Remove it, then undo.",
	])(
		"says the server's sentence when Undo is refused: %s",
		async (sentence) => {
			await removeThenUndo(use, sentence);
			await waitForUi(() =>
				expect(told.failed.map((f) => f.what)).toEqual([sentence]),
			);
		},
	);
});
