// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ProjectSign,
	SIGN_ICONS,
	SIGN_TONES,
} from "@prismalens/contracts";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { SignPicker } from "./SignPicker";

const picture = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/sign-picture", () => ({ signPicture: picture.read }));

const ID = "00000000-0000-4000-8000-000000000001";
const DATA = "data:image/webp;base64,AAAA";

beforeEach(() => {
	picture.read.mockReset();
});

async function panel(
	sign: ProjectSign = { kind: "letter", tone: 2 },
	refusal: string | null = null,
) {
	const saved: unknown[] = [];
	const app = await renderWithApp(
		<SignPicker
			project={{ id: ID, fullName: "shop", sign }}
			open
			onOpenChange={() => {}}
		/>,
		{
			api: {
				"projectSettings.setSign": ({ params, body }: ApiRequest) => {
					saved.push({ id: params.id, body });
					if (refusal) throw new Error(refusal);
					return sign;
				},
				"sources.hostImages": { enabled: true },
			},
		},
	);
	const all = (id: string) => [
		...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	await waitForUi(() => expect(all("sign-panel")).toHaveLength(1));
	const click = async (el: Element | null | undefined) => {
		if (!el) throw new Error("nothing to click");
		await act(async () => (el as HTMLElement).click());
	};
	const named = (id: string, label: string) =>
		all(id).find((e) => e.getAttribute("aria-label") === label);
	const sent = async (body: unknown) => {
		await waitForUi(() => expect(saved).toEqual([{ id: ID, body }]));
	};
	const emoji = () => all("sign-emoji")[0] as HTMLInputElement;
	const typeEmoji = (value: string) =>
		act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(emoji(), value);
			emoji().dispatchEvent(new Event("input", { bubbles: true }));
		});
	const file = () => new File(["x"], "me.png", { type: "image/png" });
	const choose = async (f: File) => {
		const input = all("sign-file")[0] as HTMLInputElement;
		Object.defineProperty(input, "files", {
			value: [f],
			configurable: true,
		});
		await act(async () => {
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
	};
	const alert = () =>
		document.body.querySelector('[data-testid="sign-panel"] [role="alert"]')
			?.textContent ?? null;
	return {
		...app,
		saved,
		all,
		click,
		named,
		sent,
		emoji,
		typeEmoji,
		file,
		choose,
		alert,
	};
}

describe("what the sign panel saves", () => {
	it("offers the found logo only when there is one, and saves it as the logo", async () => {
		const none = await panel();
		expect(none.all("sign-logo")).toHaveLength(0);
		await none.unmount();
		const p = await panel({
			kind: "letter",
			tone: 2,
			foundLogo: "https://example.test/logo.png",
		});
		await p.click(p.all("sign-logo")[0]);
		await p.sent({ sign: { kind: "logo" } });
	});

	it("saves the letter alone", async () => {
		const p = await panel({ kind: "emoji", tone: 2, emoji: "🚀" });
		await p.click(p.all("sign-letter")[0]);
		await p.sent({ sign: { kind: "letter" } });
	});

	it.each(SIGN_TONES.map((name, tone) => [name, tone] as const))(
		"saves the %s colour as tone %i on the letter",
		async (name, tone) => {
			const p = await panel();
			await p.click(p.named("sign-tone", name));
			await p.sent({ sign: { kind: "letter", tone } });
		},
	);

	it("keeps the icon when only the colour changes", async () => {
		const p = await panel({ kind: "icon", tone: 1, icon: "rocket" });
		await p.click(p.named("sign-tone", SIGN_TONES[4]));
		await p.sent({ sign: { kind: "icon", icon: "rocket", tone: 4 } });
	});

	it.each([...SIGN_ICONS])("saves the %s icon", async (icon) => {
		const p = await panel();
		await p.click(p.named("sign-icon", icon));
		await p.sent({ sign: { kind: "icon", icon } });
	});

	it.each([
		["one emoji", "🚀", "🚀"],
		["the last one typed", "🚀🐛", "🐛"],
		["a flag", "🇮🇳", "🇮🇳"],
	])("saves %s", async (_, typed, emoji) => {
		const p = await panel();
		await p.typeEmoji(typed);
		await p.sent({ sign: { kind: "emoji", emoji } });
	});

	it("saves nothing for plain text typed in the emoji field", async () => {
		const p = await panel();
		await p.typeEmoji("a");
		expect(p.emoji().value).toBe("a");
		expect(p.saved).toEqual([]);
	});

	it("saves a picked file as the picture it was cut to", async () => {
		picture.read.mockResolvedValue(DATA);
		const p = await panel();
		const file = p.file();
		await p.choose(file);
		await p.sent({ sign: { kind: "picture", picture: DATA } });
		expect(picture.read).toHaveBeenCalledExactlyOnceWith(file);
	});

	it("saves a file dropped on the sign", async () => {
		picture.read.mockResolvedValue(DATA);
		const p = await panel();
		const file = p.file();
		const drop = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(drop, "dataTransfer", {
			value: { files: [file] },
		});
		await act(async () => {
			p.all("project-sign")[0]?.dispatchEvent(drop);
		});
		await p.sent({ sign: { kind: "picture", picture: DATA } });
	});

	it("says a file that is no picture, and saves nothing", async () => {
		picture.read.mockResolvedValue(null);
		const p = await panel();
		await p.choose(p.file());
		await waitForUi(() =>
			expect(p.alert()).toBe(
				"That file is not a picture this browser can read.",
			),
		);
		expect(p.saved).toEqual([]);
	});

	it("shows the server's message when it refuses a save", async () => {
		const p = await panel({ kind: "letter", tone: 2 }, "Pick one emoji.");
		await p.click(p.all("sign-letter")[0]);
		await waitForUi(() => expect(p.alert()).toBe("Pick one emoji."));
	});
});

describe("the sign at the head", () => {
	it("draws the chosen sign, and marks its colour as picked", async () => {
		const p = await panel({ kind: "icon", tone: 5, icon: "cloud" });
		const mark = p
			.all("project-sign")[0]
			?.querySelector('[data-testid="project-mark"]');
		expect([
			mark?.getAttribute("data-mark"),
			mark?.getAttribute("data-tone"),
		]).toEqual(["icon", "5"]);
		expect(
			p
				.all("sign-tone")
				.filter((t) => t.getAttribute("aria-pressed") === "true")
				.map((t) => t.getAttribute("aria-label")),
		).toEqual([SIGN_TONES[5]]);
	});
});
