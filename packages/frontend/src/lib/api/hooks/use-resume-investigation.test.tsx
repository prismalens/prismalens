// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "@/lib/feedback";
import { feedbackScreen } from "@/test/feedback-screen";

const toast = vi.hoisted(() => vi.fn());

import {
	type ApiRequest,
	renderHookWithApp,
	renderWithApp,
} from "@/test/render";
import {
	useInvestigation,
	useResumeInvestigation,
} from "./use-investigations-orpc";

/** A run's Resume as the app shows it: only while the run holds a cut turn. */
function ResumeButton({ id }: { id: string }) {
	const inv = useInvestigation(id).data;
	const resume = useResumeInvestigation("inline");
	if (!inv?.cut) return <span data-testid="no-resume" />;
	const { turnId } = inv.cut;
	return (
		<button
			type="button"
			data-testid="resume"
			onClick={() => resume.mutate({ id, turnId })}
		>
			Resume
		</button>
	);
}

beforeEach(() =>
	sendFeedbackTo(({ onOpenChange: _, ...t }) => {
		toast(t);
		return { id: "t", dismiss: () => {}, update: () => {} };
	}),
);

it("a refused Resume re-reads the run, so a stale tab's button goes once the turn has moved on (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	let moved = false;
	const { container } = await renderWithApp(<ResumeButton id="run-1" />, {
		api: {
			"investigations.get": () => ({
				id: "run-1",
				status: "completed",
				cut: moved ? null : { turnId: "turn-1", cause: "restart" },
			}),
			"investigations.resume": () => {
				moved = true;
				throw new Error(
					"That turn is no longer the one to resume. Reload the thread.",
				);
			},
		},
	});
	await vi.waitFor(() =>
		expect(container.querySelector('[data-testid="resume"]')).not.toBeNull(),
	);

	await act(async () =>
		container
			.querySelector<HTMLButtonElement>('[data-testid="resume"]')
			?.click(),
	);

	await vi.waitFor(() =>
		expect(container.querySelector('[data-testid="no-resume"]')).not.toBeNull(),
	);
	expect(container.querySelector('[data-testid="resume"]')).toBeNull();
});

it("a refused Resume says why in a toast even when the button that fired it is gone (#1334 L3)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	toast.mockClear();
	const queryClient = new QueryClient({
		defaultOptions: { mutations: { retry: false } },
	});
	const reason = "That turn is no longer the one to resume. Reload the thread.";
	const { result, unmount } = await renderHookWithApp(
		() => useResumeInvestigation(),
		{
			queryClient,
			api: {
				"investigations.resume": async () => {
					await new Promise((r) => setTimeout(r, 20));
					throw new Error(reason);
				},
			},
		},
	);

	result.current.mutate({ id: "run-1", turnId: "turn-1" });
	unmount();
	await vi.waitFor(() =>
		expect(toast).toHaveBeenCalledWith({
			title: "Run not resumed",
			description: `${reason} Its thread shows whether it is still running.`,
			variant: "destructive",
			duration: Number.POSITIVE_INFINITY,
		}),
	);
});

it("a refused Resume stays said through another run's Resume, and clears once its own run resumes, inline too", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const screen = feedbackScreen();
	let refuse = true;
	const asked: unknown[] = [];
	const { result } = await renderHookWithApp(
		() => ({
			home: useResumeInvestigation(),
			inline: useResumeInvestigation("inline"),
		}),
		{
			api: {
				"investigations.resume": (req: ApiRequest) => {
					asked.push([req.params.id, req.body]);
					if (refuse) throw new Error("Offline.");
					return {};
				},
			},
		},
	);
	const said =
		"Run not resumed: Offline. Its thread shows whether it is still running.";
	const resume = (by: "home" | "inline", id: string) =>
		act(async () => {
			await result.current[by].mutateAsync({ id, turnId: "t" }).catch(() => {});
		});
	await resume("home", "run-1");
	expect(screen.standing()).toBe(said);
	refuse = false;
	await resume("home", "run-2");
	expect(screen.standing()).toBe(said);
	await resume("inline", "run-1");
	expect(screen.standing()).toBeNull();
	expect(asked).toEqual([
		["run-1", { turnId: "t" }],
		["run-2", { turnId: "t" }],
		["run-1", { turnId: "t" }],
	]);
});
