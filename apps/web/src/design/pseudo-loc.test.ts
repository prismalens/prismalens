// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { pseudo, pseudoLocalise } from "./pseudo-loc";

describe("pseudo", () => {
	it("accents both cases and pads by forty percent", () => {
		expect(pseudo("aeioucny AEIOUCNY")).toBe("⟦àéïöüçñý ÅÉÎØÛÇÑÝ·······⟧");
	});
	it("preserves whitespace and already localised text", () => {
		expect(pseudo(" \n ")).toBe(" \n ");
		expect(pseudo(pseudo("cat"))).toBe("⟦çàt··⟧");
	});
});

describe("pseudoLocalise", () => {
	it("localises existing and added nodes, skips script and style, and restores them", async () => {
		const root = document.createElement("div");
		root.innerHTML = "<p>cat</p><script>cat</script><style>cat</style>";
		document.body.append(root);
		const restore = pseudoLocalise(root);
		const added = document.createElement("span");
		added.textContent = "dog";
		root.append(added);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(root.querySelector("p")?.textContent).toBe("⟦çàt··⟧");
		expect(added.textContent).toBe("⟦dög··⟧");
		expect(root.querySelector("script")?.textContent).toBe("cat");
		expect(root.querySelector("style")?.textContent).toBe("cat");
		restore();
		expect(root.querySelector("p")?.textContent).toBe("cat");
		expect(added.textContent).toBe("dog");
		root.remove();
	});
	it("keeps a project mark's letter, a changed one too, and localises other single characters", async () => {
		const root = document.createElement("div");
		root.innerHTML = '<span data-mark="monogram">A</span><b>3</b>';
		const restore = pseudoLocalise(root);
		expect(root.querySelector("span")?.textContent).toBe("A");
		expect(root.querySelector("b")?.textContent).toBe("⟦3·⟧");
		(root.querySelector("span")?.firstChild as Text).data = "B";
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(root.querySelector("span")?.textContent).toBe("B");
		restore();
	});
	it("localises character data changes and restores the changed text", async () => {
		const root = document.createElement("div");
		root.textContent = "cat";
		document.body.append(root);
		const restore = pseudoLocalise(root);
		(root.firstChild as Text).data = "dog";
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(root.textContent).toBe("⟦dög··⟧");
		restore();
		expect(root.textContent).toBe("dog");
		root.remove();
	});
	it("leaves changed style text untouched", async () => {
		const root = document.createElement("div");
		root.innerHTML = "<style>p{color:blue}</style>";
		document.body.append(root);
		const styleText = root.querySelector("style")?.firstChild as Text;
		const restore = pseudoLocalise(root);
		styleText.data = "p{color:red}";
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(styleText.data).toBe("p{color:red}");
		restore();
		root.remove();
	});
	it("restores the app's whitespace change instead of the original text", async () => {
		const root = document.createElement("div");
		root.textContent = "cat";
		document.body.append(root);
		const node = root.firstChild as Text;
		const restore = pseudoLocalise(root);
		node.data = " ";
		await new Promise((resolve) => setTimeout(resolve, 0));
		restore();
		expect(node.data).toBe(" ");
		root.remove();
	});

});
