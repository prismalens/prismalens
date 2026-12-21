// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { TerminalAvailability } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunStrip } from "./RunStrip";

let availability: TerminalAvailability | undefined = {
	available: false,
	reason: "not-host",
} as never;

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => availability,
}));
vi.mock("@/components/incidents/RunTree", () => ({ RunDot: () => null }));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const queryClient = new QueryClient();
const Providers = ({ children }: { children: ReactNode }) => (
	<QueryClientProvider client={queryClient}>
		<TooltipProvider>{children}</TooltipProvider>
	</QueryClientProvider>
);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	availability = { available: false, reason: "not-host" } as never;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.clearAllMocks();
});

const stripActions = () =>
	Array.from(
		container.querySelectorAll(
			'[data-testid="run-strip-sign-in"], [data-testid="run-strip-resume"], [data-testid="run-strip-retry"]',
		),
	).map((el) => el.getAttribute("data-testid"));

describe("RunStrip sign-in order, title and paired popover (#1334)", () => {
	it("renders Sign in before Resume, sets the Resume title, and passes then=Resume to SignInButton", async () => {
		await act(async () =>
			root.render(
				<Providers>
					<RunStrip
						state="failed"
						kind="interrupted"
						label="Run 1 interrupted"
						detail="Codex's sign-in expired"
						signIn={{ agent: "codex", command: "codex login" }}
						onResume={() => {}}
					/>
				</Providers>,
			),
		);

		expect(stripActions()).toEqual(["run-strip-sign-in", "run-strip-resume"]);
		const signIn = container.querySelector<HTMLButtonElement>(
			'[data-testid="run-strip-sign-in"]',
		);
		expect(signIn?.getAttribute("title")).toBe("Run codex login, then Resume");

		await act(async () => signIn?.click());
		expect(
			document.body.querySelector('[data-testid="sign-in-on-host"] p')
				?.textContent,
		).toBe(
			"Run this on the machine PrismaLens runs on. Once it is signed in, Resume picks the thread up where it stopped.",
		);
	});

	it("renders Sign in before Retry, sets the Retry title, and passes then=Retry to SignInButton when onResume is absent", async () => {
		await act(async () =>
			root.render(
				<Providers>
					<RunStrip
						state="failed"
						kind="failed"
						label="Run 1 failed"
						detail="Codex is not signed in"
						signIn={{ agent: "codex", command: "codex login" }}
						onRetry={() => {}}
					/>
				</Providers>,
			),
		);

		expect(stripActions()).toEqual(["run-strip-sign-in", "run-strip-retry"]);
		const signIn = container.querySelector<HTMLButtonElement>(
			'[data-testid="run-strip-sign-in"]',
		);
		expect(signIn?.getAttribute("title")).toBe("Run codex login, then Retry");

		await act(async () => signIn?.click());
		expect(
			document.body.querySelector('[data-testid="sign-in-on-host"] p')
				?.textContent,
		).toBe(
			"Run this on the machine PrismaLens runs on. Once it is signed in, Retry picks the thread up where it stopped.",
		);
	});
});
