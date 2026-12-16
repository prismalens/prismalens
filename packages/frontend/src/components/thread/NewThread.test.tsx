// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVEL_LINE } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModeChip } from "@/components/agent/AgentPicker";
import { chipModel } from "@/components/agent/agent-choice";
import type { SendEnvelope } from "@/lib/composer-send";
import { NewThread } from "./NewThread";

let send: ((s: SendEnvelope) => Promise<unknown>) | null = null;
let scope: string | null = null;
let shownAccess: string | undefined;
let choose: ((next: { harnessId?: string; model?: string }) => void) | null =
	null;
const createIncident = vi.fn();
const investigate = vi.fn();
const updateIncident = vi.fn(async () => ({}));
const navigate = vi.fn(async (_to: unknown) => {});
const startThread = vi.fn();
const agent = vi.hoisted(() => ({
	effective: undefined as
		| {
				id: string;
				localDefault?: { permission: { level: string } | null };
		  }
		| undefined,
	instances: [] as object[],
}));

vi.mock("./Composer", () => ({
	Composer: (props: {
		onSend: (s: SendEnvelope) => Promise<unknown>;
		scope: string;
		slash?: { id: string; label: string; run: (args: string | null) => void }[];
		placeholder?: string;
		top?: React.ReactNode;
		tools?: React.ReactNode;
		onChoice: (next: { harnessId?: string; model?: string }) => void;
		choice: Pick<
			Parameters<typeof ModeChip>[0],
			"harness" | "level" | "agentMode"
		> & {
			accessLevel: Parameters<typeof ModeChip>[0]["level"];
			model: string;
		};
	}) => {
		shownAccess = props.choice.accessLevel;
		choose = props.onChoice;
		send = props.onSend;
		scope = props.scope;
		return (
			<span data-testid="composer">
				{props.top}
				{props.tools}
				<span data-testid="model-name">
					{chipModel(props.choice.harness, props.choice.model)}
				</span>
				{props.choice.harness && (
					<ModeChip
						harness={props.choice.harness}
						level={props.choice.accessLevel}
						onPick={() => {}}
					/>
				)}
			</span>
		);
	},
}));
vi.mock("@/components/agent/AgentPicker", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAgentChoice: () => ({
		harnesses: agent.effective ? [agent.effective] : [],
		effective: agent.effective,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		instances: agent.instances,
		isLoading: false,
	}),
	defaultAccessOf: (h?: typeof agent.effective) => ({
		level: { level: h?.localDefault?.permission?.level ?? "supervised" },
	}),
}));
vi.mock("@/lib/api/hooks", () => ({
	useCreateIncident: () => ({ mutateAsync: createIncident }),
	useInvestigateIncident: () => ({ mutateAsync: investigate }),
	useUpdateIncident: () => ({ mutateAsync: updateIncident }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	send = null;
	choose = null;
	scope = null;
	agent.effective = undefined;
	agent.instances = [];
	shownAccess = undefined;
	createIncident.mockReset();
	investigate.mockReset();
	updateIncident.mockClear();
	startThread.mockReset();
	navigate.mockClear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("NewThread with Incident on (#1020)", () => {
	it("keeps the draft under the subject it was typed for when the send goes to its service", async () => {
		createIncident.mockResolvedValue({ id: "inc-1" });
		investigate.mockResolvedValue({ investigationId: "run-1" });
		const view = (incident: "high" | null) => (
			<NewThread
				subject={
					incident
						? { kind: "service", serviceId: "s1" }
						: { kind: "project", repositoryId: "r1" }
				}
				scopeSubject={{ kind: "project", repositoryId: "r1" }}
				branch={null}
				incident={incident}
			/>
		);
		await act(async () => root.render(view(null)));
		expect(scope).toBe("new:project:r1");
		await act(async () => root.render(view("high")));
		expect(scope).toBe("new:project:r1");
		await send?.({
			text: "checkout is down",
			attachments: [],
			quotes: [],
			references: [],
		} as SendEnvelope);
		expect(createIncident).toHaveBeenCalledWith(
			expect.objectContaining({ serviceId: "s1" }),
		);
	});

	it("a retry after a refused investigation reuses the incident it made, never a second one", async () => {
		createIncident.mockResolvedValue({ id: "inc-1" });
		investigate
			.mockRejectedValueOnce(new Error("agent not ready"))
			.mockResolvedValue({ investigationId: "run-1" });
		await act(async () =>
			root.render(
				<NewThread subject={{ kind: "none" }} branch={null} incident="high" />,
			),
		);
		const message = {
			text: "checkout is down",
			attachments: [],
			quotes: [],
			references: [],
		} as SendEnvelope;
		await expect(send?.(message)).rejects.toThrow("agent not ready");
		await send?.(message);
		expect(createIncident).toHaveBeenCalledTimes(1);
		expect(investigate).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: "inc-1" }),
		);

		// After a success, the next message makes a new incident.
		createIncident.mockResolvedValue({ id: "inc-2" });
		await send?.(message);
		expect(createIncident).toHaveBeenCalledTimes(2);
	});

	it("a retry with edited words or severity writes them onto the incident it reuses", async () => {
		createIncident.mockResolvedValue({ id: "inc-1" });
		investigate
			.mockRejectedValueOnce(new Error("agent not ready"))
			.mockResolvedValue({ investigationId: "run-1" });
		await act(async () =>
			root.render(
				<NewThread subject={{ kind: "none" }} branch={null} incident="high" />,
			),
		);
		await expect(
			send?.({
				text: "checkout is down",
				attachments: [],
				quotes: [],
				references: [],
			} as SendEnvelope),
		).rejects.toThrow("agent not ready");
		await act(async () =>
			root.render(
				<NewThread
					subject={{ kind: "none" }}
					branch={null}
					incident="critical"
				/>,
			),
		);
		await send?.({
			text: "payments are down",
			attachments: [],
			quotes: [],
			references: [],
		} as SendEnvelope);
		expect(createIncident).toHaveBeenCalledTimes(1);
		expect(updateIncident).toHaveBeenCalledWith({
			id: "inc-1",
			title: "payments are down",
			description: "payments are down",
			severity: "critical",
		});
		expect(investigate).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: "inc-1", brief: "payments are down" }),
		);
	});

	it("an unchanged retry writes nothing onto the incident", async () => {
		createIncident.mockResolvedValue({ id: "inc-1" });
		investigate
			.mockRejectedValueOnce(new Error("agent not ready"))
			.mockResolvedValue({ investigationId: "run-1" });
		await act(async () =>
			root.render(
				<NewThread subject={{ kind: "none" }} branch={null} incident="high" />,
			),
		);
		const message = {
			text: "checkout is down",
			attachments: [],
			quotes: [],
			references: [],
		} as SendEnvelope;
		await expect(send?.(message)).rejects.toThrow("agent not ready");
		await send?.(message);
		expect(updateIncident).not.toHaveBeenCalled();
	});

	it("a failed create for another service keeps the first incident for a retry on the first service", async () => {
		createIncident
			.mockResolvedValueOnce({ id: "inc-a" })
			.mockRejectedValueOnce(new Error("create failed"));
		investigate
			.mockRejectedValueOnce(new Error("agent not ready"))
			.mockResolvedValue({ investigationId: "run-1" });
		const on = (serviceId: string) => (
			<NewThread
				subject={{ kind: "service", serviceId } as never}
				branch={null}
				incident="high"
			/>
		);
		const message = {
			text: "checkout is down",
			attachments: [],
			quotes: [],
			references: [],
		} as SendEnvelope;
		await act(async () => root.render(on("svc-a")));
		await expect(send?.(message)).rejects.toThrow("agent not ready");
		await act(async () => root.render(on("svc-b")));
		await expect(send?.(message)).rejects.toThrow("create failed");
		await act(async () => root.render(on("svc-a")));
		await send?.(message);
		expect(createIncident).toHaveBeenCalledTimes(2);
		expect(investigate).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: "inc-a" }),
		);
	});
});

describe("NewThread's first message (#1100)", () => {
	it("reports the send as soon as the server accepted it, while the new page is still opening", async () => {
		startThread.mockResolvedValue({ investigationId: "run-1" });
		navigate.mockReturnValue(new Promise(() => {}));
		await act(async () =>
			root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
		);
		const settled = vi.fn();
		await act(async () => {
			void send?.({
				text: "checkout is down",
				attachments: [],
				quotes: [],
				references: [],
				draftScope: "new:home",
				draftRev: 3,
			} as SendEnvelope).then(settled);
		});
		expect(startThread).toHaveBeenCalledWith(
			expect.objectContaining({
				text: "checkout is down",
				draftScope: "new:home",
				draftRev: 3,
			}),
		);
		expect(navigate).toHaveBeenCalledWith({
			to: "/threads/$id",
			params: { id: "run-1" },
		});
		expect(settled).toHaveBeenCalledWith("sent");
	});
});

describe("NewThread names the agent it shows (#1215)", () => {
	const message = {
		text: "checkout is down",
		attachments: [],
		quotes: [],
		references: [],
	} as SendEnvelope;
	const codex = {
		id: "codex",
		label: "Codex",
		installed: true,
		checked: { outcome: "answers-acp" },
		providerSignIn: "na",
		models: { source: "harness", asOf: "", entries: [] },
	};

	it("starts a thread on the chip's agent with its access level when the user picked none", async () => {
		agent.effective = codex;
		startThread.mockResolvedValue({ investigationId: "run-1" });
		await act(async () =>
			root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
		);
		await act(async () => {
			await send?.(message);
		});
		expect(startThread).toHaveBeenCalledWith(
			expect.objectContaining({ harness: "codex", accessLevel: "supervised" }),
		);
	});

	it("investigates on the chip's agent with its access level when the user picked none", async () => {
		agent.effective = codex;
		createIncident.mockResolvedValue({ id: "inc-1" });
		investigate.mockResolvedValue({ investigationId: "run-1" });
		await act(async () =>
			root.render(
				<NewThread subject={{ kind: "none" }} branch={null} incident="high" />,
			),
		);
		await send?.(message);
		expect(investigate).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "inc-1",
				harness: "codex",
				accessLevel: "supervised",
			}),
		);
	});
});

const click = async (testId: string) => {
	const el = await vi.waitFor(() => {
		const found = document.body.querySelector(`[data-testid="${testId}"]`);
		if (!found) throw new Error(`no ${testId}`);
		return found as HTMLElement;
	});
	await act(async () => el.click());
};

describe("NewThread on an isolated instance", () => {
	const checked = { outcome: "answers-acp" };
	const pickWork = async (workLevel = "supervised") => {
		agent.effective = {
			id: "codex",
			label: "Codex",
			installed: true,
			checked,
			providerSignIn: "na",
			models: { source: "harness", asOf: "", entries: [] },
			localDefault: { permission: { level: "full-access" } },
		} as typeof agent.effective;
		agent.instances = [
			{
				id: "work",
				harness: "codex",
				label: "work",
				home: "/instances/work/home",
				checked,
				localDefault: { permission: { level: workLevel } },
			},
		];
		await act(async () =>
			root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
		);
		expect(shownAccess).toBe("full-access");
		await click("composer-instance");
		await click("composer-instance-work");
	};

	it("shows and sends the picked instance's supervised default, not the external login's full-access", async () => {
		startThread.mockResolvedValue({ investigationId: "run-1" });
		await pickWork();
		expect.soft(shownAccess).toBe("supervised");
		await act(async () => {
			await send?.({
				text: "checkout is down",
				attachments: [],
				quotes: [],
				references: [],
			} as SendEnvelope);
		});
		expect(startThread).toHaveBeenCalledWith(
			expect.objectContaining({
				harness: "codex",
				agentInstance: "work",
				accessLevel: "supervised",
			}),
		);
	});

	it("shows and sends the picked instance's auto-edits default, warns only on the Full access row", async () => {
		startThread.mockResolvedValue({ investigationId: "run-1" });
		await pickWork("auto-edits");
		expect(shownAccess).toBe("auto-edits");
		// The sign-in picker restores focus on close, which would dismiss the next menu.
		await vi.waitFor(() =>
			expect(document.activeElement?.getAttribute("data-testid")).toBe(
				"composer-instance",
			),
		);
		await act(async () => {
			await send?.({
				text: "checkout is down",
				attachments: [],
				quotes: [],
				references: [],
			} as SendEnvelope);
		});
		expect(startThread).toHaveBeenCalledWith(
			expect.objectContaining({
				harness: "codex",
				agentInstance: "work",
				accessLevel: "auto-edits",
			}),
		);
		await click("access-chip");
		const rowOf = (level: string) =>
			vi.waitFor(() => {
				const found = document.body.querySelector(
					`[data-testid="access-level-${level}"]`,
				);
				if (!found) throw new Error(`no ${level} row`);
				return found;
			});
		const label = (level: keyof typeof ACCESS_LEVEL_LINE) =>
			`[aria-label="${ACCESS_LEVEL_LINE[level]}"]`;
		const full = await rowOf("full-access");
		const edits = await rowOf("auto-edits");
		expect(full.querySelector(label("full-access"))).not.toBeNull();
		expect(edits.querySelector(label("auto-edits"))).toBeNull();
		expect(edits.querySelector(label("full-access"))).toBeNull();
	});
});

describe("NewThread on an isolated Claude Code login's model", () => {
	const A = { id: "claude-sonnet-5-5", name: "Sonnet 5.5", status: null };
	const B = { id: "claude-opus-5-5", name: "Opus 5.5", status: null };
	const C = { id: "claude-haiku-5-5", name: "Haiku 5.5", status: null };
	const D = { id: "claude-fable-5-2", name: "Fable 5.2", status: null };
	const models = { source: "harness", asOf: "", entries: [A, B, C, D] };
	const checkedServing = (servedModel: string) => ({
		outcome: "answers-acp",
		servedModel,
	});
	const draw = async () => {
		agent.effective = {
			id: "claude-code",
			label: "Claude Code",
			installed: true,
			checked: checkedServing(C.id),
			providerSignIn: "na",
			models,
			envModel: { key: "ANTHROPIC_MODEL", model: C.id },
		} as unknown as typeof agent.effective;
		agent.instances = [
			{
				id: "work",
				harness: "claude-code",
				label: "work",
				home: "/instances/work/home",
				checked: checkedServing(A.id),
				models,
				envModel: { key: "ANTHROPIC_MODEL", model: B.id },
				localDefault: { permission: null },
			},
		];
		await act(async () =>
			root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
		);
		await click("composer-instance");
		await click("composer-instance-work");
	};
	const shownModel = () =>
		document.body.querySelector('[data-testid="model-name"]')?.textContent;

	it("names the login's own env model, not its stale served one or the external login's", async () => {
		await draw();
		expect(shownModel()).toBe(B.name);
	});

	it("names the model the person picked over the login's env model", async () => {
		startThread.mockResolvedValue({ investigationId: "run-1" });
		await draw();
		await act(async () => choose?.({ harnessId: "claude-code", model: D.id }));
		expect(shownModel()).toBe(D.name);
		await act(async () => {
			await send?.({
				text: "checkout is down",
				attachments: [],
				quotes: [],
				references: [],
			} as SendEnvelope);
		});
		expect(startThread).toHaveBeenCalledWith(
			expect.objectContaining({
				harness: "claude-code",
				agentInstance: "work",
				model: D.id,
			}),
		);
	});
});
