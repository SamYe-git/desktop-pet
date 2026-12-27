// Electron 主进程只负责窗口和本地文件，训练算法还是网页里的 app.js。
const { app, BrowserWindow, protocol, ipcMain, screen, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

const {pet, tracks} = require('../config.json');
app.setName(pet.name);
// 沿用旧版存储路径和协议，让升级后的桌面版能继续读取打卡记录。
app.setPath('userData', path.join(app.getPath('appData'), 'XiaodongPet'));
protocol.registerSchemesAsPrivileged([{
  scheme: 'xiaodong', privileges: { standard: true, secure: true, supportFetchAPI: true }
}]);

// 给网页一个固定地址，让 fetch 和 localStorage 正常工作。只提供明确列出的文件。
const files = new Map([
  ['/index.html', 'text/html'], ['/app.js', 'text/javascript'],
  ['/config.json', 'application/json'], ['/style.css', 'text/css'],
  ['/desktop/pet.css', 'text/css']
]);
for (const {file} of tracks) files.set('/' + encodeURIComponent(file), 'video/mp4');
const page = 'xiaodong://pet/index.html';
let win;
let mini = true;
const positions = new Map();

function bounds() {
  const area = (win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()).workArea;
  const width = Math.min(area.width, mini ? 332 : 960);
  const height = Math.min(area.height, mini ? 302 : 810);
  const last = positions.get(mini);
  const right = area.x + area.width - width;
  const bottom = area.y + area.height - height;
  return {
    width, height,
    x: Math.round(Math.max(area.x, Math.min(right, last?.x ?? (mini ? right - 28 : (right + area.x) / 2)))),
    y: Math.round(Math.max(area.y, Math.min(bottom, last?.y ?? (mini ? bottom - 22 : (bottom + area.y) / 2))))
  };
}

function switchView() {
  // 只调窗口尺寸，不刷新页面。这样不会打断当前音乐和倒计时。
  positions.set(mini, win.getBounds());
  mini = !mini;
  win.setAlwaysOnTop(mini, 'floating');
  win.setBounds(bounds());
  win.webContents.send('pet:view', mini);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => win?.focus());
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    protocol.handle('xiaodong', async request => {
      const url = new URL(request.url);
      const type = files.get(url.pathname);
      if (url.host !== 'pet' || !type) return new Response(null, { status: 404 });
      const bytes = await fs.readFile(path.join(__dirname, '..', decodeURIComponent(url.pathname)));
      return new Response(bytes, { headers: { 'Content-Type': type + '; charset=utf-8' } });
    });
    win = new BrowserWindow({
      ...bounds(), show: false, transparent: true, frame: false, hasShadow: false,
      resizable: false, fullscreenable: false, backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'), sandbox: true,
        contextIsolation: true, nodeIntegration: false, backgroundThrottling: false
      }
    });
    win.setAlwaysOnTop(true, 'floating');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    ipcMain.on('pet:action', (event, action) => {
      if (event.sender !== win.webContents || event.senderFrame?.url !== page) return;
      if (action === 'toggle') switchView();
      if (action === 'quit') app.quit();
      if (action === 'ready') win.show();
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: pet.name, submenu: [
        { label: '切换桌宠和完整窗口', accelerator: 'CmdOrCtrl+Shift+P', click: switchView },
        { role: 'hide' }, { role: 'quit', label: '退出' + pet.name }
      ] },
      { role: 'editMenu' }
    ]));
    win.loadURL(page);
  });
}
