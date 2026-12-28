// Areas (#1419): @area:thread
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC",
	"base64",
);

for (const width of [1280, 390])
	test(`WEBSHOT app queue ${width}`, async ({ page, unique }) => {
		test.setTimeout(180_000);
		await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
		await page.setViewportSize({ width, height: 844 });
		const preview = await page.request.put("/api/previews/message-queue", {
			data: { on: true },
		});
		expect(preview.status(), await preview.text()).toBe(200);
		const started = await page.request.post("/api/threads", {
			data: {
				text: `${unique("Check the build")} fake-session:live-resume`,
				subject: { kind: "none" },
				harness: width === 390 ? "opencode" : "claude-code",
			},
		});
		expect(started.status(), await started.text()).toBe(200);
		const { threadId } = (await started.json()) as { threadId: string };
		await visit(page, `/threads/${threadId}`);
		await page.evaluate(() => document.documentElement.classList.add("dark"));
		const input = page.getByTestId("composer-input");
		await expect(page.getByTestId("composer-stop")).toBeVisible({
			timeout: 60_000,
		});

		const measure = async (step: string) => {
			await page.waitForTimeout(800);
			const box = await input.boundingBox();
			const rows = await page.getByTestId("waiting-row").count();
			const more = (await page.getByTestId("waiting-more").allInnerTexts()).join();
			const held = (await page.getByTestId("line-held").allInnerTexts()).join();
			const cont = (await page.getByTestId("line-continue").allInnerTexts()).join();
			console.log(
				`MEASURE ${width} ${step} box=${box && [box.x, box.y, box.width, box.height].map(Math.round)} rows=${rows} more="${more}" held="${held}" continue="${cont}"`,
			);
			await page.screenshot({
				path: `design-shots/app-${step}-${width}-dark.png`,
				animations: "disabled",
			});
		};
		const add = async (text: string) => {
			await input.fill(text);
			await input.press("Enter");
			await expect(input).toBeEmpty();
		};

		await measure("1-open");
		await add("MSG one: also check the docs links");
		await measure("2-one");
		await add("MSG two: use the read replica");
		await add("MSG three: then write the changelog");
		await measure("3-three");
		await page.locator('input[type="file"]').first().setInputFiles({
			name: "shot.png",
			mimeType: "image/png",
			buffer: PNG,
		});
		await page.waitForTimeout(1500);
		await page.screenshot({ path: `design-shots/app-picture-box-${width}-dark.png` });
		page.on("request", (r) => {
			if (r.url().endsWith("/messages")) console.log(`PICTURE ${width} sent ${r.postData()?.slice(0, 400)}`);
		});
		await input.press("End");
		await input.pressSequentially("MSG four: look at this picture");
		await input.press("Enter");
		await expect(input).toBeEmpty();
		await page.waitForTimeout(2000);
		console.log(`PICTURE ${width} line ${(await (await page.request.get(`/api/threads/${threadId}/line`)).text()).slice(0, 1200)}`);
		console.log(`PICTURE ${width} row ${(await page.getByTestId("waiting-row").last().innerHTML()).slice(0, 900)}`);
		await measure("4-four-folded");
		const more = page.getByTestId("waiting-more");
		if (await more.count()) await more.click();
		await measure("5-unfolded");
		await page.getByTestId("queued-edit").first().click();
		await measure("6-edit");
		const cancel = page.getByTestId("edit-cancel");
		if (await cancel.count()) await cancel.click();
		const send = page.getByTestId("composer-send");
		await input.fill("hover words");
		console.log(
			`MEASURE ${width} send text="${(await send.innerText()).trim()}" name="${await send.getAttribute("aria-label")}"`,
		);
		await send.hover();
		await measure("7-send-hint");
		await input.fill("");
		await page.getByTestId("composer-stop").click();
		await expect(page.getByTestId("line-held")).toBeVisible({
			timeout: 30_000,
		});
		await measure("8-stopped");
	});
