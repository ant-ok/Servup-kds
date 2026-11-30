// Paprika KDS for Windows: one full-screen window with the KDS page from the
// server. The shell remembers the server, keeps the display awake, starts with
// Windows, and lets you change the server with Ctrl+Shift+S (or by holding ⚙ on screen).
const { app, BrowserWindow, powerSaveBlocker, globalShortcut, ipcMain, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const cfgPath = () => path.join(app.getPath('userData'), 'config.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgPath(), 'utf8')); } catch { return {}; } };
const writeCfg = (c) => fs.writeFileSync(cfgPath(), JSON.stringify(c));

let win;
function openLauncher() { win.loadFile(path.join(__dirname, 'launcher.html')); }
function openScreen(server) { win.loadURL(`${server}/kds/?app=windows`); }

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); // alert sounds without a click
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    fullscreen: true, kiosk: !process.argv.includes('--windowed'), autoHideMenuBar: true, backgroundColor: '#0A0D12',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  win.webContents.setUserAgent(`${win.webContents.getUserAgent()} PaprikaKDS/windows`);
  powerSaveBlocker.start('prevent-display-sleep');
  app.setLoginItemSettings({ openAtLogin: true });
  const { server } = readCfg();
  if (server) openScreen(server); else openLauncher();
  globalShortcut.register('CommandOrControl+Shift+S', openLauncher);
  globalShortcut.register('CommandOrControl+Shift+Q', () => app.quit());
  win.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (code === -3 || !isMainFrame) return; // ERR_ABORTED: superseded by another navigation (the page reloads itself)
    if (url && !url.startsWith('file:')) win.loadFile(path.join(__dirname, 'launcher.html'), { query: { error: `${desc} (${code})` } });
  });
});
ipcMain.handle('kds:save-server', (e, value) => {
  const [server, code] = String(value).split('#code='); // the code is used once, the server is kept
  writeCfg({ ...readCfg(), server });
  win.loadURL(`${server}/kds/?app=windows${code ? `#code=${code}` : ''}`);
});
ipcMain.handle('kds:get-server', () => readCfg().server ?? '');
ipcMain.handle('kds:change-server', () => openLauncher());
app.on('window-all-closed', () => app.quit());
