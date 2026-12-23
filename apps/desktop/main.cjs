// Multi-Agent Studio standalone app (Electron main). A thin host: it starts the broker on a bundled Node runtime, gives the
// UI a session without any link, and supplies native services (folder picker, system browser). The broker and the React UI
// are the same as the browser MVP. See docs/distribution/STANDALONE_ARCHITECTURE.md (sections 2, 3 and 7).
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, screen } = require('electron');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

const packaged = app.isPackaged;
// A build carries its edition in package.json. A test build (scripts/build-test-app.mjs) also has its own Windows identity,
// and its own folder gives it its own data and single-instance lock, so it runs beside an installed MADS.
const { madsEdition, madsTest, productName } = require('./package.json');
const free = madsEdition === 'free';
if (free) process.env.MADS_EDITION = 'free';
const res = packaged ? process.resourcesPath : path.resolve(__dirname, '..', '..');
// Everything stays in the MADS folder beside the program, never in AppData (rule in home.cjs).
// Unpackaged runs use this repo's .studio-data, like the browser MVP.
const { madsHome, makePrivate } = require(path.join(res, packaged ? 'broker' : '', 'apps', 'broker', 'src', 'home.cjs'));
const home = packaged ? madsHome(res) : { root: res, data: path.join(res, '.studio-data'), backups: null, temp: null };
if (!home) {
  dialog.showErrorBox('MADS', `MADS must be installed in a folder named "app" inside your MADS folder (for example D:\\MADS\\app), outside AppData. It is in:\n${path.dirname(res)}\n\nRun the MADS installer again. Nothing was changed.`);
  app.exit(1); return;
}
// Temporary files go to <MADS>\temp from the first step on, never the system temporary folder in AppData: this
// process's (the permission check included), the engine's and the agents' it starts.
if (home.temp) {
  fs.mkdirSync(home.temp, { recursive: true });
  app.setPath('temp', home.temp);
  process.env.TEMP = process.env.TMP = home.temp;
}
// The whole MADS folder (program, data, backups) belongs to this Windows account, checked before anything is written.
if (packaged) {
  try { makePrivate(home.root, [home.app, home.data, home.backups, home.temp]); }
  catch (e) {
    dialog.showErrorBox('MADS', `MADS could not make its folders private to your Windows account, so it did not open your data.\n\n${e.message}\n\nFolder: ${home.root}`);
    app.exit(1); return;
  }
}
app.setPath('userData', home.data);
app.setPath('sessionData', home.data);
app.setPath('crashDumps', path.join(home.data, 'Crashpad'));
app.setPath('logs', path.join(home.data, 'logs'));
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId(madsTest ? `dev.multiagentstudio.${madsEdition}test` : free ? 'dev.multiagentstudio.free' : 'dev.multiagentstudio.app');
let background = process.argv.includes("--mads-background");
const stopBackground = process.argv.includes('--mads-stop-background');
if (!app.requestSingleInstanceLock({ background, stopBackground }) || stopBackground) { app.quit(); return; }

// Packaged: the pinned Node runtime, broker source and built UI ship in resources/. Dev: this repo and the system Node.
const nodeExe = packaged ? path.join(res, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node') : (process.env.STUDIO_NODE || 'node');
const brokerMain = packaged ? path.join(res, 'broker', 'apps', 'broker', 'src', 'main.ts') : path.join(res, 'apps', 'broker', 'src', 'main.ts');
const webDist = packaged ? path.join(res, 'web') : path.join(res, 'apps', 'web', 'dist');
const dataDir = home.data;
const logFile = path.join(dataDir, 'app.log');
const log = (m) => { try { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); } catch { /* best effort */ } };

const recoveryDir = home.backups;
const launchSecret = randomBytes(32).toString('hex');   // memory only; sent to the broker over IPC
let broker = null, port = 0, win = null, quitting = false;

function startBroker(extra = {}) {
  return new Promise((resolve, reject) => {
    // The broker gets the OS basics plus its data folder; agents get a further scrubbed environment from the broker.
    const env = { ...process.env, STUDIO_DATA_DIR: dataDir, STUDIO_WEB_DIST: webDist, STUDIO_APP_VERSION: app.getVersion() };
    delete process.env.STUDIO_TEAM_SETUP; // offer a staged team change to this broker launch only
    delete env.STUDIO_RESTORE_LATEST; delete env.STUDIO_IMPORT_FROM; delete env.STUDIO_NEW_PROFILE;   // the last two: older builds
    Object.assign(env, extra);
    if (packaged) env.STUDIO_RECOVERY_DIR = recoveryDir;
    else delete env.STUDIO_RECOVERY_DIR;
    for (const k of Object.keys(env)) if (/_API_KEY$|^ELECTRON_|^STUDIO_PORT$/i.test(k)) delete env[k];
    broker = spawn(nodeExe, ['--disable-warning=ExperimentalWarning', brokerMain, '--host=app'],
      { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true, env, cwd: dataDir });
    broker.stdout.on('data', d => log(`broker: ${String(d).trim()}`));
    broker.stderr.on('data', d => log(`broker err: ${String(d).trim()}`));
    broker.on('error', e => reject(new Error(`The Studio's engine could not start (${e.message}).`)));
    broker.on('message', m => {
      if (m?.type === 'profile-error') reject(Object.assign(new Error(m.message), { profile: true, canRestore: !!m.canRestore }));
      if (m?.type === 'ready') { port = m.port; log(`broker ready on ${port}`); resolve(port); }
    });
    const child = broker;
    broker.on('exit', (code) => {
      log(`broker exited (${code})`); if (broker === child) broker = null;
      if (!port) reject(new Error(`The Studio's engine stopped while starting (code ${code}). See ${logFile}.`));
      else if (!quitting) { if (!background) dialog.showErrorBox('MADS', `The engine stopped unexpectedly (code ${code}). The app will close; open it again to continue. Details: ${logFile}`); app.quit(); }
    });
    broker.send({ type: 'init', launchSecret });
    setTimeout(() => { if (!port) reject(new Error('The Studio\'s engine did not start within 5 minutes.')); }, 300_000);   // a first backup of a large profile takes time
  });
}

const origin = () => `http://127.0.0.1:${port}`;
const isHttps = (u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };

// Only an owner action (tray, normal relaunch or notification click) calls this.
function revealWindow() {
  if(quitting)return;
  background=false;
  if(!win || win.isDestroyed()){if(port)createWindow();return}
  if(win.isMinimized())win.restore();
  if(!win.isVisible())win.show();
  win.focus();
}
let tray;
function setupTray(){
  if(tray)return;
  try{
    tray=new Tray(path.join(__dirname,'build','icon-256.png'));
    tray.setToolTip('MADS · Click to open');
    tray.on('click',revealWindow);
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'Open MADS',click:revealWindow},
      {label:'Quit MADS…',click:async()=>{
        const {response}=await dialog.showMessageBox({type:'question',buttons:['Keep running','Quit MADS'],defaultId:0,cancelId:0,
          message:'Quit MADS?',detail:'Active work will stop and scheduled tasks will not run while MADS is closed.'});
        if(response===1)app.quit();
      }}
    ]));
  }catch{log('Tray unavailable. Open MADS again to restore the window.')}
}
// The window draws its own title bar (the page's .titlebar): Windows and Linux keep the system's minimize, maximize and
// close buttons over its right end; macOS keeps its traffic lights. Installed builds have no developer tools.
const mac = process.platform === 'darwin', BAR_H = 44;   // matches --titlebar-h in titlebar.css
// The one MADS menu: the title bar's menu button opens it; on macOS it is also the menu bar. Shortcuts: keys() below.
const editItems = [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }];
const menuItems = () => [
  { label: 'Edit', submenu: editItems },
  { type: 'separator' },
  { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win?.webContents.reload() },
  { type: 'separator' },
  { label: 'Actual size', role: 'resetZoom' }, { label: 'Zoom in', role: 'zoomIn' }, { label: 'Zoom out', role: 'zoomOut' },
  { type: 'separator' },
  { label: 'Open the log folder', click: () => shell.openPath(dataDir) },
  ...(recoveryDir ? [{ label: 'Open the backup folder', click: () => shell.openPath(recoveryDir) }] : []),
  ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }]),
  { type: 'separator' },
  { label: 'Quit MADS', role: 'quit' },
];
// Without a menu bar (Windows, Linux) the shortcuts it gave are handled here: reload and zoom.
function keys(e, i) {
  if (mac || i.type !== 'keyDown' || !i.control || i.alt || i.meta) return;
  const wc = win?.webContents, k = i.key.toLowerCase();
  if (!wc) return;
  if (k === 'r' && !i.shift) wc.reload();
  else if (k === '0') wc.setZoomLevel(0);
  else if (k === '=' || k === '+') wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 3));
  else if (k === '-' || k === '_') wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -3));
  else return;
  e.preventDefault();
}
function createWindow() {
  // Opens at 1920x1080, smaller where the screen's work area is.
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.max(900, Math.min(1920, area.width)), height: Math.max(600, Math.min(1080, area.height)), minWidth: 900, minHeight: 600, title: madsTest ? productName : 'MADS', backgroundColor: '#171b22', show: false, icon: path.join(__dirname, 'build', 'icon-256.png'),
    titleBarStyle: 'hidden',
    ...(mac ? { trafficLightPosition: { x: 12, y: 15 } } : { titleBarOverlay: { color: '#171b22', symbolColor: '#e6e9ee', height: BAR_H } }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged },
  });
  win.webContents.on('before-input-event', keys);
  // Text fields and selections get the usual right-click commands (Electron has no default context menu).
  win.webContents.on('context-menu', (_e, p) => {
    const items = p.isEditable ? editItems : p.selectionText ? [{ role: 'copy' }, { role: 'selectAll' }] : null;
    if (items) Menu.buildFromTemplate(items).popup({ window: created });
  });
  const created=win;
  win.once('closed',()=>{if(win===created)win=null});
  win.once('ready-to-show', () => {
    if(created.isDestroyed() || quitting)return;
    created.show();
    // A first show can inherit SW_HIDE from a background launch on Windows.
    if(!created.isVisible())created.show();
    created.focus();
  });
  // Only the broker's own pages load in the window; https links (and provider sign-ins) go to the system browser.
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin() + '/')) { e.preventDefault(); if (isHttps(url)) void shell.openExternal(url); } });
  // The window's own errors (a request that never reached the engine, a script error) go to app.log, which needs no engine.
  // The same line repeated within a minute is logged once.
  const seen = new Map();
  win.webContents.on('console-message', (d) => {
    if (d.level !== 'error') return;
    const msg = String(d.message).slice(0, 2000); const now = Date.now();
    if (now - (seen.get(msg) ?? 0) < 60_000) return; seen.set(msg, now); if (seen.size > 200) seen.clear();
    log(`ui error: ${msg}${d.sourceId && !msg.startsWith('[MADS]') ? ` (${d.sourceId}:${d.lineNumber})` : ''}`);
  });
  win.webContents.on('render-process-gone', (_e, d) => log(`ui: window process gone (${d.reason}, code ${d.exitCode})`));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log(`ui: page failed to load (${code} ${desc}) ${url}`));
  win.webContents.on('unresponsive', () => log('ui: window not responding'));
  win.webContents.on('responsive', () => log('ui: window responding again'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (isHttps(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL(origin() + '/');
}

// The preload bridge (window.studioHost). Each call checks that it comes from the broker's page.
const fromStudio = (e) => { try { return new URL(e.senderFrame.url).origin === origin(); } catch { return false; } };
const fromWindow = (e) => fromStudio(e) && !!win && e.senderFrame === win.webContents.mainFrame;   // the title bar is in the top frame
ipcMain.handle('studio:menu', (e, at) => {
  if (!fromWindow(e)) throw new Error('refused');
  const x = Math.round(Number(at?.x)), y = Math.round(Number(at?.y));
  return new Promise(done => Menu.buildFromTemplate(menuItems()).popup({ window: win, ...(Number.isFinite(x) && Number.isFinite(y) ? { x, y } : {}), callback: () => done() }));
});
// The page tells the window its title bar colors when the theme changes, so the system buttons match.
ipcMain.handle('studio:title-bar', (e, c) => {
  if (!fromWindow(e)) throw new Error('refused');
  const hex = /^#[0-9a-f]{6}$/i;
  if (mac || !hex.test(String(c?.color)) || !hex.test(String(c?.symbol))) return;
  win.setTitleBarOverlay({ color: c.color, symbolColor: c.symbol, height: BAR_H });
});
ipcMain.handle('studio:reveal',e=>{if(!fromStudio(e))throw new Error('refused');revealWindow()});
ipcMain.handle('studio:new-session', async (e) => {
  if (!fromStudio(e)) throw new Error('refused');
  const r = await fetch(`${origin()}/api/launch`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-launch-secret': launchSecret }, body: '{}' });
  if (!r.ok) throw new Error(`launch refused (${r.status})`);
  const { url } = await r.json();
  return { token: new URL(url).hash.replace(/^#t=/, '') };
});
ipcMain.handle('studio:choose-folder', async (e, opts) => {
  if (!fromStudio(e)) throw new Error('refused');
  const r = await dialog.showOpenDialog(win, { title: String(opts?.title ?? 'Choose a folder'), properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0] ?? null;
});
ipcMain.handle('studio:provider-login', async (e, id) => {
  if (!fromStudio(e) || e.senderFrame !== win?.webContents.mainFrame || typeof id !== 'string') throw new Error('refused');
  if (process.platform !== 'win32') return 'unsupported';
  return require('./provider-login.cjs').login(id,nodeExe,process.env,spawn,async ([exe,...args])=>{
    const {response}=await dialog.showMessageBox(win,{
      type:'question',title:'Agent sign-in',message:'Open this installed program for sign-in?',
      detail:[exe,...args].join('\n')+'\n\nContinue only if you recognize this installation.',
      buttons:['Cancel','Open'],defaultId:0,cancelId:0
    });
    return response===1;
  });
});
ipcMain.handle('studio:open-external', async (e, url) => {
  if (!fromStudio(e) || !isHttps(url)) throw new Error('only https links open in the browser');
  await shell.openExternal(url);
});

async function stopBroker() {
  if (!broker) return;
  const b = broker;
  try { b.send({ type: 'shutdown' }); } catch { /* channel already gone */ }
  await new Promise(r => { const t = setTimeout(r, 8000); b.once('exit', () => { clearTimeout(t); r(); }); });
  if (b.exitCode === null) {
    // Last resort: end the broker and its agent children (Windows has no process groups).
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(b.pid), '/T', '/F'], { windowsHide: true });
    else try { b.kill('SIGKILL'); } catch { /* gone */ }
  }
}

// A profile problem is explained in plain words; restoring a backup is offered only when it would help.
async function launch(extra) {
  try { await startBroker(extra); if (background) log("background ready"); else createWindow(); return; }
  catch (e) {
    log(`start failed: ${e.message}`);
    if (background) { quitting = true; await stopBroker(); app.quit(); return; }
    if (e.profile) {
      const buttons = [...(e.canRestore ? ['Restore latest backup'] : []), 'Open backup folder', 'Quit'];
      const { response } = await dialog.showMessageBox({ type: 'warning', title: 'MADS', message: 'MADS did not open your data', detail: e.message, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
      const retry = { 'Restore latest backup': { STUDIO_RESTORE_LATEST: '1' } }[buttons[response]];
      if (retry) { port = 0; return launch(retry); }
      if (buttons[response] === 'Open backup folder') await shell.openPath(recoveryDir);
    } else dialog.showErrorBox('MADS could not start', `${e.message}\n\nDetails: ${logFile}`);
  }
  quitting = true; await stopBroker(); app.quit();
}

app.on('second-instance', (_event, argv, _cwd, data) => {
  // A background verification launch must never activate an existing window.
  if (data?.stopBackground || argv.includes('--mads-stop-background')) {
    if (background && !win && !quitting) app.quit();
    return;
  }
  if (data?.background || argv.includes('--mads-background')) return;
  revealWindow();
});
app.on('before-quit', (e) => { if (quitting || !broker) return; e.preventDefault(); quitting = true; void stopBroker().then(() => app.quit()); });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  // Windows and Linux: no menu bar (the title bar's menu button). macOS needs one for its Edit shortcuts.
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { label: 'View', submenu: menuItems() }]) : null);
  log(`app ${app.getVersion()} starting; node ${nodeExe}; data ${dataDir}`);
  await launch();
  if(port&&!quitting)setupTray();
});
