// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadStartSubject } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeComposer } from "./HomeComposer";

const h = vi.hoisted(() => ({
	repos: undefined as Record<string, unknown>[] | undefined,
	pending: true,
	box: null as {
		runBaseLoading?: boolean;
		scopeSubject: ThreadStartSubject;
		onText: (text: string) => void;
	} | null,
}));

vi.mock("@/components/thread/NewThread", () => ({
	NewThread: (props: NonNullable<typeof h.box>) => {
		h.box = props;
		return null;
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	CHIP: "",
	unreadyReason: () => null,
	useAgentChoice: () => ({ isLoading: true }),
}));
vi.mock("@/lib/api/hooks", () => {
	const useRepositories = () => ({ data: h.repos && { data: h.repos } });
	return {
		useServices: () => ({ data: { data: [] } }),
		useRepositories,
		useAllRepositories: useRepositories,
		useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
	};
});
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useRunBase: () => ({
		data: undefined,
		isPending: h.pending,
		isLoading: h.pending,
		isFetching: h.pending,
		isError: false,
		refetch: vi.fn(),
	}),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => vi.fn(),
}));
vi.mock("@/components/kit/Picker", () => ({ Picker: () => null }));
vi.mock("@/components/shell/RestartNotice", () => ({
	RestartNotice: () => null,
}));
vi.mock("./HomeHandover", () => ({ HomeHandover: () => null }));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.repos = undefined;
	h.pending = true;
	h.box = null;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const project = (sourceKind: string, plain: boolean) => ({
	id: "r1",
	fullName: "acme/api",
	url: "C:/work/api",
	sourceKind,
	plain,
});

describe("Home's box while a project's run base loads (COMP1)", () => {
	it("tells NewThread the run base is loading for a local git project", async () => {
		h.repos = [project("folder", false)];
		await act(async () => root.render(<HomeComposer />));
		expect(h.box?.scopeSubject).toEqual({
			kind: "project",
			repositoryId: "r1",
		});
		expect(h.box?.runBaseLoading).toBe(true);
	});

	it.each([
		["a plain folder", "folder", true, true],
		["a remote project", "url", false, true],
		["a git project whose run base has answered", "folder", false, false],
	])("does not say loading for %s", async (_, sourceKind, plain, pending) => {
		h.repos = [project(sourceKind, plain)];
		h.pending = pending;
		await act(async () => root.render(<HomeComposer />));
		expect(h.box?.scopeSubject).toEqual({
			kind: "project",
			repositoryId: "r1",
		});
		expect(h.box?.runBaseLoading ?? false).toBe(false);
	});
});
