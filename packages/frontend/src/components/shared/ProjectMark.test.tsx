// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { monogramOf, ProjectMark, ProjectMarkView } from "./ProjectMark";

let mockHostImages = true;

vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => mockHostImages,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const fireEvent = {
	error: (element: Element) => {
		act(() => {
			element.dispatchEvent(new Event("error"));
		});
	},
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	mockHostImages = true;
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("ProjectMark", () => {
	it("renders img element with data-mark image when images are on and iconUrl is set", async () => {
		mockHostImages = true;

		await act(async () => {
			root.render(
				<ProjectMark name="acme/api" iconUrl="https://x/a.png" size="title" />,
			);
		});

		const img = container.querySelector("img");
		expect(img?.getAttribute("src")).toBe("https://x/a.png");
		expect(img?.getAttribute("data-mark")).toBe("image");
	});

	it("renders monogram A and no img when images are off with iconUrl set", async () => {
		mockHostImages = false;

		await act(async () => {
			root.render(
				<ProjectMark name="acme/api" iconUrl="https://x/a.png" size="title" />,
			);
		});

		expect(container.querySelector("img")).toBeNull();
		const mark = container.querySelector('[data-testid="project-mark"]');
		expect(mark?.getAttribute("data-mark")).toBe("monogram");
		expect(mark?.textContent).toBe("A");
	});

	it("renders monogram when iconUrl is absent and falls back to monogram on image error", async () => {
		await act(async () => {
			root.render(<ProjectMark name="acme/api" iconUrl={null} size="title" />);
		});

		expect(container.querySelector("img")).toBeNull();
		const absentMark = container.querySelector('[data-testid="project-mark"]');
		expect(absentMark?.getAttribute("data-mark")).toBe("monogram");
		expect(absentMark?.textContent).toBe("A");

		await act(async () => {
			root.render(
				<ProjectMark name="acme/api" iconUrl="https://x/a.png" size="title" />,
			);
		});

		const img = container.querySelector("img");
		expect(img).not.toBeNull();
		fireEvent.error(img as HTMLImageElement);

		expect(container.querySelector("img")).toBeNull();
		const fallbackMark = container.querySelector(
			'[data-testid="project-mark"]',
		);
		expect(fallbackMark?.getAttribute("data-mark")).toBe("monogram");
		expect(fallbackMark?.textContent).toBe("A");
	});

	it("derives monogram character across directory paths and punctuation", () => {
		expect(monogramOf("acme/.github")).toBe("G");
		expect(monogramOf("C:\\code\\shop")).toBe("S");
		expect(monogramOf("42-things")).toBe("4");
		expect(monogramOf("---")).toBe("?");
	});
});

describe("ProjectMarkView", () => {
	it("renders img only when images is true and iconUrl is set, and is 14 px in a row", async () => {
		await act(async () => {
			root.render(
				<ProjectMarkView
					name="acme/api"
					iconUrl="https://x/a.png"
					images={true}
					size="row"
				/>,
			);
		});
		const mark = container.querySelector('[data-testid="project-mark"]');
		expect(mark?.tagName).toBe("IMG");
		expect(mark?.getAttribute("data-mark")).toBe("image");
		expect(mark?.getAttribute("src")).toBe("https://x/a.png");
		expect(mark?.className).toContain("size-3.5");

		await act(async () => {
			root.render(
				<ProjectMarkView
					name="acme/api"
					iconUrl="https://x/a.png"
					images={false}
					size="row"
				/>,
			);
		});
		expect(container.querySelector("img")).toBeNull();
		const mono = container.querySelector('[data-testid="project-mark"]');
		expect(mono?.tagName).toBe("SPAN");
		expect(mono?.getAttribute("data-mark")).toBe("monogram");
		expect(mono?.textContent).toBe("A");
		expect(mono?.className).toContain("size-3.5");

		await act(async () => {
			root.render(
				<ProjectMarkView
					name="acme/api"
					iconUrl={null}
					images={true}
					size="row"
				/>,
			);
		});
		expect(container.querySelector("img")).toBeNull();
		const absent = container.querySelector('[data-testid="project-mark"]');
		expect(absent?.tagName).toBe("SPAN");
		expect(absent?.getAttribute("data-mark")).toBe("monogram");
		expect(absent?.textContent).toBe("A");
		expect(absent?.className).toContain("size-3.5");
	});
});
