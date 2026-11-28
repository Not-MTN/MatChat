/*
 * MatChat for Windows — main process.
 *
 * A real desktop application around the MatChat product: a persistent native
 * window (not a browser tab), system tray, native notifications, a download
 * manager with taskbar progress, auto-updates from the GitHub Releases feed,
 * single-instance + deep links, and hardened webPreferences. The renderer is
 * the same React product the web serves — one codebase, one behaviour, native
 * shell (the Discord/VS Code architecture).
 */
const { app, BrowserWindow, shell, Menu, Tray, dialog, ipcMain, session, Notification, nativeImage } = require("electron");
// The update system is optional capability: if the module is ever absent,
// the app must degrade to "no auto-update" — never to a dead window.
let autoUpdater = null;
try {
  ({ autoUpdater } = require("electron-updater"));
} catch (err) {
  console.error("[updater] electron-updater unavailable — auto-update disabled:", err?.message ?? err);
}
const path = require("path");
const fs = require("fs");

const APP_URL = "https://mat-chat-tau.vercel.app";
const SMOKE = process.argv.includes("--smoke-test");

// ── Link safety ──────────────────────────────────────────────────────────────
// The OS may only ever be asked to open web/mail links — a crafted page must
// not reach file://, smb: or custom protocol handlers through us.
function openExternalSafe(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || u.protocol === "mailto:") shell.openExternal(url);
  } catch {}
}

/** matchat://chat/<id> → the web route that shows that conversation. */
function deepLinkToWeb(link) {
  try {
    const u = new URL(link);
    if (u.protocol !== "matchat:") return null;
    if (u.host === "chat") {
      const id = u.pathname.replace(/^\/+|\/+$/g, "");
      return id ? `${APP_URL}/c/${encodeURIComponent(id)}` : null;
    }
    return null;
  } catch {
    return null;
  }
}

function handleDeepLinkArg(argv) {
  const link = argv.find((a) => typeof a === "string" && a.startsWith("matchat://"));
  if (!link) return;
  mainWindow?.webContents.send("deep-link", link);
  const target = deepLinkToWeb(link);
  if (target && mainWindow) mainWindow.loadURL(target).catch(() => {});
}
// A packaged Windows exe has no console — smoke results are also written to
// a file so CI can read them however the process ends.
if (SMOKE) {
  process.on("uncaughtException", (err) => {
    try { require("fs").writeFileSync("smoke-result.txt", `SMOKE-CRASH: ${err?.stack ?? err}`); } catch {}
    console.error(err);
    app.exit(9);
  });
}

let mainWindow = null;
let tray = null;
let quitting = false;

// ── Single instance + deep links (matchat://) ────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      handleDeepLinkArg(argv);
    }
  });
}

if (process.platform === "win32") {
  app.setAsDefaultProtocolClient("matchat");
}

// ── Window ───────────────────────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    show: false,
    backgroundColor: "#0b1220",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "..", "build", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: "deny" };
  });

  // The window only ever navigates within the app's own origin — everything
  // else is handed to the OS browser (file:// is not even that: the offline
  // fallback is loaded programmatically, never by navigation).
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(APP_URL)) {
      event.preventDefault();
      openExternalSafe(url);
    }
  });

  // Downloads: progress to the renderer + taskbar, save dialog on completion.
  session.defaultSession.on("will-download", (_event, item) => {
    const total = item.getTotalBytes();
    // Server-supplied filenames are untrusted: strip traversal + illegal
    // characters, land in Downloads/MatChat, and never overwrite an earlier
    // download ("report.pdf", "report (1).pdf", …).
    const name = path.basename(item.getFilename() || "download").replace(/[<>:"|?*\x00-\x1f]/g, "_") || "download";
    const dir = path.join(app.getPath("downloads"), "MatChat");
    fs.mkdirSync(dir, { recursive: true });
    let savePath = path.join(dir, name);
    if (fs.existsSync(savePath)) {
      const ext = path.extname(name);
      const stem = path.basename(name, ext);
      for (let i = 1; ; i++) {
        const candidate = path.join(dir, `${stem} (${i})${ext}`);
        if (!fs.existsSync(candidate)) { savePath = candidate; break; }
      }
    }
    item.setSavePath(savePath);
    if (mainWindow) {
      mainWindow.setProgressBar(0);
      item.on("updated", (_e, state) => {
        if (state === "progressing" && total > 0) {
          const pct = item.getReceivedBytes() / total;
          mainWindow.setProgressBar(pct);
          mainWindow.webContents.send("download-progress", { name, pct: Math.round(pct * 100) });
        }
      });
      item.once("done", (_e, state) => {
        mainWindow.setProgressBar(-1);
        mainWindow.webContents.send("download-done", { name, state, path: savePath });
        if (state === "completed") {
          dialog.showMessageBox(mainWindow, {
            type: "info",
            title: "Download complete",
            message: `${name} was saved to Downloads\\MatChat.`,
          });
        }
      });
    }
  });

  // Load the product; offline, show the packaged fallback instead of a blank error.
  mainWindow.loadURL(APP_URL).catch(() => {
    mainWindow.loadFile(path.join(__dirname, "..", "offline.html"));
  });
  mainWindow.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame) {
      console.error(`load failed (${code} ${desc}) for ${url}`);
      mainWindow.loadFile(path.join(__dirname, "..", "offline.html"));
    }
  });

  mainWindow.on("close", (e) => {
    if (!quitting && tray) {
      // Close-to-tray keeps the messenger reachable, like the desktop apps do.
      e.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on("closed", () => { mainWindow = null; });
}

// ── Tray ────────────────────────────────────────────────────────────────────
function createTray() {
  const iconPath = path.join(__dirname, "..", "build", "icon.png");
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 }));
    tray.setToolTip("MatChat");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open MatChat", click: () => { mainWindow?.show(); mainWindow?.focus(); } },
      { label: "Check for updates", click: () => autoUpdater?.checkForUpdates()?.catch(() => {}) },
      { type: "separator" },
      { label: "Quit", click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on("double-click", () => { mainWindow?.show(); mainWindow?.focus(); });
  } catch (e) {
    console.error("tray unavailable", e);
  }
}

// ── App menu (Edit/View/Window roles — shortcuts behave like a native app) ───
function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
    {
      label: "Help",
      submenu: [
        {
          label: "Check for updates",
          click: () => autoUpdater?.checkForUpdates()?.catch(() => {}),
        },
        {
          label: "About MatChat",
          click: () => dialog.showMessageBox({
            type: "info",
            title: "About MatChat",
            message: `MatChat for Windows\nVersion ${app.getVersion()}\n\nMessages, music, and games — right on your desktop.`,
          }),
        },
      ],
    },
  ]));
}

// ── Auto-update (feed: GitHub Releases — latest.yml) ─────────────────────────
if (autoUpdater) {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("update-available", (info) => {
    dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "Update available",
      message: `MatChat ${info.version} is available.`,
      detail: info.releaseNotes ? String(info.releaseNotes).replace(/<[^>]+>/g, "").slice(0, 500) : "",
      buttons: ["Update now", "Later"],
    }).then(({ response }) => {
      if (response === 0) autoUpdater.downloadUpdate().catch(() => {});
    });
  });
  autoUpdater.on("update-not-available", () => {
    if (global.updateCheckInteractive) {
      global.updateCheckInteractive = false;
      dialog.showMessageBox(mainWindow, {
        type: "info",
        title: "MatChat",
        message: "You're on the latest version.",
      });
    }
  });
  autoUpdater.on("update-downloaded", (info) => {
    dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "Ready to install",
      message: `MatChat ${info.version} was downloaded and verified.`,
      detail: "MatChat will restart to finish the update. Your data is untouched.",
      buttons: ["Restart now", "Install when I quit"],
    }).then(({ response }) => {
      if (response === 0) {
        quitting = true;
        autoUpdater.quitAndInstall();
      }
    });
  });
  autoUpdater.on("error", (err) => console.error("updater error", err?.message ?? err));
}

// ── IPC surface for the renderer (small on purpose) ──────────────────────────
ipcMain.handle("app-version", () => app.getVersion());
ipcMain.handle("check-updates", () => {
  if (!autoUpdater) return false;
  global.updateCheckInteractive = true;
  autoUpdater.checkForUpdates().catch(() => {});
  return true;
});

// ── Lifecycle ───────────────────────────────────────────────────────────────
if (!gotLock) {
  // nothing — quitting already
} else {
  app.whenReady().then(() => {
    installMenu();
    createWindow();
    createTray();
    // Cold-start deep link: the app was launched BY a matchat:// URL.
    handleDeepLinkArg(process.argv);
    if (!SMOKE) {
      // Silent background check: prompts only when a real update exists.
      setTimeout(() => autoUpdater?.checkForUpdates()?.catch(() => {}), 10_000);
    }

    if (SMOKE) {
      // Headless smoke: the app must create its window, load a real screen,
      // AND ship its update system — a package that lost electron-updater is
      // a broken release even if the window renders. The verdict is written
      // to smoke-result.txt (packaged exes have no console).
      const record = (line) => { try { fs.writeFileSync("smoke-result.txt", line); } catch {} };
      if (!autoUpdater) {
        console.error("SMOKE-FAIL: electron-updater is missing from the app package");
        record("SMOKE-FAIL: electron-updater is missing from the app package");
        quitting = true;
        app.exit(1);
        return;
      }
      const succeed = () => {
        console.log("SMOKE-OK");
        record("SMOKE-OK");
        quitting = true;
        app.exit(0);
      };
      mainWindow.webContents.once("did-finish-load", succeed);
      setTimeout(() => {
        console.error("SMOKE-TIMEOUT");
        record("SMOKE-TIMEOUT");
        quitting = true;
        app.exit(1);
      }, 45_000);
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else { mainWindow?.show(); mainWindow?.focus(); }
    });
  });

  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => {
    // Stay in the tray on Windows; quit only explicitly.
    if (process.platform !== "darwin" && quitting) app.quit();
  });
}
