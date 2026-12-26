// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, useMutation } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToast } from "@/hooks/use-toast";
import { ConnectionError } from "@/lib/api/orpc-client";
import { resetFeedback } from "@/lib/feedback";
import { BANNER_WAIT_MS, saveErrors } from "@/lib/save-errors";
import { queryClient as appClient } from "@/router";
import { type RenderedApp, renderWithApp } from "@/test/render";

const REFUSAL = "This device can view and answer, not change this.";

let toasts: ReturnType<typeof useToast>;
let saved: string[];
function Save({ error, ownError }: { error?: Error; ownError?: string }) {
	toasts = useToast();
	const save = useMutation({
		mutationFn: async () => {
			if (error) throw error;
			saved.push("saved");
		},
		meta: { ownError },
	});
	return (
		<button type="button" onClick={() => save.mutate()}>
			Save
		</button>
	);
}
const client = () => new QueryClient({ mutationCache: saveErrors() });
const press = (app: RenderedApp) =>
	act(async () => {
		app.container.querySelector("button")?.click();
		await vi.advanceTimersByTimeAsync(1);
	});
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const open = () =>
	toasts.toasts
		.filter((t) => t.open !== false)
		.map((t) => ({ id: t.id, title: t.title, variant: t.variant }));

beforeEach(() => {
	vi.useFakeTimers();
	saved = [];
});
afterEach(() => {
	act(() => {
		resetFeedback();
		toasts.dismiss();
	});
	document.documentElement.removeAttribute("data-reconnecting");
	vi.useRealTimers();
});

describe("a save that fails", () => {
	it("shows the server's sentence and nothing else as a toast", async () => {
		const app = await renderWithApp(<Save error={new Error(REFUSAL)} />, {
			queryClient: client(),
		});
		await press(app);
		expect(open()).toEqual([
			{ id: expect.any(String), title: REFUSAL, variant: "destructive" },
		]);
		expect(toasts.toasts[0]?.description).toBeUndefined();
	});

	it("on the app's own client shows the same toast", async () => {
		const app = await renderWithApp(<Save error={new Error(REFUSAL)} />, {
			queryClient: appClient,
		});
		await press(app);
		expect(open().map((t) => t.title)).toEqual([REFUSAL]);
	});

	it("again while its toast shows keeps that one toast, and tells again once it closed", async () => {
		const app = await renderWithApp(<Save error={new Error(REFUSAL)} />, {
			queryClient: client(),
		});
		await press(app);
		const first = open()[0]?.id;
		await press(app);
		expect(open().map((t) => t.id)).toEqual([first]);

		// The person's close: Radix reports it through onOpenChange.
		act(() => toasts.toasts[0]?.onOpenChange?.(false));
		expect(open()).toEqual([]);
		await press(app);
		expect(open().map((t) => t.title)).toEqual([REFUSAL]);
	});

	it("stays told when another save, another thing's or another field's lands, and goes once the same one does", async () => {
		let error: Error | undefined = new Error(REFUSAL);
		const queryClient = client();
		const run = (key: string, variables: Record<string, unknown>) =>
			act(async () => {
				void queryClient
					.getMutationCache()
					.build(queryClient, {
						mutationKey: [key],
						mutationFn: async (_: Record<string, unknown>) => {
							if (error) throw error;
						},
					})
					.execute(variables)
					.catch(() => {});
				await vi.advanceTimersByTimeAsync(1);
			});
		await renderWithApp(<Save />, { queryClient });
		await run("a", { id: "x", pinned: true });
		error = undefined;
		await run("b", { id: "x", pinned: true });
		await run("a", { id: "y", pinned: true });
		await run("a", { id: "x", title: "New" });
		expect(open().map((t) => t.title)).toEqual([REFUSAL]);
		await run("a", { id: "x", pinned: false });
		expect(open()).toEqual([]);

		error = new Error(REFUSAL);
		await run("a", { levels: { codex: "full" } });
		error = undefined;
		await run("a", { levels: { claude: "full" } });
		expect(open().map((t) => t.title)).toEqual([REFUSAL]);
		await run("a", { levels: { codex: "ask" } });
		expect(open()).toEqual([]);
	});

	it("goes when a save of the same name works, whatever else the two wrote", async () => {
		const queryClient = client();
		const run = (error: Error | undefined, variables: object) =>
			act(async () => {
				void queryClient
					.getMutationCache()
					.build(queryClient, {
						mutationKey: ["pick", variables],
						mutationFn: async (_: object) => {
							if (error) throw error;
						},
						meta: { saves: (v) => `pick:${(v as { id: string }).id}` },
					})
					.execute(variables)
					.catch(() => {});
				await vi.advanceTimersByTimeAsync(1);
			});
		await renderWithApp(<Save />, { queryClient });
		await run(new Error(REFUSAL), { id: "x", connectionId: "a" });
		await run(undefined, { id: "y", connectionId: "b" });
		expect(open().map((t) => t.title)).toEqual([REFUSAL]);
		await run(undefined, { id: "x", connectionId: "b" });
		expect(open()).toEqual([]);
	});

	it("with a place of its own to say so shows no toast", async () => {
		const app = await renderWithApp(
			<Save error={new Error(REFUSAL)} ownError="The line under the field" />,
			{ queryClient: client() },
		);
		await press(app);
		await wait(BANNER_WAIT_MS);
		expect(open()).toEqual([]);
	});

	it("that lands shows no toast", async () => {
		const app = await renderWithApp(<Save />, { queryClient: client() });
		await press(app);
		expect(saved).toEqual(["saved"]);
		expect(open()).toEqual([]);
	});
});

describe("a save that never reached the server", () => {
	it("adds no toast when the connection's own line shows, even just after the failure", async () => {
		const app = await renderWithApp(<Save error={new ConnectionError()} />, {
			queryClient: client(),
		});
		await press(app);
		document.documentElement.setAttribute("data-reconnecting", "");
		await wait(BANNER_WAIT_MS);
		expect(open()).toEqual([]);
	});

	it("is not told when the same save works before the wait ends", async () => {
		let error: Error | undefined = new ConnectionError();
		const queryClient = client();
		const run = () =>
			act(async () => {
				void queryClient
					.getMutationCache()
					.build(queryClient, {
						mutationKey: ["a"],
						mutationFn: async () => {
							if (error) throw error;
							saved.push("saved");
						},
					})
					.execute(undefined)
					.catch(() => {});
				await vi.advanceTimersByTimeAsync(1);
			});
		await renderWithApp(<Save />, { queryClient });
		await run();
		error = undefined;
		await run();
		await wait(BANNER_WAIT_MS);
		expect(saved).toEqual(["saved"]);
		expect(open()).toEqual([]);
	});

	it("is told once when no line shows, however many failed together", async () => {
		const app = await renderWithApp(<Save error={new ConnectionError()} />, {
			queryClient: client(),
		});
		await press(app);
		await press(app);
		expect(open()).toEqual([]);
		await wait(BANNER_WAIT_MS);
		expect(open().map((t) => t.title)).toEqual([
			"Unable to connect to API server",
		]);
	});
});
