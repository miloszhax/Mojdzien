// Mój dzień na komputer.
// Okno pokazuje mojdzien-xi.vercel.app (zawsze najnowsza wersja, profile z PIN-em).
// Bez internetu otwiera wbudowaną kopię (offline.html), która zapisuje wpisy tylko na tym komputerze.
const { app, BrowserWindow, shell, Menu } = require("electron");
const path = require("path");

const ONLINE_URL = "https://mojdzien-xi.vercel.app";
const OFFLINE_FILE = path.join(__dirname, "offline.html");

function isOwn(url) {
  return url.startsWith(ONLINE_URL) || url.startsWith("file:");
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 380,
    minHeight: 500,
    title: "Mój dzień",
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: "#1e3fae",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });

  // Linki do innych stron (np. „Sprawdź, gdzie obejrzeć”) otwieraj w zwykłej przeglądarce.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!isOwn(url)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  let offline = false;
  win.webContents.on("did-fail-load", (_e, code, _desc, url, isMain) => {
    if (!isMain || offline || code === -3) return; // -3 = przerwane, np. przekierowanie
    if (url.startsWith(ONLINE_URL)) {
      offline = true;
      win.loadFile(OFFLINE_FILE);
    }
  });

  win.loadURL(ONLINE_URL);
}

const single = app.requestSingleInstanceLock();
if (!single) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [w] = BrowserWindow.getAllWindows();
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
