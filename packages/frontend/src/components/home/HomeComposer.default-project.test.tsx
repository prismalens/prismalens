// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadStartSubject } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeComposer } from "./HomeComposer";

const h = vi.hoisted(() => ({
	repos: undefined as { id: string; fullName: string }[] | undefined,
	box: null as {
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
	const useRepositories = () => ({
		data: h.repos && { data: h.repos },
		isLoading: false,
		isPending: false,
		failure: null,
		settled: !!h.repos,
	});
	return {
		useRepositories,
		useAllRepositories: useRepositories,
		useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
	};
});
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useRunBase: () => ({ data: undefined }),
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
vi.mock("@/components/kit/Picker", () => ({
	Picker: (p: { display: { name: string }; hint: string }) => (
		<button type="button" aria-label={p.hint}>
			{p.display.name}
		</button>
	),
}));
vi.mock("@/components/shell/RestartNotice", () => ({
	RestartNotice: () => null,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.repos = undefined;
	h.box = null;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const render = () => act(async () => root.render(<HomeComposer />));
const loadOneProject = async () => {
	h.repos = [{ id: "r1", fullName: "acme/api" }];
	await render();
};

describe("Home's only-project default (#1216)", () => {
	it("moves an empty box to the only project", async () => {
		await render();
		await loadOneProject();
		expect(h.box?.scopeSubject).toEqual({
			kind: "project",
			repositoryId: "r1",
		});
	});

	it("leaves a box with typed text on Home's draft when the projects arrive", async () => {
		await render();
		await act(async () => h.box?.onText("checkout is down"));
		await loadOneProject();
		expect(h.box?.scopeSubject).toEqual({ kind: "none" });
	});

	it("keeps the only project when text is typed before the address names it", async () => {
		h.repos = [{ id: "r1", fullName: "acme/api" }];
		const onSearch = vi.fn();
		const draw = (search: { project?: string }) =>
			act(async () =>
				root.render(<HomeComposer search={search} onSearch={onSearch} />),
			);
		const api = { kind: "project", repositoryId: "r1" };
		await draw({});
		await act(async () => h.box?.onText("checkout is down"));
		expect(h.box?.scopeSubject).toEqual(api);
		await draw({ project: "r1" });
		expect(h.box?.scopeSubject).toEqual(api);
	});
});

describe("Home's question", () => {
	const question = () => {
		const h2 = container.querySelector("h2");
		return {
			text: h2?.textContent?.replace(/\s+/g, " "),
			full: h2?.querySelector("button")?.getAttribute("aria-label"),
		};
	};
	it("names the picked project without its owner, and in full on the control", async () => {
		await loadOneProject();
		expect(question()).toEqual({
			text: "What should we work on in api?",
			full: "acme/api",
		});
	});
	it("leaves a blank to fill when no project is picked", async () => {
		h.repos = [];
		await render();
		expect(question()).toEqual({
			text: "What should we work on in a project?",
			full: "Choose a project",
		});
	});
	it("lists nothing under the box", async () => {
		await loadOneProject();
		const home = container.querySelector('[data-testid="home"]');
		expect(home?.lastElementChild?.tagName).toBe("H2");
	});
});
