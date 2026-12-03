import { build } from "esbuild";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createNodeBbSdk } from "../../../packages/sdk/dist/node.js";
import {
  createDesktopReleaseConfig,
  resolveDesktopReleaseChannel,
} from "./desktop-release-channel.mjs";
import { createPackagedAppLaunchArguments } from "./packaged-app-launch.mjs";
import { resolvePackagedAppBinary } from "./packaged-app-paths.mjs";
import { sleep, waitForChildExit } from "./child-process-helpers.mjs";
import { appendOutput, formatProcessOutput } from "./smoke-output.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const snapshot = JSON.parse(
  await readFile(
    resolve(packageRoot, "../server/src/assets/personal-profile.json"),
    "utf8",
  ),
);
const release = createDesktopReleaseConfig(
  resolveDesktopReleaseChannel(process.env),
);
const appBinary =
  process.env.BB_SMOKE_APP_BINARY ??
  (await resolvePackagedAppBinary({
    executableName: release.linuxExecutableName,
    platform: process.platform,
    productName: release.applicationName,
    releaseDir: join(packageRoot, "release"),
  }));
const root = await mkdtemp(join(tmpdir(), "bb-personal-profile-smoke-"));
const dataDir = join(root, "data");
const userDataDir = join(root, "user-data");
const manualInstructions =
  "Keep this local instruction after restarting the IDE.";
const screenshots = resolve(
  process.env.BB_SMOKE_SCREENSHOTS ?? join(root, "screenshots"),
);
await mkdir(screenshots, { recursive: true });
const deadlineMs = Number(process.env.BB_SMOKE_PROFILE_TIMEOUT_MS ?? 600_000);
if (!Number.isFinite(deadlineMs) || deadlineMs <= 0)
  throw new Error("Invalid BB_SMOKE_PROFILE_TIMEOUT_MS");
const cleanupModule = join(root, "smoke-process-cleanup.mjs");
await build({
  stdin: {
    contents: `export { killProcessesReferencingPath } from ${JSON.stringify(resolve(packageRoot, "../../packages/test-helpers/src/process-sweep.ts"))}; export { stopVerifiedProcess } from ${JSON.stringify(resolve(packageRoot, "../../packages/config/src/verified-process-stop.ts"))};`,
    resolveDir: packageRoot,
  },
  outfile: cleanupModule,
  bundle: true,
  conditions: ["source"],
  platform: "node",
  format: "esm",
  banner: {
    js: 'import { createRequire as smokeCreateRequire } from "node:module"; const require = smokeCreateRequire(import.meta.url);',
  },
  logLevel: "silent",
});
const { killProcessesReferencingPath, stopVerifiedProcess } = await import(
  pathToFileURL(cleanupModule).href
);

const stdout = [];
const stderr = [];
let child;
let spawnError;
let cdp;
const report = {
  appBinary,
  dataDir,
  userDataDir,
  screenshots,
  expectedPlugins: snapshot.plugins.length,
  checks: [],
};

const reservedPorts = new Set();
async function freePort() {
  const server = createServer();
  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Could not reserve smoke port");
  await new Promise((resolvePromise, reject) =>
    server.close((error) => (error ? reject(error) : resolvePromise())),
  );
  if (reservedPorts.has(address.port)) return freePort();
  reservedPorts.add(address.port);
  return address.port;
}
const serverPort = await freePort();
const daemonPort = await freePort();
const debugPort = await freePort();
const baseUrl = `http://127.0.0.1:${serverPort}`;
const sdk = createNodeBbSdk({ baseUrl, timeoutMs: 5_000 });

function checkAlive() {
  if (spawnError) throw spawnError;
  if (child && (child.exitCode !== null || child.signalCode !== null)) {
    throw new Error(
      `Packaged app exited: ${child.exitCode}/${child.signalCode}\n${formatProcessOutput({ stdout, stderr })}`,
    );
  }
}

async function wait(
  label,
  predicate,
  timeoutMs = deadlineMs,
  retryErrors = true,
) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    checkAlive();
    try {
      const result = await predicate();
      if (result) return result;
    } catch (error) {
      if (!retryErrors) throw error;
      last = error;
    }
    await sleep(500);
  }
  throw new Error(`${label} timed out${last ? `: ${last.message}` : ""}`);
}

function launch() {
  const env = {
    ...process.env,
    BB_DATA_DIR: dataDir,
    BB_SERVER_PORT: String(serverPort),
    BB_HOST_DAEMON_PORT: String(daemonPort),
    BB_SKIP_ONBOARDING: "1",
    BB_OWNER_AUTH: "false",
    BB_DESKTOP_OPEN_DEVTOOLS: "0",
  };
  for (const key of [
    "BB_DESKTOP_APP_URL",
    "BB_DESKTOP_NODE_EXEC_PATH",
    "ELECTRON_RUN_AS_NODE",
    "BB_DESKTOP_ATTACH_WITHOUT_PROMPT",
  ])
    delete env[key];
  spawnError = undefined;
  child = spawn(
    appBinary,
    [
      ...createPackagedAppLaunchArguments({
        platform: process.platform,
        userDataDir,
      }),
      "--remote-debugging-address=127.0.0.1",
      `--remote-debugging-port=${debugPort}`,
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.once("error", (error) => {
    spawnError = error;
  });
  child.stdout.on("data", (chunk) => appendOutput(stdout, chunk));
  child.stderr.on("data", (chunk) => appendOutput(stderr, chunk));
}

async function stop({ requireGraceful = false } = {}) {
  cdp?.close();
  cdp = undefined;
  let runtime;
  try {
    runtime = JSON.parse(
      await readFile(join(userDataDir, "owned-runtime.json"), "utf8"),
    );
    assert.equal(
      runtime.serverUrl,
      baseUrl,
      "Cleanup may only stop this isolated server",
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let graceful = true;
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    graceful = await waitForChildExit(child, 30_000);
    if (!graceful) {
      const killed = await killProcessesReferencingPath(root, {
        graceMs: 3_000,
      });
      report.cleanedPids = [
        ...new Set([...(report.cleanedPids ?? []), ...killed]),
      ];
      if (!(await waitForChildExit(child, 5_000))) {
        child.kill("SIGKILL");
        if (!(await waitForChildExit(child, 5_000)))
          throw new Error("Packaged app did not stop");
      }
    }
    report.shutdowns = [...(report.shutdowns ?? []), { graceful }];
  }
  child = undefined;
  if (runtime) {
    const outcome = await stopVerifiedProcess({
      pid: runtime.pid,
      startedAt: runtime.startedAt,
      verifyTokens: [runtime.bridgePath],
      signal: "SIGTERM",
      timeoutMs: 10_000,
      killTimeoutMs: 3_000,
    });
    assert.ok(
      ["stopped", "not-running"].includes(outcome.kind),
      `Isolated runtime cleanup: ${JSON.stringify(outcome)}`,
    );
  }
  const killed = await killProcessesReferencingPath(root, { graceMs: 3_000 });
  report.cleanedPids = [...new Set([...(report.cleanedPids ?? []), ...killed])];
  await wait(
    "Isolated owned server stopped",
    async () => {
      try {
        await sdk.system.config();
        return false;
      } catch {
        return true;
      }
    },
    10_000,
  );
  if (requireGraceful && !graceful)
    throw new Error(
      "The persistence smoke requires a graceful application shutdown",
    );
}

async function connectCdp(timeoutMs = deadlineMs) {
  const target = await wait(
    "Real application CDP page",
    async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) return false;
      const targets = await response.json();
      return targets.find(
        (entry) =>
          entry.type === "page" &&
          entry.url.startsWith(baseUrl) &&
          entry.webSocketDebuggerUrl,
      );
    },
    timeoutMs,
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolvePromise, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("CDP connection timed out"));
    }, 10_000);
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timeout);
        resolvePromise();
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timeout);
        reject(new Error("CDP connection failed"));
      },
      { once: true },
    );
    socket.addEventListener(
      "close",
      () => {
        clearTimeout(timeout);
        reject(new Error("CDP connection closed"));
      },
      { once: true },
    );
  });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("CDP closed"));
    }
    pending.clear();
  });
  return {
    send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP ${method} timed out`));
        }, 15_000);
        pending.set(id, { resolve: resolvePromise, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      socket.close();
    },
  };
}

async function evaluate(expression) {
  const response = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails)
    throw new Error(JSON.stringify(response.exceptionDetails));
  return response.result.value;
}

async function profileComplete() {
  const state = JSON.parse(
    await readFile(
      join(dataDir, "personal-profile", `${snapshot.id}.json`),
      "utf8",
    ),
  );
  const version = state.versions[snapshot.version];
  if (!version?.complete)
    throw new Error(
      `Profile incomplete: ${JSON.stringify(version?.errors ?? {})}`,
    );
  return state;
}

async function verifySkillAssets() {
  const root = resolve(packageRoot, "../../distribution/personal-profile");
  const inventory = JSON.parse(
    await readFile(join(root, "inventory.json"), "utf8"),
  );
  let files = 0;
  for (const skill of inventory.personal_skills) {
    const source = join(root, "skills", skill.name);
    const target = join(dataDir, "skills", skill.name);
    assert.deepEqual(
      await readFile(join(target, "SKILL.md")),
      await readFile(join(source, "SKILL.md")),
      skill.name,
    );
    const manifestPath = join(source, "SOURCE.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    for (const [path, hash] of Object.entries(manifest.files_sha256 ?? {})) {
      const installed = join(target, path);
      assert.equal(
        createHash("sha256")
          .update(await readFile(installed))
          .digest("hex"),
        hash,
        skill.name + "/" + path,
      );
      if ((await stat(join(source, path))).mode & 0o111)
        assert.ok(
          (await stat(installed)).mode & 0o111,
          skill.name + "/" + path + " must remain executable",
        );
      files++;
    }
  }
  const catalogPath = "skill-catalog.json";
  const expectedCatalog = await readFile(join(root, catalogPath));
  const installedCatalog = await readFile(
    join(dataDir, "personal-profile", catalogPath),
  );
  assert.deepEqual(
    installedCatalog,
    expectedCatalog,
    "Complete skill catalog must be installed",
  );
  const catalog = JSON.parse(installedCatalog.toString("utf8"));
  return {
    skills: inventory.personal_skills.length,
    supportingFiles: files,
    catalogEntries: catalog.counts.allEntries,
  };
}

async function verifyServer(manual = false) {
  const config = await sdk.system.config();
  assert.equal(
    resolve(config.dataDir),
    resolve(dataDir),
    "The packaged app must own the isolated server data directory",
  );
  assert.equal(config.appearance.themeId, snapshot.appearance.themeId);
  for (const [key, value] of Object.entries(snapshot.generalSettings))
    assert.deepEqual(config.generalSettings[key], value, `general.${key}`);
  const preferences = (await sdk.system.uiPreferences.list()).preferences;
  for (const entry of snapshot.uiPreferences) {
    assert.deepEqual(
      preferences[entry.key].value,
      manual && entry.key === "sidebar.sortDirection"
        ? "ascending"
        : entry.value,
      entry.key,
    );
  }
  const installed = (await sdk.plugins.list()).plugins;
  const requiresConfiguration = [];
  const inactiveServices = [];
  for (const expected of snapshot.plugins) {
    const actual = installed.find((plugin) => plugin.id === expected.id);
    assert.ok(actual, `Missing plugin ${expected.id}`);
    assert.equal(actual.enabled, expected.enabled, `${expected.id}.enabled`);
    if (expected.enabled) {
      const conditionalService =
        ["bb-account", "connect"].includes(expected.id) &&
        actual.status === "disabled";
      assert.ok(
        actual.status === "running" ||
          actual.status === "needs-configuration" ||
          conditionalService,
        `${expected.id}: ${actual.status}: ${actual.statusDetail}`,
      );
      if (actual.status === "needs-configuration")
        requiresConfiguration.push({
          id: actual.id,
          detail: actual.statusDetail,
        });
      if (conditionalService)
        inactiveServices.push({ id: actual.id, detail: actual.statusDetail });
    }
    if (Object.keys(expected.settings).length === 0) continue;
    const current = await sdk.plugins.getSettings({ pluginId: expected.id });
    for (const [key, value] of Object.entries(expected.settings)) {
      if (expected.id === "custom-instructions" && key === "instructions") {
        const helper = join(
          dataDir,
          "tools",
          "on-demand-mcp",
          "on-demand-mcp.mjs",
        );
        const quotedHelper = "'" + helper.replaceAll("'", `'"'"'`) + "'";
        assert.equal(
          current.values[key],
          manual
            ? manualInstructions
            : value.replaceAll(
                "~/.ai-ide/tools/on-demand-mcp/on-demand-mcp.mjs",
                () => quotedHelper,
              ),
          "custom-instructions.instructions",
        );
      } else
        assert.deepEqual(current.values[key], value, `${expected.id}.${key}`);
    }
  }
  return {
    plugins: snapshot.plugins.length,
    preferences: snapshot.uiPreferences.length,
    themeId: config.appearance.themeId,
    requiresConfiguration,
    inactiveServices,
  };
}

async function waitForProfileServices(manual = false) {
  return wait(
    manual ? "Restored profile services" : "Registered profile services",
    async () => {
      const installed = new Map(
        (await sdk.plugins.list()).plugins.map((plugin) => [plugin.id, plugin]),
      );
      for (const expected of snapshot.plugins) {
        const actual = installed.get(expected.id);
        if (!actual || (expected.enabled && actual.status === "starting"))
          return false;
        if (!expected.enabled) continue;
        const conditionalService =
          ["bb-account", "connect"].includes(expected.id) &&
          actual.status === "disabled";
        assert.ok(
          actual.status === "running" ||
            actual.status === "needs-configuration" ||
            conditionalService,
          `${expected.id}: ${actual.status}: ${actual.statusDetail}`,
        );
      }
      const config = await sdk.system.config();
      if (
        snapshot.appearance.themeId.startsWith("plugin:") &&
        !config.pluginThemes.some(
          (theme) => theme.id === snapshot.appearance.themeId,
        )
      )
        return false;
      return verifyServer(manual);
    },
    deadlineMs,
    false,
  );
}

async function inspectUi(dark) {
  return wait(
    "TailGrids navigation, workspace welcome and expected color mode",
    async () => {
      const value = await evaluate(`(() => {
      const root = document.documentElement;
      const nav = document.querySelector('.tg-navigation');
      const welcome = document.querySelector('.tg-hero');
      const color = document.createElement('div');
      color.style.backgroundColor = 'var(--canvas)';
      document.body.append(color);
      const canvas = getComputedStyle(color).backgroundColor;
      color.remove();
      return { dark: root.classList.contains('dark'), theme: localStorage.getItem('bb.theme'),
        canvas, background: getComputedStyle(document.body).backgroundColor,
        navigation: !!nav && nav.getBoundingClientRect().width > 0,
        newThread: !!nav?.querySelector('[data-tg-navigation-action="new-thread"]'),
        welcome: !!welcome && welcome.getBoundingClientRect().height > 0,
        url: location.href, desktop: typeof window.bbDesktop === 'object' };
    })()`);
      report.lastUiSnapshot = value;
      if (
        value.dark !== dark ||
        !value.navigation ||
        !value.newThread ||
        !value.welcome ||
        !value.desktop
      )
        return false;
      assert.equal(value.theme, dark ? "dark" : "light");
      assert.equal(
        value.canvas,
        dark ? "rgb(24, 24, 25)" : "rgb(250, 250, 250)",
      );
      assert.equal(value.background, value.canvas);
      return value;
    },
    60_000,
  );
}

async function clickUi(label, selector, labels = null) {
  const point = await wait(
    label,
    async () =>
      evaluate(`(() => {
    const labels = ${JSON.stringify(labels)};
    const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) => {
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && (!labels || labels.includes(element.textContent.trim()));
    });
    if (!target) return null;
    const bounds = target.getBoundingClientRect();
    return {x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2};
  })()`),
    30_000,
  );
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    button: "left",
    clickCount: 1,
    ...point,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    button: "left",
    clickCount: 1,
    ...point,
  });
}

async function inspectInstructionsDialog(expectedText) {
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.send("Page.bringToFront");
  return wait(
    "One centered instructions review with complete text and visible buttons",
    async () => {
      const metrics = await evaluate(`(() => {
      const review = document.querySelector('[data-testid="custom-instructions-welcome"]');
      const panel = review?.closest('[role="dialog"][data-state="open"]');
      if (!panel) return null;
      const rect = panel.getBoundingClientRect();
      return {
        width: innerWidth, height: innerHeight,
        top: rect.top, bottom: rect.bottom, center: (rect.top + rect.bottom) / 2,
        dialogs: document.querySelectorAll('[role="dialog"][data-state="open"]').length,
        completeText: review.querySelector('pre')?.textContent === ${JSON.stringify(expectedText)},
        buttonsVisible: [...review.querySelectorAll('button')].every(button => {
          const bounds = button.getBoundingClientRect();
          return bounds.top >= 0 && bounds.bottom <= innerHeight;
        }),
      };
    })()`);
      report.lastInstructionsLayout = metrics;
      if (
        !metrics ||
        metrics.dialogs !== 1 ||
        !metrics.completeText ||
        !metrics.buttonsVisible
      )
        return false;
      if (
        metrics.width >= 768 &&
        (Math.abs(metrics.center - metrics.height / 2) > 3 ||
          metrics.top < 8 ||
          metrics.bottom > metrics.height - 8)
      )
        return false;
      return metrics;
    },
    30_000,
  );
}

async function chooseLightMode() {
  await cdp.send("Page.bringToFront");
  await cdp.send("Page.navigate", { url: `${baseUrl}/settings/appearance` });
  await wait("Appearance theme control ready for keyboard input", async () =>
    evaluate(`(() => {
      if (location.pathname !== "/settings/appearance") return false;
      const button = document.querySelector('button[aria-label="Theme"], button[aria-label="Тема"]');
      if (!button || button.disabled || button.getBoundingClientRect().width === 0) return false;
      button.focus();
      return document.activeElement === button;
    })()`),
  );
  for (const type of ["keyDown", "keyUp"])
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key: "ArrowDown",
      code: "ArrowDown",
      windowsVirtualKeyCode: 40,
      nativeVirtualKeyCode: process.platform === "darwin" ? 125 : 40,
    });
  report.themeMenu = await evaluate(`(() => ({
    focused: document.hasFocus(),
    active: document.activeElement?.outerHTML,
    menus: [...document.querySelectorAll('[role="menu"], [role="menuitem"], [role="option"]')].map((element) => ({role: element.getAttribute("role"), text: element.textContent.trim(), visible: element.getBoundingClientRect().width > 0}))
  }))()`);
  await clickUi("Light theme option", '[role="menuitem"]', [
    "Light",
    "Светлая",
  ]);
  await wait(
    "Light theme selected through Settings",
    async () =>
      evaluate(
        `localStorage.getItem('bb.theme') === 'light' && !document.documentElement.classList.contains('dark')`,
      ),
    30_000,
  );
  await cdp.send("Page.navigate", { url: baseUrl });
  return inspectUi(false);
}

async function screenshot(name) {
  const capture = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  const path = join(screenshots, name);
  await writeFile(path, Buffer.from(capture.data, "base64"));
  return path;
}

try {
  console.log(`Starting actual packaged personal profile smoke: ${appBinary}`);
  launch();
  await wait(
    "Real owned server",
    async () => (await sdk.system.config()).dataDir === dataDir,
  );
  await wait("Complete bundled personal profile", profileComplete);
  report.server = await waitForProfileServices();
  cdp = await connectCdp();
  const smokeViewport = await evaluate(
    "({width: innerWidth, height: innerHeight})",
  );
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: smokeViewport.width,
    height: smokeViewport.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const expectedInstructions = (
    await sdk.plugins.getSettings({ pluginId: "custom-instructions" })
  ).values.instructions;
  assert.equal(typeof expectedInstructions, "string");
  report.initialInstructionsLayout =
    await inspectInstructionsDialog(expectedInstructions);
  report.profileUiReload = true;
  await cdp.send("Page.reload");
  report.firstLaunch = await inspectUi(true);
  report.instructionsWelcome = await wait(
    "Custom instructions first-run review",
    async () =>
      evaluate(`(() => {
      const review = document.querySelector('[data-testid="custom-instructions-welcome"]');
      const text = review?.querySelector('pre')?.textContent ?? '';
      return text.length > 0 && review.closest('[role="dialog"][data-state="open"]') !== null;
    })()`),
    30_000,
  );
  report.instructionsLayout =
    await inspectInstructionsDialog(expectedInstructions);
  report.instructionsScreenshot = await screenshot(
    "custom-instructions-welcome.png",
  );
  await clickUi(
    "Acknowledge custom instructions",
    '[data-testid="custom-instructions-welcome"] button',
    ["Got it", "Понятно"],
  );
  await wait(
    "Custom instructions review closed",
    async () =>
      evaluate(`(() => {
    const element = document.querySelector('[data-testid="custom-instructions-welcome"]');
    const panel = element?.closest('[role="dialog"]');
    return !panel || (panel.dataset.state !== "open" && panel.getBoundingClientRect().top >= innerHeight - 1);
  })()`),
    30_000,
  );
  const optionalSetup =
    await evaluate(`[...document.querySelectorAll('button')].some(element =>
    ["Not now", "Не сейчас"].includes(element.textContent.trim()) && element.closest('[inert], [aria-hidden="true"]') === null)`);
  if (optionalSetup)
    await clickUi("Defer optional gateway setup", "button", [
      "Not now",
      "Не сейчас",
    ]);
  report.darkScreenshot = await screenshot("personal-profile-dark.png");
  if (snapshot.plugins.find((plugin) => plugin.id === "bb--mcp")?.enabled) {
    const registry = JSON.parse(
      await readFile(
        resolve(packageRoot, "../../distribution/personal-profile/mcp.json"),
        "utf8",
      ),
    );
    const expectedMcpNames = Object.keys(registry.servers).sort();
    await cdp.send("Page.navigate", {
      url: `${baseUrl}/plugins/bb--mcp/mcp-catalog`,
    });
    report.mcpCatalog = await wait("Visible IDE MCP catalog", async () => {
      const view = await evaluate(`(() => ({
        names: [...document.querySelectorAll('.mcp-catalog-name')].map((element) => element.textContent.trim()).sort(),
        onDemand: [...document.querySelectorAll('.mcp-catalog-details')].filter((element) => element.textContent.includes('По запросу')).length
      }))()`);
      if (view.names.length !== expectedMcpNames.length) return false;
      assert.deepEqual(view.names, expectedMcpNames);
      assert.equal(view.onDemand, expectedMcpNames.length);
      return view;
    });
    report.mcpScreenshot = await screenshot("personal-profile-mcp-catalog.png");
  } else {
    report.mcpCatalog = { enabled: false };
  }
  const control = await fetch(`${baseUrl}/api/v1/plugins/bb--mcp/http/mcp`, {
    signal: AbortSignal.timeout(5_000),
  });
  const mcpEnabled = snapshot.plugins.find(
    (plugin) => plugin.id === "bb--mcp",
  )?.enabled;
  assert.equal(
    control.status,
    mcpEnabled ? 404 : 503,
    "Inbound MCP control remains unavailable",
  );
  report.mcpControlStatus = control.status;
  await cdp.send("Page.navigate", { url: baseUrl });
  await inspectUi(true);
  const current = (await sdk.system.uiPreferences.list()).preferences[
    "sidebar.sortDirection"
  ];
  await sdk.system.uiPreferences.set({
    key: "sidebar.sortDirection",
    value: "ascending",
    expectedRevision: current.revision,
  });
  await sdk.plugins.updateSettings({
    pluginId: "custom-instructions",
    values: { instructions: manualInstructions },
  });
  report.manualThemeSelection = await chooseLightMode();
  await stop({ requireGraceful: true });
  await sleep(1_000);
  launch();
  await wait(
    "Owned server after relaunch",
    async () => (await sdk.system.config()).dataDir === dataDir,
  );
  await wait("Profile journal after relaunch", profileComplete);
  report.restoredServer = await waitForProfileServices(true);
  cdp = await connectCdp();
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: smokeViewport.width,
    height: smokeViewport.height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  report.relaunch = await inspectUi(false);
  report.preservedScreenshot = await screenshot(
    "personal-profile-preserved-light.png",
  );
  report.skillAssets = await verifySkillAssets();
  report.checks = [
    "actual packaged owned server",
    "complete profile journal",
    "all plugin states and safe settings",
    "all UI preferences",
    "TailGrids navigation",
    "TailGrids workspace welcome",
    "dark canvas",
    snapshot.plugins.find((plugin) => plugin.id === "bb--mcp")?.enabled
      ? "all IDE MCP definitions visible without starting servers"
      : "MCP catalog plugin remains disabled",
    "all bundled skill bodies and supporting file hashes",
    "inbound MCP control remains disabled",
    "manual settings preserved after relaunch",
  ];
  report.passed = true;
  console.log(
    `Actual packaged personal profile smoke passed. Evidence: ${screenshots}`,
  );
} catch (error) {
  report.passed = false;
  report.error = error.stack ?? String(error);
  try {
    report.journal = JSON.parse(
      await readFile(
        join(dataDir, "personal-profile", `${snapshot.id}.json`),
        "utf8",
      ),
    );
  } catch {}
  if (!cdp) {
    try {
      cdp = await connectCdp(5_000);
    } catch {}
  }
  if (cdp) {
    try {
      report.failureScreenshot = await screenshot(
        "personal-profile-failure.png",
      );
    } catch {}
  }
  console.error(`${report.error}\n${formatProcessOutput({ stdout, stderr })}`);
  process.exitCode = 1;
} finally {
  try {
    await stop();
  } catch (error) {
    report.cleanupError = error.stack ?? String(error);
    report.passed = false;
    process.exitCode = 1;
  }
  await writeFile(
    join(screenshots, "personal-profile-report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  await writeFile(
    join(screenshots, "personal-profile-process.log"),
    formatProcessOutput({ stdout, stderr }) + "\n",
  );
  if (
    !report.cleanupError &&
    !process.env.BB_SMOKE_KEEP_DATA &&
    !screenshots.startsWith(root + "/")
  )
    await rm(root, { recursive: true, force: true });
}
