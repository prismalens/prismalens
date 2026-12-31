// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ChildProcess, execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	accessSync,
	appendFileSync,
	existsSync,
	constants as fsConstants,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import path, { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { historyEnvKeys } from "@prismalens/wire/config/harness";
import {
	app,
	BrowserWindow,
	clipboard,
	dialog,
	ipcMain,
	Menu,
	type MenuItemConstructorOptions,
	Notification,
	nativeImage,
	nativeTheme,
	powerMonitor,
	powerSaveBlocker,
	screen,
	session,
	shell,
	Tray,
} from "electron";
import contextMenu from "electron-context-menu";
import windowStateKeeper from "electron-window-state";
import { deviceCookieName } from "prismalens/host/auth/device-cookie";
import {
	type AppOwner,
	DESKTOP_UPDATE_CHECK,
	effectiveUpdateChannel,
	homePaths,
	inspectHome,
	installedService,
	installerDataDir,
	isNightlyVersion,
	openHome,
	readWindowsUnit,
	readWorkspaceLockState,
	serviceManagerKind,
	serviceOwnsWorkspace,
	setAsideHome,
	setHomeCreator,
	startTask,
	taskState,
	type UpdateChannel,
	updateActionFor,
	updateCheckDisabledBy,
	WORKSPACE_LOCK_FILE,
} from "prismalens/host/config";
import { rmSync } from "prismalens/host/config/held-files";
import {
	resolveBackendMain,
	startBackend,
	stopBackend,
	waitForHealth,
} from "./backend.js";
import { trustedSender } from "./browser.js";
import {
	attachBrowser,
	guardAppWindow,
	hideWhileInUse,
	navigateWindow,
	serveBrowser,
} from "./browser-pane.js";
import {
	flushBrowserSession,
	prepareBrowserSession,
} from "./browser-session.js";
import { runBrowserSmoke } from "./browser-smoke.js";
import {
	backgroundColor,
	DEVICE_KEY_CHANNEL,
	frameOptions,
	isTheme,
	TERMINAL_KEY_CHANGED_CHANNEL,
	TERMINAL_KEY_CHANNEL,
	THEME_CHANNEL,
	THEME_COOKIE,
	type Theme,
	themeFromCookie,
	titleBarOverlay,
} from "./chrome.js";
import {
	cantConnectDialog,
	checkServer,
	confirmConnectDialog,
	connectFailedDialog,
	copyLinkDialog,
	type Dialog,
	newerServerDialog,
	noOperatorScopeDialog,
	olderServerDialog,
	ownServerDialog,
	parseConnectionFile,
	parseConnectLink,
	SIGN_IN_REFUSED,
	unreachableDialog,
} from "./connection.js";
import { downloadDmg } from "./dmg-update.js";
import {
	firstRunPending,
	openWelcomeWindow,
	skipFirstRun,
} from "./first-run.js";
import { openDesktopHome, resolveDesktopHome } from "./home.js";
import { KeepAwake } from "./keep-awake.js";
import {
	APP_USER_MODEL_ID,
	applyLauncherPlan,
	installedByInstaller,
	launcherIo,
	planLauncher,
	readAppStamp,
	receiptPaths,
} from "./launcher.js";
import { readLoginShellEnv } from "./login-shell-path.js";
import { appMenuTemplate } from "./menu.js";
import {
	createNotifier,
	oneAtATime,
	reveal,
	runningCount,
	type ThreadRunSummary,
} from "./notifications.js";
import { createUpdateSession, openUpdateOffer } from "./offer.js";
import { CASKROOMS, resolveAppOwner } from "./owner.js";
import { pruneInstalledUpdate, updaterCache } from "./pending-update.js";
import {
	PICK_FOLDER_CHANNEL,
	pickFolder,
	pickFolderAvailable,
} from "./pick-folder.js";
import {
	askBackend,
	createQuitGuard,
	type QuitDecision,
	quitAfterBackend,
	settledDecision,
} from "./quit-guard.js";
import {
	actingHeaders,
	claimTerminalKeyInBackground,
	fetchInstanceId,
	hasOperatorScope,
	NewerServerError,
	OlderServerError,
	operatorToken,
	storedCandidates,
	storedKeyFor,
} from "./session.js";
import {
	type SmokeCommand,
	type SmokeControl,
	startSmokeControl,
} from "./smoke-control.js";
import { type Splash, splashHtml, startWithSplash } from "./splash.js";
import {
	appendTail,
	type BackendSpawn,
	backendSpawn,
	backendUrl,
	newerBackendDialog,
	nextFreePort,
	notReadyMessage,
	olderBackendDialog,
	pairOperatorSpawn,
	planLaunch,
	portFree,
	portTakenDialog,
	refusalIcon,
	type StopDialog,
	serviceStartCommands,
	stopDialog,
	type Target,
	type WaitedOn,
} from "./supervisor.js";
import { trayStatus } from "./tray.js";
import {
	checkUpdate,
	type DownloadedUpdate,
	nativeInstallAvailable,
	type Update,
	type UpdateCheck,
} from "./updates.js";

const READY_TIMEOUT_MS = 60_000;
/** `pnpm dev:desktop`: window on the running Vite dev server instead of a packed backend. */
const DEV_URL = process.env.PRISMALENS_DESKTOP_DEV_URL;
const POLL_MS = 15_000;
/** How long an attached or connected server may stay silent before the window says it's gone. */
const GONE_GRACE_MS = 30_000;
/** Every dialog's title; the default is the package name, `@prismalens/desktop` (#673 w50). */
const TITLE = "PrismaLens";

// Before `ready` and the single-instance lock, both of which live in `userData` (fslayout1 §2.3).
setHomeCreator(app.getVersion());
const desktopHome = openDesktopHome(
	resolveDesktopHome(
		process.env,
		process.platform,
		app.isPackaged,
		process.argv,
	),
);
if ("home" in desktopHome) {
	if (desktopHome.profile) app.setPath("userData", desktopHome.profile);
	process.env.PRISMALENS_HOME = desktopHome.home;
}
/** A port chosen for this run because the workspace's own was taken; never saved. */
let portOverride: number | null = null;

let child: ChildProcess | null = null;
let window: BrowserWindow | null = null;
let notify: ReturnType<typeof createNotifier>;
let tray: Tray | null = null;
let baseUrl = "";
/** The window's device token, also the Bearer the notification poll sends. */
let deviceToken = "";
let terminalKey: string | undefined;
let deviceKey: string | undefined;
/** The terminal's second credential (#931), and the key every change carries. */
const terminalKeys = keyFile("terminal-keys.json");
const deviceKeys = keyFile("device-keys.json");
const refusedClaims = new Map<string, number>();
let ready = false;
let quitting = false;
/** One answer per quit from the owned backend: may a staged update install as the app quits. */
const quitGuard = createQuitGuard(() =>
	askBackend(baseUrl, actingHeaders(deviceToken, deviceKey)),
);

/** A staged update installs on quit only when no turn runs and it is for the current channel. */
function installOnQuit(decision: QuitDecision): void {
	downloadedUpdate?.setInstallOnQuit(
		decision === "idle" && downloadedUpdate.channel === updateChannel(),
	);
}
let shutdown: "idle" | "stopping" | "flushed" = "idle";

async function finishQuit(): Promise<void> {
	try {
		await flushBrowserSession();
	} catch (error) {
		console.error("Could not save the browser session", error);
	}
	shutdown = "flushed";
	app.quit();
}

/** This launcher spawned the backend, rather than attaching to a `pl up`. */
let owned = false;
let backendMainPath = "";
/** The last stderr lines of the owned backend, for the dialog when it stops. */
let stderrTail: string[] = [];
/** A stop dialog is up; the poll must not stack a second one. */
let stopShown = false;
let running = 0;
let keepAwake: KeepAwake | undefined;
/** A newer release this copy's owner can install, once the check has found one. */
let update: Update | null = null;
let downloadedUpdate:
	| (DownloadedUpdate & Pick<Update, "channel" | "version" | "url">)
	| null = null;
/** The app's theme, read from its cookie at boot and pushed by the page after. */
let theme: Theme = "dark";
/** Rebuilds the tray menu; set once the tray exists. */
let refreshTray: () => void = () => {};

const readText = (path: string): string | null => {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
};

/** Whether the install script put this copy here: its receipt names this app and the app carries its id. */
function installedByScript(): boolean {
	return receiptPaths(
		process.platform,
		process.execPath,
		installerDataDir(),
	).some((receipt) =>
		installedByInstaller({
			platform: process.platform,
			execPath: process.execPath,
			receipt: readText(receipt),
			// The installers mark their app: an xattr on the macOS bundle's executable, a file beside the exe elsewhere.
			installId: (appPath) => {
				if (process.platform === "darwin") {
					const r = spawnSync(
						"/usr/bin/xattr",
						[
							"-p",
							"io.prismalens.install-id",
							join(appPath, "Contents", "MacOS", "PrismaLens"),
						],
						{ encoding: "utf8" },
					);
					return r.status === 0 ? r.stdout.trim() : null;
				}
				const dir =
					process.platform === "win32" ? path.dirname(appPath) : appPath;
				return readText(join(dir, ".prismalens-install-id"))?.trim() ?? null;
			},
			realpath: (p) => {
				try {
					return realpathSync.native(p);
				} catch {
					return p;
				}
			},
		}),
	);
}

let ownerCache: AppOwner | null = null;
/** The owner is resolved once for this launched desktop copy. */
function appOwner(): AppOwner {
	ownerCache ??= resolveAppOwner({
		platform: process.platform,
		execPath: process.execPath,
		stamp: app.isPackaged ? readAppStamp(process.resourcesPath) : null,
		development: !app.isPackaged,
		installedByScript,
		caskRecord: (version, cask) =>
			CASKROOMS.some((root) => existsSync(join(root, cask, version))),
		version: app.getVersion(),
	});
	return ownerCache;
}

/** The channel the shell's checks follow: the served workspace's choice, stable where the owner has no nightly. */
function updateChannel(): UpdateChannel {
	return effectiveUpdateChannel(
		workspaceDir(),
		appOwner(),
		process.env,
		app.getVersion(),
	);
}

let savingImage: { channel: UpdateChannel; version: string } | undefined;
const offerIo: Parameters<typeof openUpdateOffer>[2] = {
	check: () => checkRelease(false),
	channel: () => updateChannel(),
	publish: (found) => {
		update = found;
		refreshTray();
	},
	showNoUpdate: (result) => showNoUpdate(result),
	action: (offer) =>
		updateActionFor(
			"electron",
			appOwner(),
			process.platform,
			offer?.version,
			offer?.channel ?? updateChannel(),
			app.getVersion(),
		),
	showSource: async (message) => {
		await showBox({ title: TITLE, message });
	},
	showCommand: async (command, offer) => {
		const { response } = await showBox({
			title: TITLE,
			message: offer
				? `PrismaLens ${offer.version} is out`
				: "Upgrade PrismaLens",
			detail: `Quit PrismaLens, run ${command} in a terminal, then open the app again.`,
			buttons: [`Copy ${command}`, "Close"],
			defaultId: 0,
			cancelId: 1,
		});
		return response === 0;
	},
	copyCommand: (command) => clipboard.writeText(command),
	downloadDmg: async (image, version) => {
		if (savingImage) return;
		const channel = updateChannel();
		const { response } = await showBox({
			title: TITLE,
			message: "Download the PrismaLens update?",
			detail: `PrismaLens will save ${image.name} in Downloads and check its checksum before showing it in Finder. You’ll replace the app yourself.`,
			buttons: ["Download", "Cancel"],
			cancelId: 1,
		});
		if (response !== 0 || channel !== updateChannel() || savingImage) return;
		savingImage = { channel, version };
		try {
			const file = await downloadDmg(image, app.getPath("downloads"), session);
			shell.showItemInFolder(file);
			await showBox({
				title: TITLE,
				message: "Disk image verified",
				detail:
					"Quit PrismaLens, open the disk image in Finder, drag PrismaLens to Applications and choose Replace. The app is not notarized. If macOS blocks the first open, go to System Settings → Privacy & Security and choose Open Anyway if offered.",
			});
		} catch (error) {
			await showBox({
				title: TITLE,
				message: "Couldn’t download the update",
				detail: String(error),
			});
		} finally {
			savingImage = undefined;
		}
	},
	openExternal: (url) => shell.openExternal(url),
};

const openUpdate = (found: Update | null, checked = false) =>
	openUpdateOffer(found, checked, offerIo);

/**
 * Electron moves into /Applications only, asks for an administrator over a folder the user
 * can't write, and replaces what is there; offer it only when neither happens.
 */
function canMoveToApplications(): boolean {
	if (existsSync("/Applications/PrismaLens.app")) return false;
	try {
		accessSync("/Applications", fsConstants.W_OK);
		return true;
	} catch {
		return false;
	}
}

/** Gives a copy run from its download the launcher the installers write; see launcher.ts. */
async function registerLauncher(): Promise<void> {
	// The installed-app smoke turns it on to check the launcher this leaves (smoke-installed.mjs).
	if (
		!app.isPackaged ||
		(process.env.PRISMALENS_DESKTOP_SMOKE &&
			process.env.PRISMALENS_DESKTOP_SMOKE_LAUNCHER !== "1")
	)
		return;
	const stamp = readAppStamp(process.resourcesPath);
	const executable =
		stamp === "appimage" ? process.env.APPIMAGE : process.execPath;
	if (!executable || !path.isAbsolute(executable)) return;
	const plan = planLauncher(
		{
			platform: process.platform,
			execPath: executable,
			resourcesPath: process.resourcesPath,
			home: app.getPath("home"),
			appData: app.getPath("appData"),
			xdgDataHome: process.env.XDG_DATA_HOME,
			stamp,
			exists: existsSync,
			readText,
			isLink: (p) => {
				try {
					return lstatSync(p).isSymbolicLink();
				} catch {
					return false;
				}
			},
		},
		(path) => {
			try {
				return shell.readShortcutLink(path);
			} catch {
				return null;
			}
		},
	);
	await applyLauncherPlan(plan, launcherIo({ dialog, shell }, TITLE));
	if (plan.kind === "offer-move") {
		const asked = join(
			app.getPath("userData"),
			"move-to-applications-declined",
		);
		if (existsSync(asked) || !canMoveToApplications()) return;
		const { response, checkboxChecked } = await showBox({
			type: "question",
			buttons: ["Move to Applications", "Not Now"],
			defaultId: 0,
			cancelId: 1,
			message: "Move PrismaLens to your Applications folder?",
			detail: "It then opens from Launchpad and Spotlight.",
			checkboxLabel: "Don't ask again",
		});
		if (response === 0) {
			// Never over another PrismaLens.app: Electron's default trashes one that isn't running.
			let conflict = false;
			const moved = app.moveToApplicationsFolder({
				conflictHandler: () => {
					conflict = true;
					return false;
				},
			});
			if (!moved && conflict)
				await showBox({
					title: TITLE,
					message: "PrismaLens is already in your Applications folder",
					detail:
						"That copy was left as it is. Open it from Launchpad or Spotlight, or delete it and try again.",
				});
		} else if (checkboxChecked) {
			mkdirSync(app.getPath("userData"), { recursive: true });
			writeFileSync(asked, "");
		}
	}
}

function connectionPath(): string {
	return join(app.getPath("userData"), "connection.json");
}

/** The saved server's origin; read once at boot, so a change takes effect on relaunch. */
function readConnection(): string | null {
	try {
		return parseConnectionFile(readFileSync(connectionPath(), "utf8"));
	} catch {
		return null;
	}
}

/** Set once at boot: the origin of the server the window uses instead of this app's own. */
let connection: string | null = null;
/** Set when a proof drives the packaged app (PRISMALENS_DESKTOP_SMOKE_CONTROL). */
let smokeControl: SmokeControl | null = null;

/** Every dialog: under smoke control the proof answers it instead of a person. */
async function showBox(
	options: Electron.MessageBoxOptions,
): Promise<
	Pick<Electron.MessageBoxReturnValue, "response" | "checkboxChecked">
> {
	if (!smokeControl) return dialog.showMessageBox(options);
	const response = await smokeControl.ask({
		message: options.message,
		detail: options.detail ?? "",
		buttons: options.buttons ?? ["OK"],
	});
	return { response, checkboxChecked: false };
}

/** What a proof may ask the packaged app to do; see smoke-control.ts. */
async function runSmokeCommand(command: SmokeCommand): Promise<unknown> {
	switch (command.op) {
		case "connect":
			return connectWithLink(command.link);
		case "disconnect":
			return disconnect();
		case "click-notification": {
			const n = shownNotifications[command.index];
			if (!n) throw new Error(`no notification ${command.index}`);
			n();
			return null;
		}
		case "url":
			return window?.webContents.getURL() ?? null;
		case "window-state":
			return {
				profile: app.getPath("userData"),
				backend: child?.pid,
				tray: !!tray && !tray.isDestroyed(),
				windows: BrowserWindow.getAllWindows().length,
				visible: window?.isVisible() ?? false,
				bounds: window?.getBounds() ?? null,
			};
		case "close-window":
			window?.close();
			return null;
		case "open-settings":
			if (await firstRunPending(sessionFetch, baseUrl)) {
				if (!(await skipFirstRun(sessionFetch, baseUrl)))
					throw new Error("Could not skip first run");
			}
			openWindow("/settings");
			return null;
		case "resize-window": {
			if (!window) throw new Error("No main window");
			const { workArea } = screen.getPrimaryDisplay();
			window.setBounds({
				x: workArea.x + 24,
				y: workArea.y + 24,
				width: Math.min(960, workArea.width - 48),
				height: Math.min(640, workArea.height - 48),
			});
			return null;
		}
		case "text":
			return window
				? window.webContents.executeJavaScript("document.body.innerText")
				: null;
		case "stream":
			return window
				? window.webContents.executeJavaScript(
						"document.documentElement.dataset.liveStream ?? null",
					)
				: null;
		case "api":
		case "browser-read":
		case "browser-type":
		case "browser-paste":
			return runBrowserSmoke(command, window);
		case "quit":
			app.quit();
			return null;
		case "answer":
			return null;
	}
}

/** Notifications in the order shown, so a proof can click the nth. */
const shownNotifications: Array<() => void> = [];

function showNotification(
	text: { title: string; body: string; silent?: boolean },
	path: string,
	click = () => openWindow(path),
): void {
	notify(text, click);
	smokeControl?.emit({
		kind: "notification",
		index: shownNotifications.push(click) - 1,
		text: `${text.title}: ${text.body}`,
		path: `${baseUrl}${path}`,
	});
}

function workspaceDir(): string {
	if ("refused" in desktopHome) throw new Error(desktopHome.refused);
	// The packaged update smoke repoints PRISMALENS_HOME after startup (smokeNativeUpdate).
	return process.env.PRISMALENS_HOME || desktopHome.home;
}

class LaunchRefused extends Error {
	constructor(readonly dialog: StopDialog) {
		super(dialog.message);
	}
}

/** The owned backend exited while starting; its own stop dialog has the say. */
class BackendExited extends Error {}

/** The user chose to leave from a boot dialog; the quit or relaunch is already on its way. */
class Leaving extends Error {}

/** Settles when the owned backend exits; `connect` races its health wait against it. */
let exited: Promise<void> = new Promise(() => {});
let booted = false;

function protocol(): "http" | "https" {
	return process.env.PRISMALENS_PROTOCOL === "https" ? "https" : "http";
}

async function boot(): Promise<void> {
	if (DEV_URL) {
		owned = false;
		return connectTo(DEV_URL, { kind: "dev" });
	}
	connection = readConnection();
	if (connection) return bootConnection(connection);
	const dir = workspaceDir();
	backendMainPath = resolveBackendMain({
		resourcesPath: process.resourcesPath,
		env: process.env,
	});
	const service = installedService();
	const plan = planLaunch({
		lock: readWorkspaceLockState(dir),
		service,
		ownsWorkspace: serviceOwnsWorkspace(dir, service),
		serviceDisabled: service
			? await windowsTaskDisabled(service.unitPath)
			: false,
		storedPort: openHome(dir).port,
		protocol: protocol(),
	});
	owned = plan.kind === "spawn";
	if (plan.kind === "spawn") await spawnOwned(plan.target);
	if (plan.kind === "service" && service) await startService(service.unitPath);
	const lockPath = join(dir, WORKSPACE_LOCK_FILE);
	await connect(
		plan.target,
		plan.kind === "attach"
			? { kind: "attach", pid: plan.pid, lockPath }
			: plan.kind === "service"
				? { kind: "service" }
				: { kind: "spawn", lockPath, logs: homePaths().logs },
	);
}

/** Spawn `pl up` on the workspace's own port, refusing one something else holds. */
async function spawnOwned(target: Target): Promise<void> {
	if (!(await portFree(target.port))) {
		const holderInstanceId = await portHolder(target);
		const freePort = await nextFreePort(target.port);
		throw new LaunchRefused(
			portTakenDialog({
				port: target.port,
				byPrismaLens: holderInstanceId !== null,
				freePort,
				homeFile: homePaths().marker,
			}),
		);
	}
	const { PATH: loginShellPath, ...loginShellEnv } =
		(await readLoginShellEnv(["PATH", ...historyEnvKeys()])) ?? {};
	adopt(
		startBackend(
			backendSpawn({
				execPath: process.execPath,
				backendMain: backendMainPath,
				port: target.port,
				workspaceDir: workspaceDir(),
				env: {
					...process.env,
					PRISMALENS_APP_OWNER: appOwner(),
					PRISMALENS_DESKTOP_UPDATE_IPC: "1",
				},
				loginShellPath,
				loginShellEnv,
			}),
		),
	);
}

/** Track an owned backend: its stderr tail, and a stop dialog when it exits. */
function adopt(backend: ChildProcess): void {
	stderrTail = [];
	child = backend;
	owned = true;
	serveBrowser(backend);
	exited = new Promise((resolve) => backend.once("exit", () => resolve()));
	backend.on("message", (message) => {
		if (
			!message ||
			typeof message !== "object" ||
			!("kind" in message) ||
			message.kind !== DESKTOP_UPDATE_CHECK ||
			!("id" in message) ||
			typeof message.id !== "string" ||
			!("channel" in message) ||
			(message.channel !== "stable" && message.channel !== "nightly")
		)
			return;
		const { id } = message;
		void checkUpdate(appOwner(), message.channel).then((result) => {
			if (!backend.connected) return;
			const latest =
				result.kind === "found"
					? result.update.version
					: result.kind === "none"
						? null
						: undefined;
			backend.send({ kind: DESKTOP_UPDATE_CHECK, id, latest }, () => {});
		});
	});
	backend.stderr?.on("data", (chunk: Buffer) => {
		process.stderr.write(chunk);
		stderrTail = appendTail(stderrTail, chunk.toString("utf8"));
	});
	backend.once("exit", (code) => {
		if (child === backend) child = null;
		if (!quitting) void showStop({ owned: true, code, stderrTail });
	});
}

/** The link a refused sign-in needs, from the clipboard, only when it is for this server. */
class ConnectionNeedsLink extends Error {
	constructor() {
		super(SIGN_IN_REFUSED);
	}
}

/** Use the server saved by Connect to a server…; never starts anything here. */
async function bootConnection(url: string): Promise<void> {
	owned = false;
	try {
		await connectTo(url, { kind: "connection", url });
	} catch (error) {
		if (error instanceof Leaving) throw error;
		const host = new URL(url).host;
		const reason =
			error instanceof OlderServerError
				? olderServerDialog(host, error.version).message
				: error instanceof NewerServerError
					? newerServerDialog(host, error.version).message
					: error instanceof Error
						? error.message
						: String(error);
		const d = cantConnectDialog(host, reason);
		const { response } = await showBox({
			title: TITLE,
			type: "error",
			message: d.message,
			detail: d.detail,
			buttons: d.buttons,
			defaultId: 0,
			cancelId: d.buttons.length - 1,
		});
		if (response === 0) return bootConnection(url);
		if (response === 1) disconnect();
		else app.quit();
		throw new Leaving();
	}
	smokeControl?.emit({ kind: "connected", url });
}

/** The token a `pl pair --operator` link on the clipboard carries, for `origin` only. */
async function clipboardLinkFor(origin: string): Promise<string> {
	const link = parseConnectLink(await clipboard.readText());
	if (!link || link.origin !== origin) throw new ConnectionNeedsLink();
	return link.link;
}

/** Shows one of connection.ts's dialogs and resolves with the button index. */
async function showDialog(
	d: Dialog,
	type: "info" | "error" | "question" = "info",
) {
	const { response } = await showBox({
		title: TITLE,
		type,
		message: d.message,
		detail: d.detail,
		buttons: d.buttons,
		defaultId: 0,
		cancelId: d.buttons.length - 1,
	});
	return response;
}

/** Connect to a server…: check the server, redeem the link, save it, relaunch on it. */
async function connectWithLink(text: string): Promise<void> {
	const link = parseConnectLink(text);
	if (!link) {
		await showDialog(copyLinkDialog());
		return;
	}
	const host = new URL(link.origin).host;
	if ((await showDialog(confirmConnectDialog(host), "question")) !== 0) return;
	const check = await checkServer(link.origin, {
		ownInstanceId: connection ? null : ownInstanceId(),
	});
	if (check.kind !== "ok") {
		const d =
			check.kind === "unreachable"
				? unreachableDialog(host)
				: check.kind === "older"
					? olderServerDialog(host, check.version)
					: check.kind === "newer"
						? newerServerDialog(host, check.version)
						: ownServerDialog();
		await showDialog(d, "error");
		return;
	}
	const cookieName = deviceCookieName(check.instanceId);
	let token: string;
	try {
		token = await operatorToken({
			baseUrl: link.origin,
			cookieName,
			candidates: [],
			pairOperator: async () => link.link,
			onTerminalKey: (key) => terminalKeys.write(check.instanceId, key),
			onDeviceKey: (key) => deviceKeys.write(check.instanceId, key),
		});
	} catch (error) {
		await showDialog(
			connectFailedDialog(
				host,
				error instanceof Error ? error.message : String(error),
			),
			"error",
		);
		return;
	}
	if (!(await hasOperatorScope({ baseUrl: link.origin }, token))) {
		await showDialog(noOperatorScopeDialog(), "error");
		return;
	}
	await session.defaultSession.cookies.set({
		url: link.origin,
		name: cookieName,
		value: token,
		path: "/",
		httpOnly: true,
		sameSite: "lax",
		expirationDate: Date.now() / 1000 + 365 * 24 * 60 * 60,
	});
	writeIdentity(link.origin, check.instanceId);
	mkdirSync(app.getPath("userData"), { recursive: true });
	writeFileSync(connectionPath(), JSON.stringify({ url: link.origin }));
	app.relaunch();
	app.quit();
}

/** Disconnect: forget the saved server and relaunch on this computer's own; the sign-in is kept. */
function disconnect(): void {
	rmSync(connectionPath(), { force: true });
	app.relaunch();
	app.quit();
}

/** This computer's own instance id, from its home, so a link for it is refused. */
function ownInstanceId(): string | null {
	try {
		const state = inspectHome(workspaceDir());
		return state.kind === "open" ? state.marker.instanceId : null;
	} catch {
		return null;
	}
}

async function portHolder(target: Target): Promise<string | null> {
	try {
		return await fetchInstanceId(backendUrl(target));
	} catch {
		return null;
	}
}

async function windowsTaskDisabled(unitPath: string): Promise<boolean> {
	const unit = serviceManagerKind() === "schtasks" && readWindowsUnit(unitPath);
	if (!unit) return false;
	return (await taskState(unit).catch(() => "ready")) === "disabled";
}

/** Start, never enable, the unit `pl service install` wrote (#763); Windows can't start a disabled task. */
async function startService(unitPath: string): Promise<void> {
	const kind = serviceManagerKind();
	if (!kind) return;
	if (kind === "schtasks") {
		const unit = readWindowsUnit(unitPath);
		const failed = unit
			? await startTask(unit, unitPath)
			: `${unitPath} is missing or damaged`;
		if (failed) throw new Error(failed);
		return;
	}
	for (const step of serviceStartCommands(
		kind,
		unitPath,
		process.getuid?.() ?? 0,
	)) {
		const result = spawnSync(step.argv[0] as string, step.argv.slice(1), {
			encoding: "utf8",
		});
		if (result.status !== 0 && !step.optional) {
			throw new Error(
				`\`${step.argv.join(" ")}\` failed: ${result.stderr || result.error?.message || result.status}`,
			);
		}
	}
}

async function connect(target: Target, on: WaitedOn): Promise<void> {
	return connectTo(backendUrl(target), on);
}

async function connectTo(url: string, on: WaitedOn): Promise<void> {
	baseUrl = url;
	const healthy = await Promise.race([
		waitForHealth(baseUrl, READY_TIMEOUT_MS),
		owned ? exited.then(() => null) : new Promise<never>(() => {}),
	]);
	if (healthy === null) throw new BackendExited();
	if (!healthy) throw new Error(notReadyMessage(baseUrl, READY_TIMEOUT_MS, on));
	smokeControl?.emit({ kind: "healthy" });
	await pairWindow(workspaceDir());
	const [themeCookie] = await session.defaultSession.cookies.get({
		url: baseUrl,
		name: THEME_COOKIE,
	});
	applyTheme(themeFromCookie(themeCookie?.value));
	ready = true;
}

/** The instance id each base URL answered with last, kept in userData. */
function identityPath(): string {
	return join(app.getPath("userData"), "instances.json");
}

function readIdentities(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(identityPath(), "utf8")) as Record<
			string,
			string
		>;
	} catch {
		return {};
	}
}

function writeIdentity(url: string, instanceId: string): void {
	mkdirSync(app.getPath("userData"), { recursive: true });
	writeFileSync(
		identityPath(),
		JSON.stringify({ ...readIdentities(), [url]: instanceId }),
		{ mode: 0o600 },
	);
}

async function pairWindow(dir: string): Promise<void> {
	const jar = session.defaultSession.cookies;
	const instanceId = await fetchInstanceId(baseUrl);
	const cookieName = deviceCookieName(instanceId);
	const [stored] = await jar.get({ url: baseUrl, name: cookieName });
	const pairOperator = (): Promise<string> =>
		connection
			? clipboardLinkFor(connection)
			: DEV_URL
				? runForStdout({
						command: "pnpm",
						args: [
							"--silent",
							"--filter",
							"prismalens",
							"dev",
							"pair",
							"--operator",
						],
						env: process.env,
					})
				: runForStdout(
						pairOperatorSpawn({
							execPath: process.execPath,
							backendMain: backendMainPath,
							workspaceDir: dir,
							env: process.env,
						}),
					);
	let freshKey: string | undefined;
	let freshDeviceKey: string | undefined;
	deviceToken = await operatorToken({
		baseUrl,
		cookieName,
		candidates: storedCandidates({
			instanceId,
			expectedId: readIdentities()[baseUrl] ?? null,
			stored: stored?.value ?? null,
		}),
		pairOperator,
		onTerminalKey: (key) => {
			freshKey = key;
		},
		onDeviceKey: (key) => {
			freshDeviceKey = key;
		},
	});
	if (deviceToken !== stored?.value) {
		await jar.set({
			url: baseUrl,
			name: cookieName,
			value: deviceToken,
			path: "/",
			httpOnly: true,
			sameSite: "lax",
			// Validity is revocation, not expiry: the server's own cookie is a year.
			expirationDate: Date.now() / 1000 + 365 * 24 * 60 * 60,
		});
	}
	writeIdentity(baseUrl, instanceId);
	const token = deviceToken;
	const same = { token, storedToken: stored?.value };
	terminalKey = storedKeyFor({
		...same,
		fresh: freshKey,
		stored: terminalKeys.read()[instanceId],
	});
	deviceKey = storedKeyFor({
		...same,
		fresh: freshDeviceKey,
		stored: deviceKeys.read()[instanceId],
	});
	if (terminalKey) terminalKeys.write(instanceId, terminalKey);
	if (deviceKey) deviceKeys.write(instanceId, deviceKey);
	if (terminalKey && deviceKey) return;
	void claimTerminalKeyInBackground({
		instanceId,
		baseUrl,
		token,
		// A connected server's link is one-time and on the clipboard only once.
		pairOperator: connection
			? () => Promise.reject(new ConnectionNeedsLink())
			: pairOperator,
		refusedAt: refusedClaims,
		isCurrent: () => token === deviceToken,
		onKeys: (keys) => {
			terminalKey = keys.key;
			deviceKey = keys.deviceKey;
			terminalKeys.write(instanceId, keys.key);
			deviceKeys.write(instanceId, keys.deviceKey);
			if (window && !window.isDestroyed())
				window.webContents.send(TERMINAL_KEY_CHANGED_CHANNEL);
		},
	});
}

/** One kind of key per instance, in a file of its own beside the identities. */
function keyFile(name: string) {
	const path = () => join(app.getPath("userData"), name);
	const read = (): Record<string, string> => {
		try {
			return JSON.parse(readFileSync(path(), "utf8")) as Record<string, string>;
		} catch {
			return {};
		}
	};
	const write = (instanceId: string, key: string): void => {
		mkdirSync(app.getPath("userData"), { recursive: true });
		writeFileSync(path(), JSON.stringify({ ...read(), [instanceId]: key }), {
			mode: 0o600,
		});
	};
	return { read, write };
}

/** No silent quits: say why the backend stopped and offer the way on. */
async function showStop(input: {
	owned: boolean;
	code: number | null;
	stderrTail: string[];
}): Promise<void> {
	if (stopShown) return;
	stopShown = true;
	ready = false;
	keepAwake?.setWorking(0);
	refreshTray();
	const d = stopDialog({ ...input, connection });
	const { response } = await showBox({
		title: TITLE,
		type: d.kind === "attached-gone" ? "warning" : "error",
		message: d.message,
		detail: d.detail,
		buttons: d.buttons,
		defaultId: 0,
		cancelId: d.buttons.length - 1,
	});
	stopShown = false;
	if (d.kind === "connection-gone" && response === 1) return disconnect();
	if (response !== 0) {
		app.quit();
		return;
	}
	if (d.kind === "newer-database") {
		const found = update ?? (await newerRelease());
		await openUpdateOffer(found, false, offerIo, () => app.quit());
		return;
	}
	try {
		if (connection) {
			await bootConnection(connection);
			if (!booted) {
				afterBoot();
				return;
			}
			refreshTray();
			if (window) window.loadURL(baseUrl);
			else openWindow();
			return;
		}
		if (DEV_URL) {
			await connectTo(DEV_URL, { kind: "dev" });
		} else {
			const target: Target = {
				protocol: protocol(),
				host: "127.0.0.1",
				port: portOverride ?? openHome(workspaceDir()).port,
			};
			await spawnOwned(target);
			await connect(target, {
				kind: "spawn",
				lockPath: join(workspaceDir(), WORKSPACE_LOCK_FILE),
				logs: homePaths().logs,
			});
		}
		if (!booted) {
			afterBoot();
			return;
		}
		refreshTray();
		if (window) window.loadURL(baseUrl);
		else openWindow();
	} catch (error) {
		await refuse(error);
	}
}

/** A check on the channel saved now; one whose channel changed while it ran is run again. */
async function checkRelease(download = true): Promise<UpdateCheck> {
	for (let attempt = 0; attempt < 3; attempt++) {
		const channel = updateChannel();
		const result = await checkUpdate(appOwner(), channel, download);
		if (updateChannel() === channel) return result;
	}
	return { kind: "failed" };
}

const updateSession = createUpdateSession({
	channel: updateChannel,
	check: () => checkUpdate(appOwner(), updateChannel(), true),
	quitting: () => quitting,
	publish(found) {
		downloadedUpdate?.setInstallOnQuit(false);
		downloadedUpdate = null;
		offerIo.publish(found);
	},
	stage({ version, channel, url }, download) {
		download.setInstallOnQuit(true);
		downloadedUpdate = { ...download, version, channel, url };
		refreshTray();
	},
});

async function confirmUpdateRestart(): Promise<void> {
	const prepared = downloadedUpdate;
	if (!prepared || prepared.channel !== updateChannel()) return;
	const { response } = await showBox({
		title: TITLE,
		message: `Install update ${prepared.version} and restart PrismaLens?`,
		detail:
			"Restarting interrupts running threads. They may need to be resumed manually." +
			(process.platform === "win32"
				? " The installer is unsigned. If SmartScreen appears, select More info → Run anyway if offered."
				: ""),
		buttons: ["Cancel", "Install and restart"],
		defaultId: 0,
		cancelId: 0,
	});
	if (
		response === 1 &&
		prepared === downloadedUpdate &&
		prepared.channel === updateChannel()
	) {
		prepared.restart((error) => {
			console.warn("Desktop update install failed", error);
			void showBox({
				title: TITLE,
				message: `Couldn't install PrismaLens ${prepared.version}`,
				detail: "You can retry from the tray or download the release.",
				buttons: ["Close", "Open release"],
				cancelId: 0,
			})
				.then(({ response }) => {
					if (response === 1) return shell.openExternal(prepared.url);
				})
				.catch((error: unknown) =>
					console.warn("Could not open update release", error),
				);
		});
	}
}

async function smokeNativeUpdate(control: string): Promise<void> {
	const { log, expected, journey, checkNightlyPromotion, about } = JSON.parse(
		readFileSync(control, "utf8"),
	) as {
		log: string;
		expected: string;
		journey?: { ready: string; restart: string; finish: string };
		checkNightlyPromotion?: boolean;
		about?: "quit" | "restart";
	};
	process.env.PRISMALENS_HOME = path.dirname(control);
	delete process.env.PRISMALENS_UPDATE_CHANNEL;
	const report = (entry: string) => appendFileSync(log, `${entry}\n`);
	const fail = (message: string) => {
		report(`Error: ${message}`);
		app.exit(1);
	};
	const version = app.getVersion();
	report(`running ${version} (${appOwner()})`);
	const waitForMarker = async (file: string) => {
		const deadline = Date.now() + 180_000;
		while (!existsSync(file)) {
			if (Date.now() >= deadline) throw new Error(`Missing ${file}`);
			await delay(100);
		}
	};
	if (journey) {
		try {
			await boot();
			if (!owned || child?.pid === undefined)
				throw new Error("The smoke app did not start its own backend");
			// A session an older app paired claims its key after boot (claimTerminalKeyInBackground).
			const deadline = Date.now() + 60_000;
			while (!deviceKey) {
				if (Date.now() >= deadline)
					throw new Error("The window's session claimed no device key");
				await delay(100);
			}
			writeFileSync(
				journey.ready,
				JSON.stringify({
					version,
					baseUrl,
					token: deviceToken,
					deviceKey,
					pid: child.pid,
					appPid: process.pid,
				}),
				{ mode: 0o600 },
			);
		} catch (error) {
			return fail(String(error));
		}
	}
	if (version === expected) {
		if (journey) await waitForMarker(journey.finish);
		app.once("quit", () => report(`installed ${version}`));
		app.quit();
		return;
	}
	if (checkNightlyPromotion) {
		const promotion = await checkUpdate(appOwner(), "nightly");
		if (promotion.kind !== "found" || promotion.update.version !== expected)
			return fail(`Nightly promotion returned ${JSON.stringify(promotion)}`);
		report(`nightly check offered promoted stable ${expected}`);
	}
	if (about) {
		await boot();
		if (!owned) return fail("About requires the installed app's own backend");
		smokeControl = {
			emit() {},
			async ask({ message, buttons }) {
				if (
					message !== `Install update ${expected} and restart PrismaLens?` ||
					!isDeepStrictEqual(buttons, ["Cancel", "Install and restart"]) ||
					about !== "restart"
				) {
					fail(`Unexpected update dialog: ${message}`);
					return 0;
				}
				report(`confirmed restart ${expected}`);
				return 1;
			},
		};
		if (
			(await firstRunPending(sessionFetch, baseUrl)) &&
			!(await skipFirstRun(sessionFetch, baseUrl))
		)
			return fail("Could not skip first run before opening About");
		openMain("/settings?tab=about");
		if (!window) return fail("No About window");
		const page = window.webContents;
		const deadline = Date.now() + 120_000;
		let requested = false;
		let last = "";
		while (Date.now() < deadline) {
			await delay(250);
			if (page.isLoadingMainFrame()) continue;
			const row = await page.executeJavaScript(`(() => {
				const row = document.querySelector('[data-testid="desktop-update"]');
				const button = row?.querySelector('button:enabled');
				return { text: row?.innerText ?? '', button: button?.innerText };
			})()`);
			last = row.text;
			if (
				!requested &&
				(row.button === "Download update" || row.button === "Check now")
			) {
				requested = true;
				await page.executeJavaScript(
					`document.querySelector('[data-testid="desktop-update"] button:enabled').click()`,
				);
			} else if (
				requested &&
				row.button === "Restart to update" &&
				last.includes(`PrismaLens ${expected} is ready`)
			) {
				const staged = downloadedUpdate;
				if (staged?.version !== expected || staged.channel !== updateChannel())
					return fail("Wrong staged release");
				report(`offered ${expected} on ${staged.channel}`);
				report(`downloaded ${expected}`);
				report(
					`About ${about} ${version} -> ${expected} on ${staged.channel} (${appOwner()})`,
				);
				if (about === "quit") {
					app.once("quit", () => report(`${quitGuard.decision} quit`));
					app.quit();
				} else {
					await page.executeJavaScript(
						`document.querySelector('[data-testid="desktop-update"] button:enabled').click()`,
					);
				}
				return;
			} else if (row.button === "Retry") return fail(last);
		}
		return fail(`About update timed out: ${last}`);
	}
	const result = await checkRelease();
	if (
		result.kind === "found" &&
		result.update.version === expected &&
		result.update.dmg
	) {
		const { dmg, channel } = result.update;
		report(`offered ${expected} on ${channel}`);
		const file = await downloadDmg(dmg, path.dirname(control), session);
		app.once("quit", () => report(`verified ${file}`));
		app.quit();
		return;
	}
	if (
		result.kind !== "found" ||
		result.update.version !== expected ||
		!result.update.download
	) {
		return fail(`Native updater returned ${JSON.stringify(result)}`);
	}
	report(`offered ${result.update.version} on ${result.update.channel}`);
	const download = await result.update.download;
	if (!download) return fail("The native update download failed");
	report(`downloaded ${result.update.version}`);
	if (journey) await waitForMarker(journey.restart);
	download.restart();
}

async function newerRelease(): Promise<Update | null> {
	const result = await checkRelease(false);
	return result.kind === "found" ? result.update : null;
}

/** A launch that cannot go on: its dialog, then quit. */
async function refuse(error: unknown): Promise<void> {
	if (error instanceof BackendExited || error instanceof Leaving) return;
	const d =
		error instanceof LaunchRefused
			? error.dialog
			: error instanceof OlderServerError
				? olderBackendDialog(error.baseUrl, error.version)
				: error instanceof NewerServerError
					? newerBackendDialog(error.baseUrl, error.version)
					: null;
	if (d) {
		const { response } = await showBox({
			title: TITLE,
			type: refusalIcon(d),
			message: d.message,
			detail: d.detail,
			buttons: d.buttons,
			cancelId: d.buttons.length - 1,
		});
		// "Start on port N" is the button just before Quit (#673 w50).
		if (d.freePort && response === d.buttons.length - 2) {
			return startOnPort(d.freePort);
		}
	} else {
		dialog.showErrorBox("PrismaLens could not start", String(error));
	}
	app.quit();
}

/** Run this workspace's own backend on `port` for this launch only. */
async function startOnPort(port: number): Promise<void> {
	portOverride = port;
	const target: Target = { protocol: protocol(), host: "127.0.0.1", port };
	try {
		await spawnOwned(target);
		await connect(target, {
			kind: "spawn",
			lockPath: join(workspaceDir(), WORKSPACE_LOCK_FILE),
			logs: homePaths().logs,
		});
		if (!booted) {
			afterBoot();
			return;
		}
		refreshTray();
		if (window) window.loadURL(baseUrl);
		else openWindow();
	} catch (error) {
		await refuse(error);
	}
}

function runForStdout(plan: BackendSpawn): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(
			plan.command,
			plan.args,
			{ env: plan.env, windowsHide: true, timeout: 30_000 },
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		);
	});
}

const FIRST_SHOW_MS = 15_000;

/** First run's small window, open until it hands off to the main window or is closed. */
let welcome: BrowserWindow | null = null;
/** "pending" from the first ask until the main window opens: tray and second launch wait on it. */
let firstRun: "unasked" | "pending" | "done" = "unasked";
/** A path asked for while first run decides or shows (the tray's Settings), opened after it. */
let afterFirstRun: string | null = null;
const sessionFetch = (url: string, init: RequestInit) => {
	const headers = new Headers(init.headers);
	if (deviceKey) headers.set(DEVICE_KEY_HEADER, deviceKey);
	return session.defaultSession.fetch(url, { ...init, headers });
};

function openWindow(path?: string): void {
	// `second-instance` and `activate` can fire while the backend is booting.
	if (!ready) return;
	if (firstRun === "pending") {
		if (path) afterFirstRun = path;
		if (welcome) reveal(welcome);
		return;
	}
	if (window) {
		reveal(window);
		if (path) navigateWindow(window, baseUrl, path);
		return;
	}
	// The smoke run proves the main window renders, so it never waits on first run.
	if (
		firstRun === "unasked" &&
		!process.env.PRISMALENS_DESKTOP_SMOKE &&
		!smokeControl
	) {
		firstRun = "pending";
		void firstRunPending(sessionFetch, baseUrl).then((owed) =>
			owed ? openWelcome() : endFirstRun(path ?? "/"),
		);
		return;
	}
	endFirstRun(path ?? "/");
}

/** First run is over: the main window opens on its destination, or on a path asked for meanwhile. */
function endFirstRun(path: string): void {
	firstRun = "done";
	const next =
		afterFirstRun && (path === "/" || path === "/new") ? afterFirstRun : path;
	afterFirstRun = null;
	openMain(next);
}

function openWelcome(): void {
	const win = openWelcomeWindow({
		base: baseUrl,
		chrome: {
			...(process.platform === "darwin" ? {} : { icon: asset("icon.png") }),
			...frameOptions(process.platform, theme),
			webPreferences: {
				contextIsolation: true,
				nodeIntegration: false,
				preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
			},
		},
		create: (options) => new BrowserWindow(options),
		fetch: sessionFetch,
		queued: () => afterFirstRun,
		onShow: () => {
			onFirstShow?.();
			onFirstShow = null;
		},
		guard: (w) => guardAppWindow(w, () => baseUrl),
		end: (path) => {
			welcome = null;
			endFirstRun(path);
		},
	});
	welcome = win;
	win.on("closed", () => {
		if (welcome === win) welcome = null;
	});
}

function openMain(path: string): void {
	if (window) {
		reveal(window);
		navigateWindow(window, baseUrl, path);
		return;
	}
	const local = connection === null;
	const state = windowStateKeeper({ defaultWidth: 1280, defaultHeight: 840 });
	window = new BrowserWindow({
		x: state.x,
		y: state.y,
		width: state.width,
		height: state.height,
		// Below this the sidebar folds to the phone top bar; a desktop window
		// never needs to go there.
		minWidth: 800,
		minHeight: 560,
		title: "PrismaLens",
		// macOS takes the app bundle's icon; Linux and Windows need it here.
		...(process.platform === "darwin" ? {} : { icon: asset("icon.png") }),
		show: false,
		...frameOptions(process.platform, theme),
		webPreferences: {
			webviewTag: local,
			additionalArguments: local ? ["--pl-browser"] : [],
			contextIsolation: true,
			nodeIntegration: false,
			preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
		},
	});
	if (
		process.platform === "win32" &&
		state.x !== undefined &&
		!state.isMaximized &&
		!state.isFullScreen
	) {
		const win = window;
		win.once("show", () => {
			const initial = win.getBounds();
			const track = () => {
				if (win.isMinimized()) return;
				const bounds = win.getBounds();
				if (
					!win.isMaximized() &&
					!win.isFullScreen() &&
					isDeepStrictEqual(bounds, initial)
				)
					return;
				win.off("move", track);
				win.off("resize", track);
				win.off("maximize", track);
				win.off("enter-full-screen", track);
				state.manage(win);
			};
			win.on("move", track);
			win.on("resize", track);
			win.on("maximize", track);
			win.on("enter-full-screen", track);
		});
	} else state.manage(window);
	window.webContents.on("did-navigate", (_event, url) =>
		smokeControl?.emit({ kind: "load", url }),
	);
	// A failed load or a dead renderer never paints; show the window anyway so
	// the splash does not outlive the failure (#897).
	let shown = false;
	const firstShow = () => {
		if (shown) return;
		shown = true;
		clearTimeout(firstShowTimer);
		window?.show();
		onFirstShow?.();
		onFirstShow = null;
	};
	const firstShowTimer = setTimeout(firstShow, FIRST_SHOW_MS);
	window.once("ready-to-show", firstShow);
	window.webContents.on(
		"did-fail-load",
		(_e, _code, _desc, _url, isMainFrame) => {
			if (isMainFrame) firstShow();
		},
	);
	window.webContents.once("render-process-gone", firstShow);
	// PRISMALENS_DESKTOP_SMOKE=<png path>: prove the window rendered the app,
	// write the capture, quit. What CI runs under xvfb, and what a box with no
	// display server to look at runs by hand.
	const smoke = process.env.PRISMALENS_DESKTOP_SMOKE;
	if (smoke) {
		const win = window;
		const loaded = new Promise<void>((r) =>
			win.webContents.once("did-finish-load", () => r()),
		);
		const visible = new Promise<void>((r) => win.once("show", () => r()));
		void Promise.all([loaded, visible]).then(() => captureSmoke(win, smoke));
	}
	window.on("closed", () => {
		window = null;
	});
	// Only the backend's own origin renders inside the app; anything else goes
	// to the system browser.
	window.webContents.setWindowOpenHandler(({ url }) => {
		// Compare origins, not prefixes: `http://127.0.0.1:3001.evil` starts
		// with the base URL.
		let target: URL;
		try {
			target = new URL(url);
		} catch {
			return { action: "deny" };
		}
		// The current base, read per call: a restart or reattach can move it.
		const external =
			target.origin !== new URL(baseUrl).origin &&
			(target.protocol === "http:" || target.protocol === "https:");
		if (external) void shell.openExternal(target.href);
		return { action: "deny" };
	});
	guardAppWindow(window, () => baseUrl);
	if (local) {
		attachBrowser(window, () => baseUrl, app.isPackaged);
		hideWhileInUse(window, () => quitting);
	}
	window.loadURL(`${baseUrl}${path}`);
}

async function captureSmoke(win: BrowserWindow, path: string): Promise<void> {
	if (
		process.platform === "win32" &&
		process.env.PRISMALENS_DESKTOP_SMOKE_LAUNCHER === "1" &&
		process.env.PRISMALENS_DESKTOP_SMOKE_BALLOON === "1" &&
		tray
	) {
		const marker = (name: string) =>
			join(workspaceDir(), `notification-${name}`);
		writeFileSync(marker("ready"), "");
		const deadline = Date.now() + 30_000;
		while (!existsSync(marker("go")) && Date.now() < deadline) await delay(100);
		if (existsSync(marker("go"))) {
			tray.once("balloon-show", () =>
				writeFileSync(marker("shown"), "balloon-show"),
			);
			showNotification({ title: "PrismaLens", body: "Thread finished" }, "/");
			const timeout = Date.now() + 12_000;
			while (!existsSync(marker("shown")) && Date.now() < timeout)
				await delay(100);
		}
	}
	await new Promise((r) => setTimeout(r, 4_000));
	for (let attempt = 1; attempt <= 3; attempt++) {
		try {
			// Viz drops a copy request whose surface is replaced before it draws
			// (UnknownVizError); ask for it after a frame the shown window drew (#960).
			await Promise.race([
				win.webContents.executeJavaScript(
					"new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
				),
				new Promise((_, reject) =>
					setTimeout(() => reject(new Error("no frame in 5s")), 5_000),
				),
			]);
			const image = await win.webContents.capturePage();
			writeFileSync(path, image.toPNG());
			break;
		} catch (error) {
			console.error(`smoke capture attempt ${attempt} failed: ${error}`);
			await new Promise((r) => setTimeout(r, 1_000));
		}
	}
	app.quit();
}

/** Native surfaces follow the in-app theme: dialogs, menus, the frame. */
function applyTheme(next: Theme): void {
	theme = next;
	nativeTheme.themeSource = next;
	if (!window) return;
	window.setBackgroundColor(backgroundColor(next));
	if (process.platform !== "darwin")
		window.setTitleBarOverlay(titleBarOverlay(next));
}

/** Connect to a server… or Disconnect: one saved server, on every OS; none in dev. */
function connectionTrayItems(): MenuItemConstructorOptions[] {
	if (DEV_URL) return [];
	return [
		{ type: "separator" },
		connection
			? { label: "Disconnect", click: () => disconnect() }
			: {
					label: "Connect to a server…",
					click: () =>
						void clipboard.readText().then((text) => connectWithLink(text)),
				},
	];
}

function buildTray(): void {
	const iconPath = asset(
		process.platform === "darwin" ? "trayTemplate.png" : "tray.png",
	);
	const image = nativeImage.createFromPath(iconPath);
	if (process.platform === "darwin") image.setTemplateImage(true);
	const electronReady = app.isReady();
	tray = new Tray(image);
	notify = createNotifier(process.platform, tray, Notification);
	tray.setToolTip("PrismaLens");
	if (
		process.platform === "win32" &&
		process.env.PRISMALENS_DESKTOP_SMOKE &&
		process.env.PRISMALENS_DESKTOP_SMOKE_LAUNCHER === "1" &&
		process.env.PRISMALENS_HOME
	) {
		writeFileSync(
			join(workspaceDir(), "tray-smoke.json"),
			JSON.stringify({
				path: iconPath,
				ready: electronReady,
				created: !tray.isDestroyed(),
				empty: image.isEmpty(),
				size: image.getSize(),
				assets: {
					"tray.png": existsSync(iconPath),
					"tray@2x.png": existsSync(asset("tray@2x.png")),
				},
				bounds: tray.getBounds(),
			}),
		);
	}
	const refresh = () => {
		const loginItems: MenuItemConstructorOptions[] = [];
		if (
			app.isPackaged &&
			(process.platform === "win32" || process.platform === "darwin")
		) {
			const login = app.getLoginItemSettings().openAtLogin;
			loginItems.push({
				label: "Start at login",
				type: "checkbox",
				checked: login,
				click: () => {
					app.setLoginItemSettings({ openAtLogin: !login });
					refresh();
				},
			});
		}
		smokeControl?.emit({
			kind: "login-item",
			available: loginItems.length > 0,
		});
		const status = trayStatus(
			{
				ready,
				owned,
				baseUrl,
				connection,
			},
			running,
		);
		tray?.setToolTip(status.tooltip);
		// macOS shows a title beside the icon; elsewhere the menu line carries it.
		if (process.platform === "darwin")
			tray?.setTitle(running ? String(running) : "");
		tray?.setContextMenu(
			Menu.buildFromTemplate([
				...status.lines.map((line) => ({ label: line, enabled: false })),
				...(downloadedUpdate?.channel === updateChannel()
					? [
							{
								label: "Restart to update",
								click: () => void confirmUpdateRestart(),
							},
						]
					: update && !update.download
						? [
								{
									label: `Download PrismaLens ${update.version}…`,
									click: () =>
										nativeInstallAvailable(appOwner())
											? void checkForUpdatesNow()
											: void openUpdate(update),
								},
							]
						: []),
				// Windows and Linux have no app menu, so the tray is where a check is asked for.
				{ label: "Check for Updates…", click: () => void checkForUpdatesNow() },
				{ type: "separator" },
				{ label: "Open PrismaLens", click: () => openWindow() },
				{
					label: "Pair a device",
					click: () => openWindow("/settings?tab=devices"),
				},
				{ type: "separator" },
				...loginItems,
				...connectionTrayItems(),
				{ type: "separator" },
				{ label: "Quit", click: () => app.quit() },
			]),
		);
	};
	refreshTray = refresh;
	refresh();
	tray.on("click", () => openWindow());
}

// `assets/` ships inside the app (build.files); electron-builder's `build/` does not (#745).
function asset(name: string): string {
	return fileURLToPath(new URL(`../assets/${name}`, import.meta.url));
}

function watchWorkingTurns(): void {
	if (!pickFolderAvailable(baseUrl, connection !== null)) return;
	const power = new KeepAwake(
		join(app.getPath("userData"), "keep-awake.json"),
		powerMonitor,
		powerSaveBlocker,
	);
	keepAwake = power;
	const poll = oneAtATime(async () => {
		if (!ready || quitting) return;
		let count = 0;
		try {
			const response = await fetch(`${baseUrl}/api/threads/working-count`, {
				headers: { authorization: `Bearer ${deviceToken}` },
				signal: AbortSignal.timeout(4000),
			});
			if (response.ok) {
				const body: unknown = await response.json();
				if (
					body &&
					typeof body === "object" &&
					"count" in body &&
					typeof body.count === "number"
				)
					count = body.count;
			}
		} catch {
			// A lost backend must never keep this computer awake.
		}
		power.setWorking(ready && !quitting ? count : 0);
	});
	const timer = setInterval(poll, 5000);
	app.once("before-quit", () => {
		clearInterval(timer);
		power.dispose();
	});
	void poll();
}

function startPolling(): void {
	const id = randomUUID();
	let reset = true;
	let target: { eventId: string; path: string } | undefined;
	const pathOf = (id: string | null) =>
		id && /^[a-f0-9-]{36}$/i.test(id) ? `/threads/${id}` : "/";
	async function deliver() {
		const response = await fetch(`${baseUrl}/api/attention/delivery`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${deviceToken}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				id,
				focused: false,
				shell: true,
				native: process.platform === "win32" || Notification.isSupported(),
				viewing: null,
				reset,
			}),
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) return;
		const {
			notice,
			active,
			body,
			target: current,
		} = (await response.json()) as {
			target?: { eventId: string; threadId: string | null };
			notice: {
				eventId: string;
				threadId: string | null;
				interrupt: boolean;
				sound: boolean;
				channel: string;
			} | null;
			active: string[];
			body: string;
		};
		reset = false;
		if (notice?.channel === "native" && notice.interrupt && !body)
			target = undefined;
		if (target && current && active.includes(current.eventId)) {
			target.path = pathOf(current.threadId);
			target.eventId = current.eventId;
		} else if (target && !active.includes(target.eventId)) target = undefined;
		if (notice?.channel !== "native" || window?.isFocused() || quitting) return;
		const path = pathOf(notice.threadId);
		if (!notice.interrupt) {
			if (target && body) target.path = path;
			return;
		}
		if (!body) {
			if (notice.sound) shell.beep();
			return;
		}
		const group = { eventId: notice.eventId, path };
		target = group;
		showNotification(
			{ title: "PrismaLens", body, silent: !notice.sound },
			path,
			() => openWindow(target === group ? group.path : "/"),
		);
	}
	let status: number | undefined;
	const tick = async () => {
		try {
			const res = await fetch(`${baseUrl}/api/thread-records?limit=25`, {
				headers: { authorization: `Bearer ${deviceToken}` },
			});
			// Said once per change: a poll that stops answering would otherwise leave the tray silent.
			if (res.status !== status) {
				status = res.status;
				console.log(`tray poll: ${res.status}`);
			}
			smokeControl?.emit({ kind: "tick", status: res.status });
			if (!res.ok) return;
			const body = (await res.json()) as { data: ThreadRunSummary[] };
			const current = body.data;
			// A missed poll says nothing about the visible notification or the session.
			await deliver().catch(() => {});
			const count = runningCount(current);
			if (count !== running) {
				running = count;
				refreshTray();
			}
		} catch {
			smokeControl?.emit({ kind: "tick", status: null });
			// A missed poll is retried; an attached backend that is gone is said so.
			if (ready && !owned && !(await waitForHealth(baseUrl, GONE_GRACE_MS))) {
				void showStop({ owned: false, code: null, stderrTail: [] });
			}
		}
	};
	// A poll that outlasts the interval holds the next: a late answer could claim an older event.
	const once = oneAtATime(tick);
	setInterval(once, POLL_MS);
	void once();
}

const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000;

/** "Check for Updates…" (tray, macOS menu): always answers, unlike the daily check. */
async function checkForUpdatesNow(): Promise<void> {
	const result = await updateSession.run(
		(message, detail) => void showBox({ title: TITLE, message, detail }),
	);
	if (result.kind === "found") {
		if (!result.update.download) void openUpdate(result.update, true);
		return;
	}
	await showNoUpdate(result);
}

/** Why there is nothing to download: the lookup failed, a nightly waits for stable, or it's current. */
async function showNoUpdate(result: UpdateCheck): Promise<void> {
	const current = app.getVersion();
	// On stable while running a nightly, nothing newer means waiting, never "up to date" (#1239).
	const waiting = isNightlyVersion(current) && updateChannel() === "stable";
	const [message, detail] =
		result.kind === "failed"
			? [
					"Couldn't check for updates",
					result.reason ??
						"Could not retrieve or verify the release metadata. Choose Check for Updates… to try again.",
				]
			: waiting
				? [
						`Stable selected; still on nightly ${current}`,
						`Waiting for ${current.slice(0, current.indexOf("-"))} or later.`,
					]
				: ["PrismaLens is up to date", `You have ${current}.`];
	await showBox({ title: TITLE, message, detail });
}

/** Daily: a notification once per new version, and a tray item to download it. */
function startUpdateChecks(): void {
	if (!app.isPackaged || updateCheckDisabledBy(process.env)) return;
	const current = app.getVersion();
	const check = async () => {
		const known = update;
		const result = await updateSession.scheduled(
			async () => {
				const response = await fetch(`${baseUrl}/api/settings/about`, {
					headers: { authorization: `Bearer ${deviceToken}` },
					signal: AbortSignal.timeout(30_000),
				});
				if (!response.ok)
					throw new Error(`Update settings: ${response.status}`);
				return response.json();
			},
			() => checkRelease(false),
		);
		if (result?.kind !== "found") return;
		const found = result.update;
		if (
			!found.download &&
			found.channel === updateChannel() &&
			!downloadedUpdate
		)
			offerIo.publish(found);
		if (
			found.download ||
			found.channel !== updateChannel() ||
			found.version === known?.version
		)
			return;
		notify(
			{
				title: `PrismaLens ${found.version} is available`,
				body: `You have ${current}. Click to download the new version.`,
			},
			() =>
				nativeInstallAvailable(appOwner())
					? openWindow("/settings?tab=about")
					: void openUpdate(found),
		);
	};
	setInterval(() => void check(), UPDATE_EVERY_MS);
	void check();
}

function showSplash(): Splash {
	const win = new BrowserWindow({
		width: 360,
		height: 280,
		frame: false,
		resizable: false,
		show: false,
		title: TITLE,
		backgroundColor: backgroundColor(
			nativeTheme.shouldUseDarkColors ? "dark" : "light",
		),
		...(process.platform === "darwin" ? {} : { icon: asset("icon.png") }),
	});
	const icon = `data:image/png;base64,${readFileSync(asset("icon.png")).toString("base64")}`;
	const html = splashHtml(
		nativeTheme.shouldUseDarkColors ? "dark" : "light",
		icon,
	);
	win.once("ready-to-show", () => win.show());
	void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
	return {
		close: () => {
			if (!win.isDestroyed()) win.destroy();
		},
	};
}

/** Opens the main window and runs `onFirstShow` once, when it first paints. */
let onFirstShow: (() => void) | null = null;

/** A home this version doesn't open; a 0.5 workspace may be moved aside, which only renames it. */
/** A refused home under the release smoke exits with this code instead of a dialog (#1468). */
export const SMOKE_REFUSED_EXIT = 3;

async function refuseHome(home: {
	refused: string;
	legacy: string | null;
}): Promise<void> {
	// A modal blocks a headless runner; admission reads stderr and the exit code (#1468).
	if (process.env.PRISMALENS_DESKTOP_SMOKE) {
		process.stderr.write(`${home.refused}\n`);
		app.exit(SMOKE_REFUSED_EXIT);
		return;
	}
	if (!home.legacy) {
		dialog.showErrorBox("PrismaLens could not start", home.refused);
		app.quit();
		return;
	}
	const { response } = await showBox({
		type: "warning",
		title: TITLE,
		message: "PrismaLens could not start",
		detail: home.refused,
		buttons: ["Move it aside and start fresh", "Quit"],
		defaultId: 1,
		cancelId: 1,
		noLink: true,
	});
	if (response !== 0) {
		app.quit();
		return;
	}
	try {
		setAsideHome(home.legacy);
		app.relaunch();
	} catch (error) {
		dialog.showErrorBox(
			"PrismaLens could not start",
			error instanceof Error ? error.message : String(error),
		);
	}
	app.quit();
}

function afterBoot(): void {
	booted = true;
	buildTray();
	watchWorkingTurns();
	openWindow();
	startPolling();
	startUpdateChecks();
	smokeControl?.emit({ kind: "ready" });
}

if ("refused" in desktopHome) {
	void app.whenReady().then(() => refuseHome(desktopHome));
} else if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	prepareBrowserSession();
	app.on("second-instance", () => openWindow());
	// Only the app's own page gets the key: never a frame from another origin (#931).
	// First run's window saves its choices, so it gets the device's key, never the terminal's.
	for (const [channel, key, windows] of [
		[TERMINAL_KEY_CHANNEL, () => terminalKey, () => [window]],
		[DEVICE_KEY_CHANNEL, () => deviceKey, () => [window, welcome]],
	] as const)
		ipcMain.on(channel, (event) => {
			const own =
				windows().some((w) => w?.webContents === event.sender) &&
				event.senderFrame?.origin === new URL(baseUrl).origin;
			event.returnValue = own ? (key() ?? null) : null;
		});
	ipcMain.handle("prismalens:keep-awake", (event, enabled: unknown) => {
		if (
			!window ||
			!trustedSender(event, window.webContents, baseUrl) ||
			!keepAwake ||
			quitting
		)
			return null;
		if (typeof enabled === "boolean") keepAwake.setEnabled(enabled);
		return keepAwake.enabled;
	});
	ipcMain.handle("prismalens:update", async (event, action: unknown) => {
		if (
			!window ||
			!trustedSender(event, window.webContents, baseUrl) ||
			!owned ||
			!app.isPackaged ||
			quitting ||
			updateCheckDisabledBy(process.env) ||
			!pickFolderAvailable(baseUrl, connection !== null)
		)
			return null;
		const diskImage = appOwner() === "native-dmg";
		if (!diskImage && !nativeInstallAvailable(appOwner())) return null;
		if (savingImage && savingImage.channel === updateChannel())
			return { phase: "downloading", ...savingImage };
		if (action === "check") {
			const result = await updateSession.run();
			if (diskImage && result.kind === "found")
				await openUpdate(result.update, true);
		} else if (action === "restart" && !diskImage) {
			await confirmUpdateRestart();
		} else if (action !== "status") return null;
		return updateSession.status();
	});
	ipcMain.handle(PICK_FOLDER_CHANNEL, async (event) => {
		// The main window, or first run's small window: either may add a folder.
		const from = [window, welcome].find(
			(w) => w && trustedSender(event, w.webContents, baseUrl),
		);
		if (!from) return { unavailable: true };
		return pickFolder(
			{ showOpenDialog: (w, o) => dialog.showOpenDialog(w, o) },
			from,
			pickFolderAvailable(baseUrl, connection !== null),
		);
	});
	ipcMain.on(THEME_CHANNEL, (event, value: unknown) => {
		if (
			!window ||
			!trustedSender(event, window.webContents, baseUrl) ||
			!isTheme(value)
		)
			return;
		applyTheme(value);
	});
	app
		.whenReady()
		.then(async () => {
			if (appOwner() === "native-nsis" || appOwner() === "native-appimage")
				pruneInstalledUpdate(updaterCache(), app.getVersion());
			const smoke = join(process.resourcesPath, "update-smoke-control.txt");
			if (existsSync(smoke)) {
				await smokeNativeUpdate(readFileSync(smoke, "utf8"));
				return;
			}
			const control = process.env.PRISMALENS_DESKTOP_SMOKE_CONTROL;
			if (control) smokeControl = startSmokeControl(control, runSmokeCommand);
			// Taskbar grouping uses the build's appId.
			if (process.platform === "win32")
				app.setAppUserModelId(APP_USER_MODEL_ID);
			// Before the backend starts: a move to Applications relaunches the app.
			await registerLauncher().catch((error) =>
				console.warn("couldn't register the app's launcher", error),
			);
			Menu.setApplicationMenu(
				((template) => (template ? Menu.buildFromTemplate(template) : null))(
					appMenuTemplate(process.platform, TITLE, {
						openSettings: () => openWindow("/settings"),
						checkForUpdates: () => void checkForUpdatesNow(),
					}),
				),
			);
			// Cut, copy and paste where there is text to act on; nothing elsewhere.
			contextMenu({
				shouldShowMenu: (_event, params) =>
					params.isEditable || params.selectionText.trim() !== "",
				showSearchWithGoogle: false,
				showLookUpSelection: false,
				showInspectElement: !app.isPackaged,
			});
			await startWithSplash({
				showSplash,
				boot,
				openMain: (done) => {
					onFirstShow = done;
					afterBoot();
				},
				refuse,
			});
		})
		.catch((error) => {
			console.error(error);
			void refuse(error);
		});
	app.on("window-all-closed", () => {
		// Presence: closing the window leaves the tray and the backend running.
	});
	app.on("activate", () => openWindow());
	app.on("before-quit", (event) => {
		if (shutdown === "flushed") return;
		event.preventDefault();
		if (shutdown === "stopping") return;
		shutdown = "stopping";
		quitting = true;
		const running = child;
		if (!running || running.exitCode !== null || running.signalCode !== null) {
			installOnQuit(settledDecision(quitGuard, owned));
			void finishQuit();
			return;
		}
		void quitAfterBackend(running, quitGuard, {
			install: installOnQuit,
			quit: () => void finishQuit(),
			stop: stopBackend,
		});
	});
}
