// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadStartSubject } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepositoriesFailure } from "@/lib/api/hooks/use-repositories-orpc";
import { HomeComposer } from "./HomeComposer";

const h = vi.hoisted(() => ({
	repos: undefined as Record<string, unknown>[] | undefined,
	reposPending: false,
	reposSettled: false,
	failure: null as RepositoriesFailure | null,
	pending: true,
	box: null as {
		runBaseLoading?: boolean;
		scopeSubject: ThreadStartSubject;
		onText: (text: string) => void;
		top?: ReactNode;
	} | null,
}));

vi.mock("@/components/thread/NewThread", () => ({
	NewThread: (props: NonNullable<typeof h.box>) => {
		h.box = props;
		return <>{props.top ?? null}</>;
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	CHIP: "",
	unreadyReason: () => null,
	useAgentChoice: () => ({ isLoading: true }),
}));
vi.mock("@/lib/api/hooks", () => {
	const useRepositories = () => ({
		data: h.repos && { data: h.repos },
		isLoading: h.reposPending,
		isPending: h.reposPending,
		failure: h.failure,
		settled: h.reposSettled,
	});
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
vi.mock("@/lib/api/hooks/use-project-settings-orpc", () => ({
	useProjectSettings: () => ({ data: undefined }),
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
	h.reposPending = false;
	h.reposSettled = false;
	h.failure = null;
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

	it("tells NewThread the run base is loading when search.project is set and the project list is still pending", async () => {
		h.repos = undefined;
		h.reposPending = true;
		await act(async () =>
			root.render(<HomeComposer search={{ project: "r1" }} />),
		);
		expect(h.box?.scopeSubject).toEqual({
			kind: "project",
			repositoryId: "r1",
		});
		expect(h.box?.runBaseLoading).toBe(true);
	});

	it("shows a state-problem with Retry inside composer-top when useAllRepositories reports a partial failure, calling failure.retry on click", async () => {
		const retry = vi.fn();
		h.repos = [project("folder", false)];
		h.failure = { error: new Error("page 2 failed"), partial: true, retry };
		h.reposSettled = true;
		await act(async () => root.render(<HomeComposer />));
		const top = container.querySelector('[data-testid="composer-top"]');
		const problem = top?.querySelector('[data-testid="state-problem"]');
		expect(problem?.textContent).toBe("Couldn't load every project.Retry");
		const button = problem?.querySelector("button") as HTMLButtonElement;
		expect(button.textContent).toBe("Retry");
		await act(async () => button.click());
		expect(retry).toHaveBeenCalledTimes(1);
	});

	it("tells NewThread runBaseLoading is true while search.project is absent from page one and settled is false, then false once settled is true", async () => {
		h.repos = [project("folder", false)];
		h.reposPending = false;
		h.reposSettled = false;
		h.failure = null;
		await act(async () =>
			root.render(<HomeComposer search={{ project: "r2" }} />),
		);
		expect(h.box?.scopeSubject).toEqual({
			kind: "project",
			repositoryId: "r2",
		});
		expect(h.box?.runBaseLoading).toBe(true);

		h.reposSettled = true;
		await act(async () =>
			root.render(<HomeComposer search={{ project: "r2" }} />),
		);
		expect(h.box?.runBaseLoading).toBe(false);
	});
});
