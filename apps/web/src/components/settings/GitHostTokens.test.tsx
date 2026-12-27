// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitHostView } from "@prismalens/contracts/schemas";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useToast } from "@/hooks/use-toast";
import { resetFeedback } from "@/lib/feedback";
import { saveErrors } from "@/lib/save-errors";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { GitHostTokens } from "./GitHostTokens";

const REFUSAL = "This device can view and answer, not change this.";
const token = (connectionId: string, label: string) => ({
	connectionId,
	label,
	fingerprint: connectionId,
	status: "connected",
	testedAt: null,
	pinnedRepos: [],
});
const host = {
	host: "github.com",
	ambiguous: true,
	stored: [token("a", "work"), token("b", "home")],
	unpinnedRepos: [
		{ repositoryId: "repo-1", url: "https://github.com/org/repo1" },
	],
} as unknown as GitHostView;

let toasts: ReturnType<typeof useToast>;
let sent: unknown[];
function Page() {
	toasts = useToast();
	return <GitHostTokens host={host} onReplace={() => {}} onDelete={() => {}} />;
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

async function pick(answer: () => unknown) {
	const app = await renderWithApp(<Page />, {
		api: {
			"repositories.setCredential": ({ params, body }: ApiRequest) => {
				sent.push({ params, body });
				return answer();
			},
		},
		queryClient: new QueryClient({ mutationCache: saveErrors() }),
	});
	const trigger = app.container.querySelector(
		'[data-testid="pick-token-select"]',
	) as HTMLElement;
	await act(async () => {
		trigger.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				button: 0,
				ctrlKey: false,
				pointerType: "mouse",
			}),
		);
	});
	const option = Array.from(
		document.querySelectorAll<HTMLElement>('[role="option"]'),
	).find((o) => o.textContent === "home") as HTMLElement;
	await act(async () => {
		option.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
		);
	});
	await settle();
	return trigger;
}
const shown = () =>
	toasts.toasts.filter((t) => t.open !== false).map((t) => t.title);

beforeEach(() => {
	sent = [];
});
afterEach(() =>
	act(() => {
		resetFeedback();
		toasts.dismiss();
	}),
);

describe("picking the token a repository clones with", () => {
	it("a refused pick says why and goes back to none picked", async () => {
		const trigger = await pick(() => {
			throw new Error(REFUSAL);
		});
		expect(sent).toEqual([
			{ params: { id: "repo-1" }, body: { connectionId: "b" } },
		]);
		expect(shown()).toEqual([REFUSAL]);
		expect(trigger.textContent).toBe("Pick a token");
	});

	it("a saved pick stays shown", async () => {
		const trigger = await pick(() => ({}));
		expect(shown()).toEqual([]);
		expect(trigger.textContent).toBe("home");
	});
});
