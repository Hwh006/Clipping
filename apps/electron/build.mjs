import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { binary } from "./src/server.cjs";

const desktop = import.meta.dirname;
const root = resolve(desktop, "../..");
const web = join(root, "apps/web");
const stage = join(desktop, ".stage");
const resources = join(stage, "resources");
const tools = join(desktop, "tooling");
const requireTool = createRequire(join(tools, "package.json"));
const requireWeb = createRequire(join(web, "package.json"));
const mode = process.argv[2] || "package";
const mac = process.platform === "darwin";
if (mac ? process.arch !== "arm64" : process.platform !== "win32" || process.arch !== "x64") {
	throw Error("Please build on Apple silicon macOS or Windows x64 with a matching Node architecture.");
}
function run(command, args, options = {}) {
	execFileSync(command, args, { cwd: desktop, stdio: "inherit", windowsHide: true, ...options });
}
function install(cwd, ...flags) {
	const args = [
		"ci",
		"--workspaces=false",
		"--install-strategy=hoisted",
		"--no-audit",
		"--no-fund",
		...flags,
	];
	if (mac) run("npm", args, { cwd });
	else run("cmd.exe", ["/d", "/c", "npm.cmd", ...args], { cwd });
}
if (
	!existsSync(join(tools, "node_modules/electron-builder")) ||
	!existsSync(join(tools, "node_modules/electron-updater"))
) {
	install(tools);
}

if (!process.argv.includes("--prepared")) {
	// Supply non-secret defaults even on a clean machine without .env.local.
	const env = {
		...process.env,
		NODE_ENV: "production",
		NEXT_TELEMETRY_DISABLED: "1",
		NEXT_PUBLIC_CLIPPING_DESKTOP: "1",
		NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:39841",
		DATABASE_URL: "postgresql://localhost/clipping",
		BETTER_AUTH_SECRET: "unused-offline-build-secret-only-0000",
		NEXT_PUBLIC_MARBLE_API_URL: "https://api.marblecms.com",
		MARBLE_WORKSPACE_KEY: "",
		UPSTASH_REDIS_REST_URL: "http://127.0.0.1:8079",
		UPSTASH_REDIS_REST_TOKEN: "unused",
	};
	run(process.execPath, [requireWeb.resolve("next/dist/bin/next"), "build"], { cwd: web, env });
	run(process.execPath, ["scripts/prepare.mjs"]);
	// The helper is dependency-free. Building it alone avoids compiling GPUI.
	run("rustc", [
		"--edition=2021",
		"-O",
		join(root, "rust/crates/desktop-encoder/src/main.rs"),
		"-o",
		binary(resources, "clipping-encoder"),
	]);
}
if (mode === "prepare") process.exit(0);
if (mode === "start") {
	run(requireTool("electron"), [desktop]);
} else if (mode === "package") {
	const { build, Platform, Arch } = requireTool("electron-builder");
	const icon = join(stage, "clipping.png");
	await requireWeb("sharp")(readFileSync(join(desktop, "icon.svg")))
		.png()
		.toFile(icon);
	const targets = mac
		? Platform.MAC.createTarget(["dmg", "zip"], Arch.arm64)
		: Platform.WINDOWS.createTarget(["nsis"], Arch.x64);
	// Keep workspace symlinks and build-time dependencies out of the application.
	const shell = mkdtempSync(join(tmpdir(), "clipping-app-"));
	const signedMac = mac && !!process.env.APPLE_TEAM_ID;
	const publisherName = process.env.WIN_PUBLISHER_NAME?.trim();
	const signedWin = !mac && !!process.env.WIN_CSC_LINK && !!publisherName;
	const entitlements = join(shell, "entitlements.plist");
	try {
		for (const file of ["src", "entitlements.plist"]) {
			cpSync(join(desktop, file), join(shell, file), { recursive: true });
		}
		for (const file of ["package.json", "package-lock.json"]) cpSync(join(tools, file), join(shell, file));
		install(shell, "--omit=dev", "--ignore-scripts");
		const manifest = {
			...requireTool(join(desktop, "package.json")),
			dependencies: requireTool("./package.json").dependencies,
			signedUpdates: signedMac || signedWin,
		};
		writeFileSync(join(shell, "package.json"), JSON.stringify(manifest));
		await build({
			projectDir: shell,
			targets,
			publish: "never",
			config: {
				appId: "com.clipping.editor",
				productName: "Clipping",
				// Generate update metadata only. CI publishes both platforms in one Release.
				publish: { provider: "github", owner: "Hwh006", repo: "Clipping", releaseType: "release" },
				forceCodeSigning: manifest.signedUpdates,
				electronVersion: requireTool("electron/package.json").version,
				directories: { output: join(desktop, "release") },
				icon,
				asar: true,
				npmRebuild: false,
				files: ["src/**/*", "!src/local-server.cjs", "package.json"],
				extraResources: [{ from: resources, to: ".", filter: ["**/*"] }],
				artifactName: "Clipping-${version}-${os}-${arch}.${ext}",
				win: {
					executableName: "Clipping",
					signtoolOptions: signedWin ? { publisherName } : undefined,
				},
				nsis: {
					oneClick: false,
					perMachine: false,
					allowToChangeInstallationDirectory: true,
					deleteAppDataOnUninstall: false,
					createDesktopShortcut: true,
				},
				mac: {
					category: "public.app-category.video",
					hardenedRuntime: signedMac,
					identity: signedMac ? undefined : "-",
					entitlements,
					entitlementsInherit: entitlements,
					notarize: signedMac,
				},
			},
		});
	} finally {
		rmSync(shell, { recursive: true, force: true });
	}
} else throw Error("Expected prepare, start or package");
