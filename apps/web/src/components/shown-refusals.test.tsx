// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeFields } from "@/components/settings/AgentDetail";
import {
	PrDefaults,
	PullRequestSettings,
} from "@/components/settings/SourceDisplaySettings";
import { TelemetryConsent } from "@/components/settings/TelemetrySettings";
import { PrSubscriptions } from "@/components/thread/panel/PrSubscriptions";
import { RerunLine } from "@/components/thread/panel/PrView";
import { SubagentPane } from "@/components/thread/SubagentPane";
import { PriceOverrides } from "@/components/usage/PriceOverrides";
import { operatorQueryOptions } from "@/hooks/use-operator";
import { resetFeedback } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { feedbackScreen } from "@/test/feedback-screen";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";

vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	Link: ({ children }: { children?: ReactNode }) => <a href="/x">{children}</a>,
	useNavigate: () => () => {},
	useLocation: () => ({ hash: "" }),
}));

const REFUSAL = "This device can view and answer, not change this.";
const refuse = () => {
	throw new Error(REFUSAL);
};
const PRICE = {
	agent: "codex",
	provider: null,
	model: "m1",
	perMillion: { input: 1, output: 2 },
};
let screen: ReturnType<typeof feedbackScreen>;
beforeEach(() => {
	screen = feedbackScreen();
	vi.stubGlobal("reportError", vi.fn());
});
afterEach(() => {
	resetFeedback();
	vi.unstubAllGlobals();
});

async function open(ui: ReactNode, api: ApiMap) {
	const queryClient = new QueryClient({
		mutationCache: saveErrors(),
		defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
	});
	queryClient.setQueryData(operatorQueryOptions(queryClient).queryKey, {
		via: "device",
		scopes: ["admin:access"],
	});
	const app = await renderWithApp(ui, { queryClient, api });
	const find = async (selector: string) => {
		await waitForUi(() =>
			expect(document.querySelectorAll(selector)).not.toHaveLength(0),
		);
		return document.querySelector(selector) as HTMLElement;
	};
	return {
		app,
		find,
		click: async (selector: string) => {
			const el = await find(selector);
			await act(async () => el.click());
		},
	};
}
/** How often the reason is on the page or in the notice, however it is drawn. */
const said = (words: string) =>
	`${document.body.innerHTML} ${screen.shown() ?? ""}`.split(words).length - 1;

const context = { prStatus: true, prLinks: "panel" };
const button =
	(text: string) => async (o: Awaited<ReturnType<typeof open>>) => {
		await waitForUi(() => expect(o.app.container.textContent).toContain(text));
		const el = [...o.app.container.querySelectorAll("button")].find(
			(b) => b.textContent === text,
		);
		await act(async () => el?.click());
	};

describe("a refused save shows the server's reason once", () => {
	it.each<{
		where: string;
		ui: ReactNode;
		api: ApiMap;
		press: (o: Awaited<ReturnType<typeof open>>) => Promise<void>;
	}>([
		{
			where: "Settings, Pull requests",
			ui: <PullRequestSettings />,
			api: {
				"settings.threadContext.get": context,
				"settings.threadContext.update": refuse,
				"settings.harnesses.getSettings": {},
				"sources.gitHosts": [],
			},
			press: (o: Awaited<ReturnType<typeof open>>) =>
				o.click('[data-testid="sources-pr-status"]:not([disabled])'),
		},
		{
			where: "the project defaults for pull requests",
			ui: <PrDefaults />,
			api: {
				"settings.threadContext.get": context,
				"settings.threadContext.update": refuse,
			},
			press: (o: Awaited<ReturnType<typeof open>>) =>
				o.click('button[role="switch"]:not([disabled])'),
		},
		{
			where: "the usage data question on Home",
			ui: <TelemetryConsent />,
			api: {
				"settings.telemetry.get": {
					choice: null,
					enabled: false,
					forcedOff: false,
					recentlySent: [],
				},
				"settings.telemetry.update": refuse,
			},
			press: button("Don't share"),
		},
		{
			where: "the price list",
			ui: <PriceOverrides agents={["codex"]} />,
			api: { "usage.prices": { prices: [PRICE] }, "usage.setPrices": refuse },
			press: button("Remove"),
		},
		{
			where: "a pull request with no subscriptions",
			ui: <PrSubscriptions threadId="t1" prId="p1" />,
			api: {
				"prSubscriptions.list": { subscriptions: [] },
				"prSubscriptions.create": refuse,
			},
			press: (o: Awaited<ReturnType<typeof open>>) =>
				o.click('[data-testid="pr-sub-start"]'),
		},
		{
			where: "a sub-agent continued as a thread",
			ui: (
				<SubagentPane
					runId="r1"
					agent={{
						sessionId: "s1",
						parent: [],
						title: "Check the pool",
						task: null,
						state: "completed",
						canCancel: false,
						step: null,
						startedAt: "2026-11-06T10:00:00Z",
						textCapped: false,
					}}
					events={[]}
					live={false}
					cwd={null}
					onOpenSubagent={() => {}}
				/>
			),
			api: {
				"threadRuns.subagentEvents": { events: [], capped: false },
				"threads.continueSubagent": refuse,
			},
			press: (o: Awaited<ReturnType<typeof open>>) =>
				o.click('[data-testid="subagent-continue"]'),
		},
	])("$where", async ({ ui, api, press }) => {
		const o = await open(ui, api);
		await press(o);
		await waitForUi(() => expect(said(REFUSAL)).toBe(1));
	});
});

describe("a refusal that answers late", () => {
	it("still says why under its field when another field saved meanwhile", async () => {
		let answer = () => {};
		const sent: unknown[] = [];
		const saved: unknown[] = [];
		const o = await open(<RuntimeFields id="codex" />, {
			"settings.harnesses.getHarnesses": {
				harnesses: [
					{
						id: "codex",
						label: "Codex",
						binary: "codex",
						configDir: { envKey: "CODEX_HOME", shownDefault: "~/.codex" },
						envVars: [],
					},
				],
			},
			"settings.harnesses.getSettings": { canEditRuntime: true },
			"settings.harnesses.updateSettings": ({ body }: ApiRequest) => {
				sent.push(body);
				if ("binaryPaths" in (body as object))
					return new Promise((_, reject) => {
						answer = () => reject(new Error(REFUSAL));
					});
				saved.push(body);
				return { canEditRuntime: true };
			},
		});
		const write = async (testId: string) => {
			const input = (await o.find(
				`[data-testid="${testId}"]:not([readonly])`,
			)) as HTMLInputElement;
			await act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(input, "/x");
				input.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await act(async () => {
				input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
			});
		};
		await write("runtime-binary-input");
		await write("runtime-config-dir-input");
		await waitForUi(() =>
			expect(saved).toEqual([{ configDirs: { codex: "/x" } }]),
		);
		expect(sent).toEqual([
			{ binaryPaths: { codex: "/x" } },
			{ configDirs: { codex: "/x" } },
		]);
		expect(said(REFUSAL)).toBe(0);
		await act(async () => answer());
		const line = await o.find('[data-testid="runtime-binary-error"]');
		expect(line.textContent).toBe(REFUSAL);
		expect(said(REFUSAL)).toBe(1);
	});
});

it("a re-run that was not sent says why on its row", async () => {
	const o = await open(
		<RerunLine
			run={{ id: "c1" } as never}
			state={{
				key: "k",
				pending: false,
				result: null,
				failed: true,
				why: REFUSAL,
			}}
			kit={{} as never}
		/>,
		{},
	);
	const line = await o.find('[data-testid="state-problem"]');
	expect(line.textContent).toContain(`Re-run didn't send: ${REFUSAL}`);
});
