// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVEL_LINE } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModeChip } from "@/components/agent/AgentPicker";
import type { SendEnvelope } from "@/lib/composer-send";
import { NewThread } from "./NewThread";

let send: ((s: SendEnvelope) => Promise<unknown>) | null = null;
let scope: string | null = null;
let shownAccess: string | undefined;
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
		choice: Pick<
			Parameters<typeof ModeChip>[0],
			"harness" | "level" | "agentMode"
		> & { accessLevel: Parameters<typeof ModeChip>[0]["level"] };
	}) => {
		shownAccess = props.choice.accessLevel;
		send = props.onSend;
		scope = props.scope;
		return (
			<span data-testid="composer">
				{props.top}
				{props.tools}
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
		await send?.(message);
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

describe("NewThread on an isolated instance", () => {
	const checked = { outcome: "answers-acp" };
	const click = async (testId: string) => {
		const el = await vi.waitFor(() => {
			const found = document.body.querySelector(`[data-testid="${testId}"]`);
			if (!found) throw new Error(`no ${testId}`);
			return found as HTMLElement;
		});
		await act(async () => el.click());
	};
	const pickWork = async () => {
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
				localDefault: { permission: { level: "supervised" } },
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

	it("marks full-access as above the picked instance's default in the permission picker", async () => {
		await pickWork();
		await click("access-chip");
		const row = await vi.waitFor(() => {
			const found = document.body.querySelector(
				'[data-testid="access-level-full-access"]',
			);
			if (!found) throw new Error("no full-access row");
			return found;
		});
		expect(
			row.querySelector(`[aria-label="${ACCESS_LEVEL_LINE["full-access"]}"]`),
		).not.toBeNull();
	});
});
