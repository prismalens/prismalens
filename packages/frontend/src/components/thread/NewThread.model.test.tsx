// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus, RunBase } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chipModel } from "@/components/agent/agent-choice";
import type { SendEnvelope } from "@/lib/composer-send";
import { NewThread } from "./NewThread";

const SERVED = "opencode/big-pickle-free";

const h = vi.hoisted(() => ({
	send: null as ((s: SendEnvelope) => Promise<unknown>) | null,
	agent: undefined as unknown,
	startThread: vi.fn(),
}));

vi.mock("./Composer", () => ({
	Composer: (props: {
		onSend: (s: SendEnvelope) => Promise<unknown>;
		choice: { harness?: HarnessStatus; model: string };
	}) => {
		h.send = props.onSend;
		return (
			<span data-testid="model-name">
				{chipModel(props.choice.harness, props.choice.model)}
			</span>
		);
	},
}));
// Nothing starred, nothing picked.
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		harnesses: [h.agent],
		effective: h.agent,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		instances: [],
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/lib/api/hooks", () => ({
	useCreateIncident: () => ({ mutateAsync: vi.fn() }),
	useInvestigateIncident: () => ({ mutateAsync: vi.fn() }),
	useUpdateIncident: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: h.startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.send = null;
	h.agent = {
		id: "opencode",
		label: "OpenCode",
		installed: true,
		modelVia: "acp",
		envModel: null,
		localDefault: { permission: null },
		models: {
			source: "harness",
			asOf: "",
			entries: [
				{ id: "opencode/first-listed", name: "First Listed", status: null },
				{ id: SERVED, name: "Big Pickle", status: null },
			],
		},
		checked: {
			at: "",
			outcome: "answers-acp",
			detail: "answers ACP",
			version: null,
			companionVersion: null,
			servedModel: SERVED,
			effort: null,
			modes: null,
			efforts: [],
			images: true,
			sandbox: null,
		},
	};
	h.startThread.mockReset();
	h.startThread.mockResolvedValue({ investigationId: "t1" });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const sendFirstMessage = async (runBase?: RunBase) => {
	await act(async () =>
		root.render(
			<NewThread
				subject={{ kind: "project", repositoryId: "r1" }}
				branch="main"
				runBase={runBase}
			/>,
		),
	);
	expect(container.querySelector("[data-testid=model-name]")?.textContent).toBe(
		"Big Pickle",
	);
	await act(async () => {
		if (!h.send) throw new Error("Composer did not mount");
		await h.send({
			text: "go",
			attachments: [],
			quotes: [],
			references: [],
		} as unknown as SendEnvelope);
	});
	expect(h.startThread).toHaveBeenCalledTimes(1);
	return h.startThread.mock.calls[0]?.[0] as {
		model?: string;
		workIn?: string;
	};
};

describe("NewThread's first message with no starred or picked model", () => {
	it("sends the model the chip shows", async () => {
		const sent = await sendFirstMessage();
		expect(sent.model).toBe(SERVED);
	});

	it("sends the model the chip shows when the thread runs in a new worktree", async () => {
		const sent = await sendFirstMessage({
			workspace: "worktree",
			branch: "main",
			head: "abc123",
			worktrees: [],
		});
		expect(sent.workIn).toBe("worktree");
		expect(sent.model).toBe(SERVED);
	});
});
