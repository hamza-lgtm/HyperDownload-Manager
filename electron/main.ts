import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  MenuItemConstructorOptions,
  nativeImage,
  NativeImage,
  Notification,
  shell,
  Tray,
} from "electron";
import { ChildProcess, spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";

const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";

const BACKEND_HOST = "127.0.0.1";
let backendPort = Number(process.env.IDM_BACKEND_PORT || 17650);
const BACKEND_TOKEN =
  process.env.IDM_BACKEND_TOKEN || crypto.randomBytes(24).toString("hex");

const IPC_REQ_PREFIX = "__HDM_IPC_REQ__";
const IPC_RES_PREFIX = "__HDM_IPC_RES__";
const IPC_EVT_PREFIX = "__HDM_IPC_EVT__";
const IPC_READY_PREFIX = "__HDM_IPC_READY__";

interface PendingIpcRequest {
  resolve: (val: { status: number; data: Record<string, unknown> }) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

let mainWindow: BrowserWindow | null = null;
let appTray: Tray | null = null;
let backendProcess: ChildProcess | null = null;
let isQuitting = false;
let hasShownTrayNotice = false;
let backendReady = false;
let readyWaiters: Array<() => void> = [];
let stdoutBuffer = "";
let pendingDeepLinkUrl: string | null = null;
const pendingIpcRequests = new Map<string, PendingIpcRequest>();

function getProjectRoot(): string {
  if (app.isPackaged) {
    return process.resourcesPath;
  }
  return path.resolve(__dirname, "..");
}

function getAppIconPath(): string {
  const iconFile = IS_WIN ? "icon.ico" : "icon.png";
  const candidates = [
    path.join(getProjectRoot(), "build", iconFile),
    path.join(__dirname, "..", "build", iconFile),
    path.join(getProjectRoot(), "public", "icon.png"),
    path.join(__dirname, "..", "public", "icon.png"),
    path.join(getProjectRoot(), "extensions", "chrome", "icon128.png"),
    path.join(getProjectRoot(), "extensions", "chrome", "icon48.png"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.join(__dirname, "..", "build", iconFile);
}

function getTrayNativeImage(): NativeImage {
  if (IS_MAC) {
    const templateCandidates = [
      path.join(getProjectRoot(), "build", "trayTemplate.png"),
      path.join(__dirname, "..", "build", "trayTemplate.png"),
    ];
    for (const candidate of templateCandidates) {
      if (fs.existsSync(candidate)) {
        const tmpl = nativeImage.createFromPath(candidate);
        if (!tmpl.isEmpty()) {
          tmpl.setTemplateImage(true);
          return tmpl;
        }
      }
    }
    const baseImg = nativeImage.createFromPath(getAppIconPath());
    if (!baseImg.isEmpty()) {
      const resized = baseImg.resize({ width: 18, height: 18, quality: "best" });
      return resized;
    }
  }

  const iconPath = getAppIconPath();
  const img = nativeImage.createFromPath(iconPath);
  if (!img.isEmpty()) {
    return img;
  }
  const fallbackPng = path.join(
    getProjectRoot(),
    "extensions",
    "chrome",
    "icon48.png"
  );
  return nativeImage.createFromPath(fallbackPng);
}

function resolveBackendCommand(): { command: string; prefixArgs: string[] } {
  const rootDir = getProjectRoot();
  const exeName = IS_WIN ? "backend_engine.exe" : "backend_engine";
  const bundledCandidates = [
    path.join(rootDir, "backend_engine", exeName),
    path.join(__dirname, "..", "backend_engine", exeName),
  ];
  for (const candidate of bundledCandidates) {
    if (fs.existsSync(candidate)) {
      if (!IS_WIN) {
        try {
          fs.chmodSync(candidate, 0o755);
        } catch {
          // Ignore chmod errors on read-only bundle mounts
        }
      }
      return { command: candidate, prefixArgs: [] };
    }
  }

  if (process.env.PYTHON_EXECUTABLE && fs.existsSync(process.env.PYTHON_EXECUTABLE)) {
    return { command: process.env.PYTHON_EXECUTABLE, prefixArgs: ["-m", "backend.main"] };
  }

  if (IS_WIN && process.env.LOCALAPPDATA) {
    const pyDirs = ["Python314", "Python313", "Python312", "Python311"];
    for (const dir of pyDirs) {
      const pyExe = path.join(
        process.env.LOCALAPPDATA,
        "Programs",
        "Python",
        dir,
        "python.exe"
      );
      if (fs.existsSync(pyExe)) {
        return { command: pyExe, prefixArgs: ["-m", "backend.main"] };
      }
    }
  }

  if (IS_MAC) {
    const macPythons = [
      "/opt/homebrew/bin/python3",
      "/usr/local/bin/python3",
      "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3",
      "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
      "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3",
      "/usr/bin/python3",
    ];
    for (const pyBin of macPythons) {
      if (fs.existsSync(pyBin)) {
        return { command: pyBin, prefixArgs: ["-m", "backend.main"] };
      }
    }
    return { command: "python3", prefixArgs: ["-m", "backend.main"] };
  }

  return { command: IS_WIN ? "python" : "python3", prefixArgs: ["-m", "backend.main"] };
}

function buildBackendEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUNBUFFERED: "1",
    PYTHONIOENCODING: "utf-8",
  };
  if (IS_MAC) {
    // GUI apps launched from Finder/Dock inherit a minimal PATH without Homebrew or /usr/local/bin
    const extraPaths = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
    const currentPath = env.PATH || "";
    const merged = [...extraPaths, ...currentPath.split(":").filter(Boolean)];
    env.PATH = Array.from(new Set(merged)).join(":");
  }
  return env;
}

function markBackendReady(): void {
  backendReady = true;
  while (readyWaiters.length > 0) {
    const fn = readyWaiters.shift();
    if (fn) fn();
  }
}

function handleBackendStdoutLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;

  if (trimmed.startsWith(IPC_READY_PREFIX)) {
    try {
      const info = JSON.parse(trimmed.slice(IPC_READY_PREFIX.length));
      if (typeof info.port === "number" && info.port > 0) {
        backendPort = info.port;
      }
    } catch {
      // Ignore parse error
    }
    markBackendReady();
    return;
  }

  if (trimmed.startsWith(IPC_RES_PREFIX)) {
    try {
      const parsed = JSON.parse(trimmed.slice(IPC_RES_PREFIX.length)) as {
        id: string;
        status: number;
        data: Record<string, unknown>;
      };
      const pending = pendingIpcRequests.get(parsed.id);
      if (pending) {
        clearTimeout(pending.timer);
        pendingIpcRequests.delete(parsed.id);
        pending.resolve({ status: parsed.status, data: parsed.data });
      }
    } catch {
      // Ignore malformed IPC response
    }
    return;
  }

  if (trimmed.startsWith(IPC_EVT_PREFIX)) {
    try {
      const evtPayload = JSON.parse(trimmed.slice(IPC_EVT_PREFIX.length));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("backend:event", evtPayload);
      }
    } catch {
      // Ignore malformed event
    }
    return;
  }

  process.stdout.write(`[python] ${trimmed}\n`);
}

function sendStdioBackendRequest(
  method: string,
  apiPath: string,
  body?: unknown,
  timeoutMs = 30000
): Promise<{ status: number; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    if (!backendProcess || !backendProcess.stdin || backendProcess.killed) {
      reject(new Error("Backend engine process is not running."));
      return;
    }

    const reqId = `ipc_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const timer = setTimeout(() => {
      pendingIpcRequests.delete(reqId);
      reject(new Error(`Backend IPC request timed out: ${method} ${apiPath}`));
    }, timeoutMs);

    pendingIpcRequests.set(reqId, { resolve, reject, timer });

    const payload = JSON.stringify({
      id: reqId,
      method,
      path: apiPath,
      body: body ?? null,
    });

    try {
      backendProcess.stdin.write(`${IPC_REQ_PREFIX}${payload}\n`, "utf-8");
    } catch (err) {
      clearTimeout(timer);
      pendingIpcRequests.delete(reqId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function startPythonBackend(): void {
  const rootDir = getProjectRoot();
  const dataDir = path.join(app.getPath("userData"), "data");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch {
    // Ignore if already exists
  }
  const { command, prefixArgs } = resolveBackendExecutableWithLog();
  const workingDir = app.isPackaged ? dataDir : rootDir;

  backendReady = false;
  stdoutBuffer = "";

  backendProcess = spawn(
    command,
    [
      ...prefixArgs,
      "--host",
      BACKEND_HOST,
      "--port",
      String(backendPort),
      "--token",
      BACKEND_TOKEN,
      "--data-dir",
      dataDir,
      "--stdio-ipc",
    ],
    {
      cwd: workingDir,
      env: buildBackendEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }
  );

  backendProcess.stdout?.on("data", (chunk: Buffer) => {
    stdoutBuffer += chunk.toString("utf-8");
    let newlineIdx = stdoutBuffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = stdoutBuffer.slice(0, newlineIdx);
      stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
      handleBackendStdoutLine(line);
      newlineIdx = stdoutBuffer.indexOf("\n");
    }
  });

  backendProcess.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(`[python-err] ${chunk.toString("utf-8")}`);
  });

  backendProcess.on("exit", (code) => {
    for (const [id, pending] of pendingIpcRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Backend process exited."));
      pendingIpcRequests.delete(id);
    }
    if (!isQuitting) {
      console.warn(`Backend engine exited with code ${code}; restarting in 2s...`);
      setTimeout(() => {
        if (!isQuitting) {
          startPythonBackend();
        }
      }, 2000);
    }
  });
}

function resolveBackendExecutableWithLog(): { command: string; prefixArgs: string[] } {
  const resolved = resolveBackendCommand();
  console.log(`[engine] Launching backend via: ${resolved.command} ${resolved.prefixArgs.join(" ")}`);
  return resolved;
}

function stopPythonBackend(): void {
  if (backendProcess && !backendProcess.killed) {
    try {
      backendProcess.stdin?.end();
    } catch {
      // Ignore
    }
    backendProcess.kill();
    backendProcess = null;
  }
}

function waitForBackendReady(timeoutMs = 15000): Promise<void> {
  if (backendReady) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve();
    }, timeoutMs);
    readyWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function quitApplication(): void {
  isQuitting = true;
  stopPythonBackend();
  if (appTray) {
    appTray.destroy();
    appTray = null;
  }
  app.quit();
}

function showAndFocusMainWindow(): void {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (IS_MAC) {
    app.focus({ steal: true });
  }
  mainWindow.focus();
}

function dispatchDeepLinkUrl(url: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingDeepLinkUrl = url;
    return;
  }
  if (mainWindow.webContents.isLoading()) {
    pendingDeepLinkUrl = url;
    return;
  }
  mainWindow.webContents.send("deep-link-url", url);
}

function dispatchMenuAction(action: string): void {
  showAndFocusMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once("did-finish-load", () => {
        mainWindow?.webContents.send("menu:action", action);
      });
    } else {
      mainWindow.webContents.send("menu:action", action);
    }
  }
}

function setupMacApplicationMenu(): void {
  if (!IS_MAC) return;

  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: "about", label: "About HyperDownload Manager" },
        { type: "separator" },
        {
          label: "Preferences...",
          accelerator: "CommandOrControl+,",
          click: () => dispatchMenuAction("open-settings"),
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide", label: "Hide HyperDownload Manager" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        {
          label: "Quit HyperDownload Manager",
          accelerator: "CommandOrControl+Q",
          click: () => quitApplication(),
        },
      ],
    },
    {
      label: "File",
      submenu: [
        {
          label: "Add New Download...",
          accelerator: "CommandOrControl+N",
          click: () => dispatchMenuAction("add-url"),
        },
        {
          label: "Extract Video / Audio...",
          accelerator: "CommandOrControl+Shift+N",
          click: () => dispatchMenuAction("extract-video"),
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
      ],
    },
    {
      label: "Downloads",
      submenu: [
        {
          label: "Resume All Downloads",
          accelerator: "CommandOrControl+Shift+R",
          click: () => {
            sendStdioBackendRequest("POST", "/api/downloads/resume-all").catch(() => {});
          },
        },
        {
          label: "Pause All Downloads",
          accelerator: "CommandOrControl+Shift+P",
          click: () => {
            sendStdioBackendRequest("POST", "/api/downloads/pause-all").catch(() => {});
          },
        },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        {
          label: "Show HyperDownload Manager",
          click: () => showAndFocusMainWindow(),
        },
        { type: "separator" },
        { role: "front" },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  // Configure macOS Dock quick actions menu and icon
  if (app.dock) {
    const dockMenu = Menu.buildFromTemplate([
      {
        label: "Add New Download...",
        click: () => dispatchMenuAction("add-url"),
      },
      {
        label: "Extract Video / Audio...",
        click: () => dispatchMenuAction("extract-video"),
      },
      { type: "separator" },
      {
        label: "Resume All Downloads",
        click: () => {
          sendStdioBackendRequest("POST", "/api/downloads/resume-all").catch(() => {});
        },
      },
      {
        label: "Pause All Downloads",
        click: () => {
          sendStdioBackendRequest("POST", "/api/downloads/pause-all").catch(() => {});
        },
      },
    ]);
    app.dock.setMenu(dockMenu);

    if (!app.isPackaged) {
      const dockIcon = nativeImage.createFromPath(getAppIconPath());
      if (!dockIcon.isEmpty()) {
        app.dock.setIcon(dockIcon);
      }
    }
  }
}

function createSystemTray(): void {
  if (appTray) return;

  const trayIcon = getTrayNativeImage();
  appTray = new Tray(trayIcon);
  appTray.setToolTip("HyperDownload Manager — Multi-Segment Engine");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open HyperDownload Manager",
      click: () => {
        showAndFocusMainWindow();
      },
    },
    {
      label: "Add New Download...",
      click: () => {
        dispatchMenuAction("add-url");
      },
    },
    {
      label: "Extract Video / Audio...",
      click: () => {
        dispatchMenuAction("extract-video");
      },
    },
    { type: "separator" },
    {
      label: "Resume All Downloads",
      click: () => {
        sendStdioBackendRequest("POST", "/api/downloads/resume-all").catch(() => {});
      },
    },
    {
      label: "Pause All Downloads",
      click: () => {
        sendStdioBackendRequest("POST", "/api/downloads/pause-all").catch(() => {});
      },
    },
    { type: "separator" },
    {
      label: "Quit HyperDownload Manager",
      click: () => quitApplication(),
    },
  ]);

  appTray.setContextMenu(contextMenu);

  // On macOS, clicking the menu bar icon natively opens the context menu;
  // on Windows/Linux, single/double click restores the main window.
  if (!IS_MAC) {
    appTray.on("click", () => {
      showAndFocusMainWindow();
    });

    appTray.on("double-click", () => {
      showAndFocusMainWindow();
    });
  }
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1340,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: "#090d16",
    title: "HyperDownload Manager",
    icon: getAppIconPath(),
    autoHideMenuBar: !IS_MAC,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: true,
    },
  });

  // Security: open external http(s) links in the user's default browser instead of spawning new Electron windows
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("did-finish-load", () => {
    if (pendingDeepLinkUrl) {
      const queuedUrl = pendingDeepLinkUrl;
      pendingDeepLinkUrl = null;
      mainWindow?.webContents.send("deep-link-url", queuedUrl);
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
      if (!hasShownTrayNotice && appTray) {
        hasShownTrayNotice = true;
        if (IS_WIN) {
          try {
            appTray.displayBalloon({
              iconType: "custom",
              icon: getTrayNativeImage(),
              title: "HyperDownload Manager is running in the background",
              content:
                "Click the tray icon anytime to reopen, or right-click to Quit.",
            });
          } catch {
            // Ignore balloon errors on unsupported shells
          }
        } else if (IS_MAC && Notification.isSupported()) {
          new Notification({
            title: "HyperDownload Manager is running in the background",
            body: "Click the Dock or menu bar icon to reopen, or press Cmd+Q to quit.",
          }).show();
        }
      }
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function registerSecureIpcHandlers(): void {
  ipcMain.handle("backend:get-config", () => {
    return {
      baseUrl: `http://${BACKEND_HOST}:${backendPort}`,
      wsUrl: `ws://${BACKEND_HOST}:${backendPort}/ws?token=${encodeURIComponent(
        BACKEND_TOKEN
      )}`,
      token: BACKEND_TOKEN,
    };
  });

  ipcMain.handle(
    "backend:request",
    async (
      _event,
      payload: { method?: string; path?: string; body?: unknown }
    ) => {
      const method = typeof payload?.method === "string" ? payload.method : "GET";
      const apiPath =
        typeof payload?.path === "string" ? payload.path : "/api/health";
      const res = await sendStdioBackendRequest(method, apiPath, payload?.body);
      if (res.status >= 400 || res.data?.ok === false) {
        throw new Error(
          typeof res.data?.error === "string"
            ? res.data.error
            : `Backend request failed (${res.status})`
        );
      }
      return res.data;
    }
  );

  ipcMain.handle("dialog:select-directory", async (_event, defaultPath?: unknown) => {
    if (!mainWindow) return null;
    const opts: Electron.OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
    };
    if (typeof defaultPath === "string" && defaultPath.trim().length > 0) {
      opts.defaultPath = defaultPath.trim();
    }
    const result = await dialog.showOpenDialog(mainWindow, opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle("shell:show-item-in-folder", (_event, fullPath: unknown) => {
    if (typeof fullPath !== "string" || !fullPath.trim()) {
      throw new Error("Invalid file path.");
    }
    const resolved = path.resolve(fullPath);
    shell.showItemInFolder(resolved);
    return true;
  });

  ipcMain.handle("shell:open-path", async (_event, fullPath: unknown) => {
    if (typeof fullPath !== "string" || !fullPath.trim()) {
      throw new Error("Invalid file path.");
    }
    const resolved = path.resolve(fullPath);
    const err = await shell.openPath(resolved);
    return err === "";
  });

  ipcMain.handle("clipboard:read-text", () => {
    return clipboard.readText() || "";
  });

  ipcMain.handle(
    "notification:show",
    (_event, payload: { title?: unknown; body?: unknown }) => {
      if (!payload || typeof payload !== "object") return false;
      const title =
        typeof payload.title === "string"
          ? payload.title.slice(0, 120)
          : "HyperDownload Manager";
      const body =
        typeof payload.body === "string" ? payload.body.slice(0, 260) : "";
      if (Notification.isSupported()) {
        const notifOpts: Electron.NotificationConstructorOptions = { title, body };
        if (!IS_MAC) {
          notifOpts.icon = getAppIconPath();
        }
        new Notification(notifOpts).show();
        return true;
      }
      return false;
    }
  );

  ipcMain.handle("window:focus", () => {
    showAndFocusMainWindow();
    return true;
  });

  ipcMain.handle("app:quit", () => {
    quitApplication();
  });
}

// Handle macOS open-url early (can fire before app.whenReady on cold launch)
app.on("open-url", (event, url) => {
  event.preventDefault();
  if (app.isReady()) {
    showAndFocusMainWindow();
  }
  dispatchDeepLinkUrl(url);
});

// Enforce single instance lock
const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    showAndFocusMainWindow();
    const urlArg = argv.find(
      (arg) =>
        arg.startsWith("http://") ||
        arg.startsWith("https://") ||
        arg.toLowerCase().startsWith("magnet:?")
    );
    if (urlArg) {
      dispatchDeepLinkUrl(urlArg);
    }
  });

  app.whenReady().then(async () => {
    if (IS_WIN) {
      app.setAppUserModelId("com.hyperdownload.manager");
    }
    if (app.isPackaged) {
      try {
        app.setAsDefaultProtocolClient("magnet");
      } catch {
        // Ignore protocol registration errors
      }
    }
    setupMacApplicationMenu();
    registerSecureIpcHandlers();
    startPythonBackend();
    await waitForBackendReady();
    createSystemTray();
    createMainWindow();

    const initialUrlArg = process.argv.find(
      (arg) =>
        arg.startsWith("http://") ||
        arg.startsWith("https://") ||
        arg.toLowerCase().startsWith("magnet:?")
    );
    if (initialUrlArg) {
      dispatchDeepLinkUrl(initialUrlArg);
    }

    app.on("activate", () => {
      showAndFocusMainWindow();
    });
  });
}

app.on("before-quit", () => {
  isQuitting = true;
  stopPythonBackend();
  if (appTray) {
    appTray.destroy();
    appTray = null;
  }
});

app.on("window-all-closed", () => {
  // Keep running in the System Tray / macOS Menu Bar unless explicitly quitting
  if (isQuitting) {
    stopPythonBackend();
    if (!IS_MAC) {
      app.quit();
    }
  }
});
