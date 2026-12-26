// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AgentInstance,
	HarnessStatus,
	TerminalAvailability,
} from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { reconnectNow } from "@/lib/api/live-refresh";
import { formatClock } from "@/lib/format-time";
import { threadLogin } from "@/lib/thread-login";
import { SignInButton } from "./SignInButton";
import {
	ConnectionDock,
	DiskDock,
	FailedDock,
	failedCause,
	GoneDock,
	InterruptedDock,
	PausedJobsDock,
	RepoFailedDock,
	ScheduledFailedDock,
} from "./StopDocks";

let availability: TerminalAvailability | undefined = {
	available: true,
} as never;
vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => availability,
}));

const { stage, checkHarness } = vi.hoisted(() => ({
	stage: vi.fn(),
	checkHarness: vi.fn(),
}));
vi.mock("@/lib/api/orpc-client", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/api/orpc-client")>();
	return {
		...actual,
		client: { settings: { harnesses: { checkHarness } } },
	};
});
vi.mock("@/lib/terminal/store", () => ({
	terminalStore: { stage },
	useTerminalState: (pick: (s: { hosts: number }) => unknown) =>
		pick({ hosts: 1 }),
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

const queryClient = new QueryClient();
const Providers = ({ children }: { children: ReactNode }) => (
	<QueryClientProvider client={queryClient}>
		<TooltipProvider>{children}</TooltipProvider>
	</QueryClientProvider>
);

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
				<Providers>
					<InterruptedDock cause="agent_exit" onResume={vi.fn()} />
				</Providers>,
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
					<Providers>
						<InterruptedDock cause={cause as never} onResume={vi.fn()} />
					</Providers>,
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
					<Providers>
						<InterruptedDock cause={cause as never} onResume={vi.fn()} />
					</Providers>,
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
				<Providers>
					<InterruptedDock onResume={onResume} />
				</Providers>,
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
				<Providers>
					<InterruptedDock notResumed={reason} onResume={vi.fn()} />
				</Providers>,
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
				<Providers>
					<InterruptedDock
						cause="sign_in"
						signIn={{ agent: "codex", command: "codex login" }}
						onResume={vi.fn()}
					/>
				</Providers>,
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
					<Providers>
						<InterruptedDock
							cause={cause}
							signIn={{ agent: "codex", command: "codex login" }}
							onResume={vi.fn()}
						/>
					</Providers>,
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

	it.each([null, undefined])(
		"a sign_in cut with signIn=%j offers no Sign in, only Resume (#1334)",
		async (signIn) => {
			await act(async () =>
				root.render(
					<Providers>
						<InterruptedDock
							cause="sign_in"
							signIn={signIn}
							onResume={vi.fn()}
						/>
					</Providers>,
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
				<Providers>
					<InterruptedDock
						cause="sign_in"
						signIn={{ agent: "codex", command: "codex login" }}
						onResume={vi.fn()}
					/>
				</Providers>,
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
					<Providers>
						<SignInButton
							login={{ agent: "codex", command: "codex login" }}
							then={then}
							trigger={(onClick) => (
								<button type="button" data-testid="t" onClick={onClick}>
									Sign in
								</button>
							)}
						/>
					</Providers>,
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
				<Providers>
					<ConnectionDock fixedAsOf={fixedAsOf} />
				</Providers>,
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
				<Providers>
					<FailedDock cause="exit 137" onRetry={onRetry} />
				</Providers>,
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
				<Providers>
					<FailedDock />
				</Providers>,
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
	const FAILED_AT = "2026-11-20T10:00:00.000Z";
	const agent: HarnessStatus = {
		id: "claude-code",
		label: "Claude Code",
		binary: "claude",
		installed: true,
		runnable: false,
		tested: { version: "0.8.0", date: "2026-11-01", companion: "4.0.0" },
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
			at: FAILED_AT,
			outcome: "failed-to-start",
			detail: "failed to start: Unsupported ACP protocol version 2; expected 1",
			version: "7.7.7",
			companionVersion: "4.5.6",
			servedModel: null,
			effort: null,
			modes: null,
			efforts: null,
			images: false,
			sandbox: null,
		},
	};
	const codex: HarnessStatus = { ...agent, id: "codex", label: "Codex" };
	const opencode: HarnessStatus = {
		...agent,
		id: "opencode",
		label: "OpenCode",
		tested: { version: "2.1.0", date: "2026-11-01" },
		checked: agent.checked && { ...agent.checked, companionVersion: null },
	};
	const checkedAt = (
		at: string,
		outcome: "answers-acp" | "failed-to-start",
	): HarnessStatus => ({
		...agent,
		checked: agent.checked && { ...agent.checked, at, outcome },
	});
	const draw = (
		props: Partial<React.ComponentProps<typeof FailedDock>> & {
			error: string;
		},
	) =>
		act(async () =>
			root.render(
				<Providers>
					<FailedDock cause={props.error} onRetry={vi.fn()} {...props} />
				</Providers>,
			),
		);
	const detail = () =>
		container.querySelector('[data-testid="failed-dock-detail"]')?.textContent;
	const settingsLink = () =>
		Array.from(container.querySelectorAll("a")).find(
			(a) => a.textContent === "Agent settings",
		);
	const retry = () =>
		container.querySelector<HTMLButtonElement>(
			'[data-testid="failed-dock-retry"]',
		);
	const unsupported = (n: number) =>
		`Unsupported ACP protocol version ${n}; expected 1`;
	const malformed = "Missing or malformed ACP protocol version; expected 1";

	it.each([
		{
			name: "Claude Code's adapter, newer",
			shown: agent,
			error: unsupported(2),
			runVersion: "0.9.0",
			sentence:
				"Claude Code's ACP adapter 0.9.0 uses protocol 2; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			name: "Claude Code's adapter, older",
			shown: agent,
			error: unsupported(0),
			runVersion: "0.9.0",
			sentence:
				"Claude Code's ACP adapter 0.9.0 uses protocol 0; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			name: "Codex's adapter",
			shown: codex,
			error: unsupported(2),
			runVersion: "0.9.0",
			sentence:
				"Codex's ACP adapter 0.9.0 uses protocol 2; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			name: "native OpenCode, newer",
			shown: opencode,
			error: unsupported(2),
			runVersion: "3.0.0",
			sentence:
				"OpenCode 3.0.0 uses ACP protocol 2; this PrismaLens supports 1. Update PrismaLens, or install the OpenCode version it was tested with (2.1.0).",
		},
		{
			name: "native OpenCode, older",
			shown: opencode,
			error: unsupported(0),
			runVersion: "3.0.0",
			sentence:
				"OpenCode 3.0.0 uses ACP protocol 0; this PrismaLens supports 1. Update OpenCode.",
		},
		{
			name: "a malformed version",
			shown: agent,
			error: malformed,
			runVersion: "0.9.0",
			sentence:
				"Claude Code returned no valid ACP protocol version; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			name: "a malformed version of a failed start",
			shown: codex,
			error: `failed to start: ${malformed}`,
			runVersion: "0.9.0",
			sentence:
				"Codex returned no valid ACP protocol version; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			name: "Claude Code's adapter, the run's version unrecorded",
			shown: agent,
			error: unsupported(2),
			runVersion: undefined,
			sentence:
				"Claude Code's ACP adapter uses protocol 2; this PrismaLens supports 1. Update PrismaLens.",
		},
		{
			name: "native OpenCode, the run's version unrecorded",
			shown: opencode,
			error: unsupported(0),
			runVersion: undefined,
			sentence:
				"OpenCode uses ACP protocol 0; this PrismaLens supports 1. Update OpenCode.",
		},
	])(
		"$name: says what to do from the run's version and links Agent settings",
		async ({ shown, error, runVersion, sentence }) => {
			await draw({ agent: shown, error, runVersion, failedAt: FAILED_AT });
			expect.soft(detail()).toBe(sentence);
			expect
				.soft(settingsLink()?.getAttribute("href"))
				.toBe(`/settings?tab=agent&agent=${shown.id}`);
			expect(retry()).toBeNull();
		},
	);

	it.each([
		{
			name: "an older success",
			at: "2026-11-20T09:59:59.999Z",
			outcome: "answers-acp" as const,
			failedAt: FAILED_AT,
		},
		{
			name: "a success at the failure's instant",
			at: FAILED_AT,
			outcome: "answers-acp" as const,
			failedAt: FAILED_AT,
		},
		{
			name: "a later check that failed",
			at: "2026-11-20T10:00:00.001Z",
			outcome: "failed-to-start" as const,
			failedAt: FAILED_AT,
		},
		{
			name: "a success with no failure time to compare",
			at: "2026-11-20T10:00:00.001Z",
			outcome: "answers-acp" as const,
			failedAt: null,
		},
	])("$name keeps Agent settings", async ({ at, outcome, failedAt }) => {
		await draw({
			agent: checkedAt(at, outcome),
			error: unsupported(2),
			failedAt,
		});
		expect.soft(settingsLink()?.textContent).toBe("Agent settings");
		expect(retry()).toBeNull();
	});

	it.each([unsupported(2), `failed to start: ${malformed}`])(
		"a success checked after the failure restores Retry for %s",
		async (error) => {
			const onRetry = vi.fn();
			await draw({
				agent: checkedAt("2026-11-20T10:00:00.001Z", "answers-acp"),
				error,
				failedAt: FAILED_AT,
				onRetry,
			});
			expect.soft(settingsLink()).toBe(undefined);
			expect(retry()?.textContent).toBe("Retry");
			await act(async () => retry()?.click());
			expect(onRetry).toHaveBeenCalledTimes(1);
		},
	);

	it.each([
		{
			name: "before",
			at: "2026-11-20T09:59:59.999Z",
			link: "Agent settings",
			button: undefined,
			title: undefined,
			runs: [],
		},
		{
			name: "after",
			at: "2026-11-20T10:00:00.001Z",
			link: undefined,
			button: "Retry",
			title: "Run the schedule again",
			runs: [{ id: "sch-1" }],
		},
	])(
		"a scheduled run with a success checked $name its failure offers the matching action",
		async ({ at, link, button, title, runs }) => {
			await act(async () =>
				root.render(
					<Providers>
						<ScheduledFailedDock
							agent={checkedAt(at, "answers-acp")}
							error={unsupported(2)}
							cause={unsupported(2)}
							failedAt={FAILED_AT}
							runVersion="0.9.0"
							scheduleId="sch-1"
						/>
					</Providers>,
				),
			);
			expect.soft(settingsLink()?.textContent).toBe(link);
			expect.soft(retry()?.textContent).toBe(button);
			expect.soft(retry()?.title).toBe(title);
			await act(async () => retry()?.click());
			expect(runNow.mutate.mock.calls.map((c) => c[0])).toEqual(runs);
		},
	);

	it("a scheduled run's refusal names the run's adapter version", async () => {
		await act(async () =>
			root.render(
				<Providers>
					<ScheduledFailedDock
						agent={agent}
						error={unsupported(2)}
						failedAt={FAILED_AT}
						runVersion="0.9.0"
						scheduleId="sch-1"
					/>
				</Providers>,
			),
		);
		expect(detail()).toBe(
			"Claude Code's ACP adapter 0.9.0 uses protocol 2; this PrismaLens supports 1. Update PrismaLens.",
		);
	});

	it.each([
		{
			name: "Claude Code",
			shown: agent,
			adapterPath: "/opt/adapters/claude-agent-acp",
			runVersion: "0.9.0",
			n: 2,
			sentence:
				"Claude Code's ACP adapter at /opt/adapters/claude-agent-acp (0.9.0) uses protocol 2; this PrismaLens supports 1. Update or remove that adapter to use the one PrismaLens ships.",
		},
		{
			name: "Codex, version unrecorded",
			shown: codex,
			adapterPath: "/opt/adapters/codex-acp",
			runVersion: undefined,
			n: 0,
			sentence:
				"Codex's ACP adapter at /opt/adapters/codex-acp uses protocol 0; this PrismaLens supports 1. Update or remove that adapter to use the one PrismaLens ships.",
		},
	])(
		"$name: a run on an adapter from PATH names the run's path, not the current check's",
		async ({ shown, adapterPath, runVersion, n, sentence }) => {
			const current = {
				...shown,
				checked: shown.checked && {
					...shown.checked,
					adapterPath: "/elsewhere/current-adapter",
				},
			};
			await draw({
				agent: current,
				error: unsupported(n),
				adapterPath,
				runVersion,
				failedAt: FAILED_AT,
			});
			expect.soft(detail()).toBe(sentence);
			expect(settingsLink()?.textContent).toBe("Agent settings");
		},
	);

	it("a run on the shipped adapter is not given the current check's PATH adapter", async () => {
		await draw({
			agent: {
				...agent,
				checked: agent.checked && {
					...agent.checked,
					adapterPath: "/elsewhere/current-adapter",
				},
			},
			error: unsupported(2),
			runVersion: "0.9.0",
			failedAt: FAILED_AT,
		});
		expect(detail()).toBe(
			"Claude Code's ACP adapter 0.9.0 uses protocol 2; this PrismaLens supports 1. Update PrismaLens.",
		);
	});

	it("an unrelated failure of the same agent keeps its cause and Retry", async () => {
		const onRetry = vi.fn();
		await draw({ agent, error: "exit 137", onRetry });
		expect(detail()).toBe("exit 137");
		await act(async () => retry()?.click());
		expect(onRetry).toHaveBeenCalledTimes(1);
	});
});

describe("ScheduledFailedDock", () => {
	it("runs the schedule again from Retry and opens the new run", async () => {
		await act(async () =>
			root.render(
				<Providers>
					<ScheduledFailedDock cause={null} scheduleId="sch-1" />
				</Providers>,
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
	it("reaches the stop card whole when the agent's own words run long", async () => {
		const said = `The build tool stopped ${"at a step it does not name ".repeat(12)}end`;
		await act(async () =>
			root.render(
				<Providers>
					<FailedDock cause={failedCause("Claude Code", said, undefined)} />
				</Providers>,
			),
		);
		expect(
			container.querySelector('[data-testid="failed-dock-detail"]')
				?.textContent,
		).toBe(said);
	});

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

describe("Sign in on the thread's own login (#1334 L6)", () => {
	const agent: HarnessStatus = {
		id: "opencode",
		label: "OpenCode",
		binary: "opencode",
		installed: true,
		runnable: true,
		tested: null,
		install: "",
		defaultModel: null,
		localDefault: { permission: null },
		modelVia: "acp",
		loginHint: "Sign in with `opencode auth login`.",
		envModel: null,
		windowsOnlyPath: null,
		cliBinary: "",
		configDir: null,
		providerKeys: [],
		envVars: [],
		models: { source: "harness", asOf: "", entries: [] },
		checked: null,
		signIn: { command: "opencode auth login" },
	};
	const work: AgentInstance = {
		id: "work",
		harness: "opencode",
		label: "Work",
		home: "",
		createdAt: "",
		checked: null,
		localDefault: { permission: null },
		signIn: { command: "opencode auth login --home work" },
	};
	const bare: AgentInstance = { ...work, id: "bare", signIn: null };

	it("a thread on no instance gets the agent's own login", () => {
		expect(threadLogin(agent, [work], null)).toEqual({
			agent: "opencode",
			command: "opencode auth login",
		});
	});

	it("a thread on an isolated instance gets that instance's login, which differs from the agent's", () => {
		const login = threadLogin(agent, [work], "work");
		expect(login).toEqual({
			agent: "opencode",
			agentInstance: "work",
			command: "opencode auth login --home work",
		});
		expect(login?.command).not.toBe(agent.signIn?.command);
	});

	it("an agent whose status carries no signIn takes the command in its loginHint", () => {
		const { signIn: _s, ...absent } = agent;
		expect(threadLogin(absent, [work], undefined)).toEqual({
			agent: "opencode",
			command: "opencode auth login",
		});
	});

	it("an agent whose signIn is null, as a stored login key leaves it, gets no login, though its loginHint has one", () => {
		expect(
			threadLogin({ ...agent, signIn: null }, [work], undefined),
		).toBeNull();
	});

	it.each([
		["is gone", "gone"],
		["has no signIn", "bare"],
	])(
		"a thread whose instance %s gets no login, though the agent has one",
		(_, id) => {
			expect(threadLogin(agent, [work, bare], id)).toBeNull();
		},
	);

	const docks = [
		[
			"InterruptedDock",
			"interrupted-dock-sign-in",
			(signIn: ReturnType<typeof threadLogin>) => (
				<InterruptedDock cause="sign_in" signIn={signIn} onResume={vi.fn()} />
			),
		],
		[
			"FailedDock",
			"failed-dock-sign-in",
			(signIn: ReturnType<typeof threadLogin>) => (
				<FailedDock signIn={signIn} onRetry={vi.fn()} />
			),
		],
	] as const;
	const logins = [
		["default login", null, "opencode auth login; exit", { id: "opencode" }],
		[
			"isolated login",
			"work",
			"opencode auth login --home work; exit",
			{ id: "opencode", agentInstance: "work" },
		],
	] as const;

	it.each(
		docks.flatMap(([dock, testId, draw]) =>
			logins.map(([login, instance, line, check]) => ({
				dock,
				testId,
				draw,
				login,
				instance,
				line,
				check,
			})),
		),
	)(
		"$dock's Sign in on the $login stages $line in a fresh tab and checks $check when the tab ends",
		async ({ testId, draw, instance, line, check }) => {
			await act(async () =>
				root.render(
					<Providers>{draw(threadLogin(agent, [work], instance))}</Providers>,
				),
			);
			await act(async () =>
				container
					.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
					?.click(),
			);
			expect(stage).toHaveBeenCalledTimes(1);
			expect(stage).toHaveBeenCalledWith(line, {
				fresh: true,
				onEnd: expect.any(Function),
			});
			expect(checkHarness).not.toHaveBeenCalled();

			const [, { onEnd }] = stage.mock.calls[0] as [
				string,
				{ onEnd: () => void },
			];
			await act(async () => onEnd());
			expect(checkHarness).toHaveBeenCalledTimes(1);
			expect(checkHarness).toHaveBeenCalledWith(check);
		},
	);
});

const draw = (node: React.ReactNode) =>
	act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>));
const actionsOf = (dock: string) =>
	Array.from(
		container.querySelectorAll<HTMLButtonElement>(
			`button[data-testid^="${dock}-"]`,
		),
	);
const press = (dock: string, label: string) =>
	act(async () => {
		const found = actionsOf(dock).find((b) => b.textContent === label);
		if (!found) throw new Error(`no action ${label}`);
		found.click();
	});

describe("GoneDock", () => {
	const gone = (
		name: string,
		from: "branch" | "commit" | "start",
		branch: string | null,
	) => ({
		name,
		path: `/trees/${name}`,
		from,
		branch,
		head: "0123456789abcdef",
	});
	const calls = () => ({
		onContinue: vi.fn(),
		onStop: vi.fn(),
		onCheck: vi.fn(),
	});

	it("says what comes back and where each new worktree starts, and offers Continue in a new worktree and Stop", async () => {
		const on = calls();
		await draw(
			<GoneDock
				roots={{
					gone: [
						gone("api", "branch", "fix/cart"),
						gone("web", "commit", null),
						gone("lib", "start", null),
					],
					unreachable: [],
				}}
				{...on}
			/>,
		);
		expect(container.textContent).toContain(
			"Later commits were not found in lib. Other committed work comes back. Uncommitted changes in the deleted folders don't. New worktrees: api from fix/cart at 0123456; web from commit 0123456; 1 more",
		);
		await press("gone-dock", "1 more");
		expect(container.textContent).toContain(
			"web from commit 0123456; lib from 0123456, where this thread started.",
		);
		expect(actionsOf("gone-dock").map((b) => b.textContent)).toEqual([
			"Continue in a new worktree",
			"Stop",
		]);
		await press("gone-dock", "Continue in a new worktree");
		expect(on.onContinue).toHaveBeenCalledTimes(1);
		expect(on.onStop).not.toHaveBeenCalled();
		await press("gone-dock", "Stop");
		expect(on.onStop).toHaveBeenCalledTimes(1);
		expect(on.onCheck).not.toHaveBeenCalled();
	});

	it("promises no committed work back when only the starting commit was found", async () => {
		await draw(
			<GoneDock
				roots={{ gone: [gone("lib", "start", null)], unreachable: [] }}
				{...calls()}
			/>,
		);
		expect(container.textContent).not.toContain("ommitted work comes back");
		expect(container.textContent).toContain(
			"Later commits were not found. Uncommitted changes in the deleted folder don't come back. New worktree: lib from 0123456, where this thread started.",
		);
	});

	it("when its repositories can't be read, shows why and offers only Check again", async () => {
		const on = calls();
		await draw(<GoneDock error="Could not reach PrismaLens" {...on} />);
		expect(container.querySelector('[role="alert"]')?.textContent).toBe(
			"Could not reach PrismaLens",
		);
		expect(actionsOf("gone-dock").map((b) => b.textContent)).toEqual([
			"Check again",
		]);
		await press("gone-dock", "Check again");
		expect(on.onCheck).toHaveBeenCalledTimes(1);
	});

	it.each([
		["nothing else gone", []],
		["a worktree also gone", [gone("api", "branch", "main")]],
	])(
		"with an unreachable folder and %s offers Check again and Stop, never a new worktree",
		async (_name, lost) => {
			const on = calls();
			await draw(
				<GoneDock
					roots={{ gone: lost, unreachable: ["/mnt/usb/api"] }}
					{...on}
				/>,
			);
			expect(actionsOf("gone-dock").map((b) => b.textContent)).toEqual([
				"Check again",
				"Stop",
			]);
			expect(container.textContent).not.toContain("new worktree");
			await press("gone-dock", "Check again");
			expect(on.onCheck).toHaveBeenCalledTimes(1);
			expect(on.onContinue).not.toHaveBeenCalled();
		},
	);

	it("with nothing gone and nothing unreachable offers Continue and Stop", async () => {
		const on = calls();
		await draw(<GoneDock roots={{ gone: [], unreachable: [] }} {...on} />);
		expect(actionsOf("gone-dock").map((b) => b.textContent)).toEqual([
			"Continue",
			"Stop",
		]);
		await press("gone-dock", "Continue");
		expect(on.onContinue).toHaveBeenCalledTimes(1);
	});
});

describe("RepoFailedDock", () => {
	const repo = (
		memberId: string,
		name: string,
		over: { failure?: string; skipped?: string } = {},
	) => ({
		memberId,
		name,
		path: `/work/${name}`,
		skipped: over.skipped ?? null,
		failure: over.failure ?? null,
		state: null,
	});
	const failed = repo("m2", "web", { failure: "fatal: invalid reference" });

	it("names the failed repository and its reason, and calls back with its memberId", async () => {
		const onTryAgain = vi.fn();
		const onWithout = vi.fn();
		await draw(
			<RepoFailedDock
				roots={{ roots: [repo("m1", "api"), failed], canStartAgain: true }}
				onTryAgain={onTryAgain}
				onWithout={onWithout}
				onCheck={vi.fn()}
			/>,
		);
		expect(container.textContent).toContain("Couldn't open web");
		expect(container.textContent).toContain("fatal: invalid reference");
		expect(actionsOf("repo-failed-dock").map((b) => b.textContent)).toEqual([
			"Try again",
			"Start without it",
		]);
		expect(
			actionsOf("repo-failed-dock").map((b) => b.getAttribute("aria-label")),
		).toEqual([null, "Start without it: web"]);
		await press("repo-failed-dock", "Try again");
		expect(onTryAgain).toHaveBeenCalledTimes(1);
		expect(onWithout).not.toHaveBeenCalled();
		await press("repo-failed-dock", "Start without it");
		expect(onWithout.mock.calls).toEqual([["m2"]]);
	});

	it.each([
		["it is the only repository", [failed]],
		[
			"every other one is skipped",
			[repo("m1", "api", { skipped: "ignored" }), failed],
		],
	])("offers no Start without when %s", async (_name, roots) => {
		await draw(
			<RepoFailedDock
				roots={{ roots, canStartAgain: true }}
				onTryAgain={vi.fn()}
				onWithout={vi.fn()}
				onCheck={vi.fn()}
			/>,
		);
		expect(actionsOf("repo-failed-dock").map((b) => b.textContent)).toEqual([
			"Try again",
		]);
	});

	it("when its repositories can't be read, offers Check again", async () => {
		const onCheck = vi.fn();
		await draw(
			<RepoFailedDock
				error="Could not reach PrismaLens"
				onTryAgain={vi.fn()}
				onWithout={vi.fn()}
				onCheck={onCheck}
			/>,
		);
		expect(actionsOf("repo-failed-dock").map((b) => b.textContent)).toEqual([
			"Check again",
		]);
		await press("repo-failed-dock", "Check again");
		expect(onCheck).toHaveBeenCalledTimes(1);
	});

	it("offers no actions when the thread cannot start again", async () => {
		await draw(
			<RepoFailedDock
				roots={{ roots: [repo("m1", "api"), failed], canStartAgain: false }}
				onTryAgain={vi.fn()}
				onWithout={vi.fn()}
				onCheck={vi.fn()}
			/>,
		);
		expect(container.textContent).toContain("Couldn't open web");
		expect(container.querySelectorAll("button")).toHaveLength(0);
	});
});

describe("DiskDock", () => {
	it("offers Try again only when given onTryAgain", async () => {
		await draw(<DiskDock onFreeSpace={vi.fn()} />);
		expect(actionsOf("disk-dock").map((b) => b.textContent)).toEqual([
			"Free space",
		]);
		const onTryAgain = vi.fn();
		await draw(<DiskDock onFreeSpace={vi.fn()} onTryAgain={onTryAgain} />);
		expect(actionsOf("disk-dock").map((b) => b.textContent)).toEqual([
			"Free space",
			"Try again",
		]);
		await press("disk-dock", "Try again");
		expect(onTryAgain).toHaveBeenCalledTimes(1);
	});
});

describe("PausedJobsDock", () => {
	const render = (props: {
		count: number;
		onContinue?: () => void;
		by?: Parameters<typeof PausedJobsDock>[0]["by"];
		pending?: boolean;
		error?: string;
	}) =>
		act(async () =>
			root.render(
				<Providers>
					<PausedJobsDock
						onContinue={vi.fn()}
						pending={false}
						error={undefined}
						{...props}
					/>
				</Providers>,
			),
		);
	const button = () =>
		container.querySelector(
			'[data-testid="paused-jobs-dock-continue"]',
		) as HTMLButtonElement;

	it.each([
		[1, "1 schedule waits, because you stopped the thread"],
		[2, "2 schedules wait, because you stopped the thread"],
	])("says %i as %s", async (count, words) => {
		await render({
			count,
			by: { by: { kind: "person" }, cause: "stop", since: "x" },
		});

		expect(container.textContent).toBe(`${words}Continue`);
		expect(container.querySelector('[role="alert"]')).toBeNull();
	});

	it("calls onContinue once from its Continue button", async () => {
		const onContinue = vi.fn();
		await render({ count: 2, onContinue });
		expect([button().textContent, button().disabled]).toEqual([
			"Continue",
			false,
		]);

		await act(async () => button().click());

		expect(onContinue).toHaveBeenCalledTimes(1);
	});

	it("is disabled and says Continuing… while pending", async () => {
		await render({ count: 2, pending: true });

		expect([button().textContent, button().disabled]).toEqual([
			"Continuing…",
			true,
		]);
	});

	it("shows its error as an alert", async () => {
		await render({ count: 2, error: "The server is off." });

		expect(container.querySelector('[role="alert"]')?.textContent).toBe(
			"The server is off.",
		);
	});
});
