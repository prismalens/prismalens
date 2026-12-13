// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEnvelope } from "@/lib/composer-send";
import { NewThread } from "./NewThread";

let send: ((s: SendEnvelope) => Promise<unknown>) | null = null;
let scope: string | null = null;
let composer: {
	slash?: { id: string; label: string; run: (args: string | null) => void }[];
	placeholder?: string;
} | null = null;
const createIncident = vi.fn();
const investigate = vi.fn();
const updateIncident = vi.fn(async () => ({}));
const navigate = vi.fn(async (_to: unknown) => {});
const startThread = vi.fn();
const agent = vi.hoisted(() => ({
	effective: undefined as { id: string } | undefined,
}));

vi.mock("./Composer", () => ({
	Composer: (props: {
		onSend: (s: SendEnvelope) => Promise<unknown>;
		scope: string;
		slash?: { id: string; label: string; run: (args: string | null) => void }[];
		placeholder?: string;
		top?: React.ReactNode;
		tools?: React.ReactNode;
	}) => {
		composer = props;
		send = props.onSend;
		scope = props.scope;
		return (
			<span data-testid="composer">
				{props.top}
				{props.tools}
			</span>
		);
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		harnesses: agent.effective ? [agent.effective] : [],
		effective: agent.effective,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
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
	composer = null;
	agent.effective = undefined;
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

describe("NewThread report", () => {
	it("offers Report, sends its kind, and turns it off from the chip", async () => {
		startThread.mockResolvedValue({ investigationId: "run-1" });
		await act(async () =>
			root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
		);
		const action = composer?.slash?.find((item) => item.id === "report");
		expect(action?.label).toBe("Report");
		await act(async () => action?.run(null));
		const chip = container.querySelector<HTMLButtonElement>(
			'[data-testid="composer-report"]',
		);
		expect(chip?.getAttribute("aria-pressed")).toBe("true");
		expect(chip?.textContent).toBe("Report");
		expect(composer?.placeholder).toBe("What should the report cover?");
		const message = {
			text: "Check latency",
			attachments: [],
			quotes: [],
			references: [],
		} as SendEnvelope;
		await act(async () => {
			await send?.(message);
		});
		expect(startThread).toHaveBeenLastCalledWith(
			expect.objectContaining({ kind: "report" }),
		);
		await act(async () => chip?.click());
		await act(async () => {
			await send?.(message);
		});
		expect(startThread.mock.calls.at(-1)?.[0]).not.toHaveProperty("kind");
	});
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
