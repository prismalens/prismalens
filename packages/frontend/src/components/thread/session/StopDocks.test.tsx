// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	HarnessStatus,
	TerminalAvailability,
} from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { reconnectNow } from "@/lib/api/live-refresh";
import { formatClock } from "@/lib/format-time";
import { SignInButton } from "./SignInButton";
import {
	ConnectionDock,
	FailedDock,
	failedCause,
	InterruptedDock,
	ScheduledFailedDock,
} from "./StopDocks";

let availability: TerminalAvailability | undefined = {
	available: true,
} as never;
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => availability,
}));

const runNow = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useRunScheduleNow: () => runNow,
}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	Link: ({
		children,
		to,
		search,
		...rest
	}: {
		children: React.ReactNode;
		to: string;
		search?: Record<string, string>;
	}) => (
		<a href={`${to}?${new URLSearchParams(search).toString()}`} {...rest}>
			{children}
		</a>
	),
}));

vi.mock("@/lib/api/live-refresh", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/api/live-refresh")>();
	return {
		...actual,
		reconnectNow: vi.fn(),
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	availability = { available: true } as never;
	await act(async () => root.unmount());
	container.remove();
	vi.clearAllMocks();
});

describe("InterruptedDock", () => {
	it("names an agent exit as the cause, not a restart (#1334 L3)", async () => {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<InterruptedDock cause="agent_exit" onResume={vi.fn()} />
				</TooltipProvider>,
			),
		);

		const dock = container.querySelector('[data-testid="interrupted-dock"]');
		expect(dock?.textContent).toContain("Interrupted by agent exit");
		expect(dock?.textContent).not.toContain("restart");
	});

	it.each([
		["sign_in", "Interrupted: sign-in needed"],
		["sleep", "Interrupted by sleep"],
		["reopen", "Interrupted: the conversation didn't reopen"],
	] as const)(
		"names a %s cut as its cause (#1334 L3)",
		async (cause, label) => {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<InterruptedDock cause={cause as never} onResume={vi.fn()} />
					</TooltipProvider>,
				),
			);

			const dock = container.querySelector('[data-testid="interrupted-dock"]');
			expect(dock?.textContent).toContain(label);
		},
	);

	it.each(["sign_in", "sleep", "reopen"] as const)(
		"a %s cut dock mentions neither restart nor PrismaLens stopped (#1334 L3)",
		async (cause) => {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<InterruptedDock cause={cause as never} onResume={vi.fn()} />
					</TooltipProvider>,
				),
			);

			const dock = container.querySelector('[data-testid="interrupted-dock"]');
			expect(dock?.textContent).not.toContain("restart");
			expect(dock?.textContent).not.toContain("PrismaLens stopped");
		},
	);

	// 14d81ef5f moves the reason into a hint, so the dock renders inside TooltipProvider.
	// adab5e11c: the dock is the page's one restart notice, so it carries what may not have finished.
	it("shows Interrupted by restart with what may not have finished, and Resume calls onResume", async () => {
		const onResume = vi.fn();
		await act(async () =>
			root.render(
				<TooltipProvider>
					<InterruptedDock onResume={onResume} />
				</TooltipProvider>,
			),
		);

		const dock = container.querySelector('[data-testid="interrupted-dock"]');
		expect(dock?.textContent).toContain("Interrupted by restart");

		const next = container.querySelector(
			'[data-testid="interrupted-dock-next"]',
		);
		expect(next?.textContent).toBe(
			"Its last command may or may not have finished.",
		);

		const resumeBtn = container.querySelector(
			'[data-testid="interrupted-dock-resume"]',
		) as HTMLButtonElement;
		expect(resumeBtn).not.toBeNull();
		expect(resumeBtn.textContent).toBe("Resume");
		await act(async () => {
			resumeBtn.click();
		});
		expect(onResume).toHaveBeenCalledTimes(1);
	});

	// 14d81ef5f moves the reason into a hint, so the dock renders inside TooltipProvider.
	// adab5e11c: the reason reads on the dock, not only in its hint.
	it("shows Not resumed with its reason when notResumed is provided", async () => {
		const reason = "Resume after a restart is off in Settings.";
		await act(async () =>
			root.render(
				<TooltipProvider>
					<InterruptedDock notResumed={reason} onResume={vi.fn()} />
				</TooltipProvider>,
			),
		);

		const next = container.querySelector(
			'[data-testid="interrupted-dock-next"]',
		);
		expect(next?.textContent).toBe(`Not resumed: ${reason}`);
	});

	it("a sign_in cut with a command offers Sign in before Resume, titled with the command (#1334)", async () => {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<InterruptedDock
						cause="sign_in"
						signIn="codex login"
						onResume={vi.fn()}
					/>
				</TooltipProvider>,
			),
		);
		const signIn = container.querySelector<HTMLButtonElement>(
			'[data-testid="interrupted-dock-sign-in"]',
		);
		const resume = container.querySelector<HTMLButtonElement>(
			'[data-testid="interrupted-dock-resume"]',
		);
		expect(signIn?.textContent).toBe("Sign in");
		expect(signIn?.title).toBe("Run codex login, then Resume");
		expect(resume?.textContent).toBe("Resume");
		if (!signIn || !resume)
			throw new Error("the dock rendered no Sign in or Resume");
		expect(
			signIn.compareDocumentPosition(resume) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});

	it.each(["restart", "agent_exit", "sleep", "reopen"] as const)(
		"a %s cut offers no Sign in even when a command is passed (#1334)",
		async (cause) => {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<InterruptedDock
							cause={cause}
							signIn="codex login"
							onResume={vi.fn()}
						/>
					</TooltipProvider>,
				),
			);
			expect(
				container.querySelector('[data-testid="interrupted-dock-sign-in"]'),
			).toBeNull();
			expect(
				container.querySelector('[data-testid="interrupted-dock-resume"]')
					?.textContent,
			).toBe("Resume");
		},
	);

	it.each([null, undefined, ""] as const)(
		"a sign_in cut with signIn=%j offers no Sign in, only Resume (#1334)",
		async (signIn) => {
			await act(async () =>
				root.render(
					<TooltipProvider>
						<InterruptedDock
							cause="sign_in"
							signIn={signIn}
							onResume={vi.fn()}
						/>
					</TooltipProvider>,
				),
			);
			expect(
				container.querySelector('[data-testid="interrupted-dock-sign-in"]'),
			).toBeNull();
			expect(
				container.querySelector('[data-testid="interrupted-dock-resume"]')
					?.textContent,
			).toBe("Resume");
		},
	);

	it("on a paired device Sign in shows the command and says Resume picks the thread up (#1334)", async () => {
		availability = { available: false, reason: "not-host" } as never;
		await act(async () =>
			root.render(
				<TooltipProvider>
					<InterruptedDock
						cause="sign_in"
						signIn="codex login"
						onResume={vi.fn()}
					/>
				</TooltipProvider>,
			),
		);
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>(
					'[data-testid="interrupted-dock-sign-in"]',
				)
				?.click(),
		);
		expect(
			document.body.querySelector('[data-testid="sign-in-command"] code')
				?.textContent,
		).toBe("codex login");
		expect(
			document.body.querySelector('[data-testid="sign-in-on-host"] p')
				?.textContent,
		).toBe(
			"Run this on the machine PrismaLens runs on. Once it is signed in, Resume picks the thread up where it stopped.",
		);
	});
});

describe("SignInButton then (#1334)", () => {
	it.each([
		[undefined, "Retry"],
		["Retry", "Retry"],
		["Resume", "Resume"],
	] as const)(
		"then=%j names %s in the paired-device popover",
		async (then, word) => {
			availability = { available: false, reason: "not-host" } as never;
			await act(async () =>
				root.render(
					<TooltipProvider>
						<SignInButton
							command="codex login"
							then={then}
							trigger={(onClick) => (
								<button type="button" data-testid="t" onClick={onClick}>
									Sign in
								</button>
							)}
						/>
					</TooltipProvider>,
				),
			);
			await act(async () =>
				container
					.querySelector<HTMLButtonElement>('[data-testid="t"]')
					?.click(),
			);
			expect(
				document.body.querySelector('[data-testid="sign-in-command"] code')
					?.textContent,
			).toBe("codex login");
			expect(
				document.body.querySelector('[data-testid="sign-in-on-host"] p')
					?.textContent,
			).toBe(
				`Run this on the machine PrismaLens runs on. Once it is signed in, ${word} picks the thread up where it stopped.`,
			);
		},
	);
});

describe("ConnectionDock", () => {
	// 14d81ef5f moves the reason into a hint, so the dock renders inside TooltipProvider.
	it("with fixedAsOf shows Reconnecting, As of time and its Retry now button", async () => {
		const fixedAsOf = Date.parse("2026-11-12T15:30:00.000Z");
		await act(async () =>
			root.render(
				<TooltipProvider>
					<ConnectionDock fixedAsOf={fixedAsOf} />
				</TooltipProvider>,
			),
		);

		const dock = container.querySelector('[data-testid="connection-dock"]');
		expect(dock).not.toBeNull();
		expect(dock?.textContent).toContain("Reconnecting");
		expect(dock?.textContent).toContain(`As of ${formatClock(fixedAsOf)}`);

		const retryBtn = container.querySelector(
			'[data-testid="connection-dock-retry"]',
		) as HTMLButtonElement;
		expect(retryBtn).not.toBeNull();
		expect(retryBtn.textContent).toBe("Retry now");
		await act(async () => {
			retryBtn.click();
		});
		expect(reconnectNow).toHaveBeenCalledTimes(1);
	});
});

describe("FailedDock", () => {
	it("shows Failed with its cause, and Retry calls onRetry", async () => {
		const onRetry = vi.fn();
		await act(async () =>
			root.render(
				<TooltipProvider>
					<FailedDock cause="exit 137" onRetry={onRetry} />
				</TooltipProvider>,
			),
		);
		expect(
			container.querySelector('[data-testid="failed-dock-head"]')?.textContent,
		).toBe("Failed");
		expect(
			container.querySelector('[data-testid="failed-dock-detail"]')
				?.textContent,
		).toBe("exit 137");
		const retry = container.querySelector<HTMLButtonElement>(
			'[data-testid="failed-dock-retry"]',
		);
		await act(async () => retry?.click());
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("has no Retry and no detail when given neither", async () => {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<FailedDock />
				</TooltipProvider>,
			),
		);
		expect(
			container.querySelector('[data-testid="failed-dock-retry"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="failed-dock-detail"]'),
		).toBeNull();
	});
});

describe("FailedDock incompatible ACP protocol (#1489)", () => {
	const agent: HarnessStatus = {
		id: "claude-code",
		label: "Claude Code",
		binary: "claude",
		installed: true,
		runnable: false,
		tested: { version: "2.1.0", date: "2026-11-01" },
		install: "",
		defaultModel: null,
		localDefault: { permission: null },
		modelVia: "acp",
		loginHint: "",
		envModel: null,
		windowsOnlyPath: null,
		cliBinary: "",
		configDir: null,
		providerKeys: [],
		envVars: [],
		models: { source: "harness", asOf: "", entries: [] },
		checked: {
			at: "2026-11-20T10:00:00.000Z",
			outcome: "failed-to-start",
			detail: "failed to start: Unsupported ACP protocol version 2; expected 1",
			version: "3.0.0",
			companionVersion: null,
			servedModel: null,
			effort: null,
			modes: null,
			efforts: null,
			images: false,
			sandbox: null,
		},
	};
	const draw = (error: string, shown: HarnessStatus, onRetry: () => void) =>
		act(async () =>
			root.render(
				<TooltipProvider>
					<FailedDock
						agent={shown}
						error={error}
						cause={error}
						onRetry={onRetry}
					/>
				</TooltipProvider>,
			),
		);

	it.each([
		{
			name: "newer than supported",
			n: 2,
			shown: agent,
			sentence:
				"Claude Code 3.0.0 uses ACP protocol 2; this PrismaLens supports 1. Update PrismaLens, or install the Claude Code version it was tested with (2.1.0).",
		},
		{
			name: "older than supported",
			n: 0,
			shown: agent,
			sentence:
				"Claude Code 3.0.0 uses ACP protocol 0; this PrismaLens supports 1. Update Claude Code.",
		},
		{
			name: "behind an adapter, naming the agent CLI's versions",
			n: 2,
			shown: {
				...agent,
				tested: { version: "0.8.0", date: "2026-11-01", companion: "4.0.0" },
				checked: agent.checked && {
					...agent.checked,
					version: "0.9.0",
					companionVersion: "4.5.6",
				},
			},
			sentence:
				"Claude Code 4.5.6 uses ACP protocol 2; this PrismaLens supports 1. Update PrismaLens, or install the Claude Code version it was tested with (4.0.0).",
		},
	])(
		"a protocol $name says what to do and links Agent settings instead of Retry",
		async ({ n, shown, sentence }) => {
			await draw(
				`Unsupported ACP protocol version ${n}; expected 1`,
				shown,
				vi.fn(),
			);
			expect
				.soft(
					container.querySelector('[data-testid="failed-dock-detail"]')
						?.textContent,
				)
				.toBe(sentence);
			const link = Array.from(container.querySelectorAll("a")).find(
				(a) => a.textContent === "Agent settings",
			);
			expect
				.soft(link?.getAttribute("href"))
				.toBe("/settings?tab=agent&agent=claude-code");
			expect(
				container.querySelector('[data-testid="failed-dock-retry"]'),
			).toBeNull();
		},
	);

	it("an unrelated failure of the same agent keeps its cause and Retry", async () => {
		const onRetry = vi.fn();
		await draw("exit 137", agent, onRetry);
		expect(
			container.querySelector('[data-testid="failed-dock-detail"]')
				?.textContent,
		).toBe("exit 137");
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="failed-dock-retry"]')
				?.click(),
		);
		expect(onRetry).toHaveBeenCalledTimes(1);
	});
});

describe("ScheduledFailedDock", () => {
	it("runs the schedule again from Retry and opens the new run", async () => {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<ScheduledFailedDock cause={null} scheduleId="sch-1" />
				</TooltipProvider>,
			),
		);
		const retry = container.querySelector<HTMLButtonElement>(
			'[data-testid="failed-dock-retry"]',
		);
		expect(retry?.textContent).toBe("Retry");
		await act(async () => retry?.click());
		expect(runNow.mutate).toHaveBeenCalledTimes(1);
		const [input, opts] = runNow.mutate.mock.calls[0] as [
			{ id: string },
			{ onSuccess: (t: { run: { id: string } | null }) => void },
		];
		expect(input).toEqual({ id: "sch-1" });
		opts.onSuccess({ run: { id: "run-9" } });
		expect(navigate).toHaveBeenCalledWith({
			to: "/schedules/$id/runs/$runId",
			params: { id: "sch-1", runId: "run-9" },
		});
	});
});

describe("failedCause", () => {
	const said = "checkout-api answered 502 on every health probe";

	it("is the agent's words even when its last message says them too", () => {
		expect(failedCause("Claude Code", said, undefined)).toBe(said);
	});

	// adab5e11c: a failure with no recorded error says what is known and what to do.
	it("is the failure sentence, with Retry, when nothing was recorded", () => {
		expect(failedCause("Claude Code", null, undefined)).toBe(
			"The agent's session ended without giving a reason. Retry runs it again from here.",
		);
	});
});
