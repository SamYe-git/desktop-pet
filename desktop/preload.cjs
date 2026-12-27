// 这段只在桌面版运行。网页拿不到文件系统和 Node 权限。
const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement;
  const tools = document.createElement('div');
  tools.id = 'pet-tools';
  const toggle = document.createElement('button');
  toggle.id = 'pet-toggle';
  const quit = document.createElement('button');
  quit.id = 'pet-quit';
  quit.textContent = '×';
  quit.title = '退出大耳朵图图';
  quit.setAttribute('aria-label', quit.title);
  tools.append(toggle, quit);
  document.body.append(tools);
  function setView(mini) {
    if (mini) document.querySelector('dialog[open]')?.close();
    root.className = mini ? 'mini' : 'panel';
    toggle.textContent = mini ? '展开' : '收起为桌宠';
    toggle.title = mini ? '展开训练面板，调节音量或查看打卡' : '回到透明桌宠';
  }
  setView(true);
  toggle.onclick = () => ipcRenderer.send('pet:action', 'toggle');
  quit.onclick = () => ipcRenderer.send('pet:action', 'quit');
  ipcRenderer.on('pet:view', (_, mini) => setView(mini));
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = '/desktop/pet.css';
  css.onload = () => ipcRenderer.send('pet:action', 'ready');
  document.head.append(css);
});
