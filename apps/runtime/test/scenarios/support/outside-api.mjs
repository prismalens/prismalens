// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The built API as its own process, apps' starts and sends asked for over IPC: no port serves them yet.
 * usage: fork(this, { env: { PRISMALENS_HOME, PRISMALENS_PORT } }), after `tsc -p tsconfig.build.json`.
 */
const built = (path) =>
	import(new URL(`../../../dist/src/${path}`, import.meta.url).href);

const { prisma } = await built("store/index.js");
const { PreviewsService } = await built("host/previews/previews.service.js");

// On before the services start, as their boot reads the switch.
const boot = PreviewsService.prototype.onApplicationBootstrap;
PreviewsService.prototype.onApplicationBootstrap = async function () {
	const key = "preview.connected-apps";
	await prisma.setting.upsert({
		where: { key },
		create: { key, value: "true", type: "boolean", category: "previews" },
		update: { value: "true" },
	});
	return boot.call(this);
};

const running = built("bootstrap/main.js").then(({ startup }) => startup);

const ops = {
	drain: (app) => app.admission.drain(),
	start: (app, ...args) => app.outsideAdmission.start(...args),
	send: (app, ...args) => app.outsideAdmission.send(...args),
};
process.on("message", async (message) => {
	if (!message?.op) return;
	const { n, op, args } = message;
	try {
		process.send({ n, value: await ops[op](await running, ...args) });
	} catch (error) {
		process.send({ n, error: String(error?.stack ?? error) });
	}
});

await running;
