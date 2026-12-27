// 将页面里的大耳朵图图矢量头像编译为 Finder 和 Dock 用的各档图标。
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.argv[2];
app.setPath('userData', path.dirname(out));
app.dock.hide();
app.whenReady().then(async () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const art = html.match(/<svg[^>]*class="art"[^>]*>([\s\S]*?)<\/svg>/)[1];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="90 -55 340 340">
    <defs>
      <linearGradient id="peach" x2="0" y2="1">
        <stop stop-color="#ffcc77"/><stop offset="1" stop-color="#ff714d"/>
      </linearGradient>
      <clipPath id="tile"><rect x="122" y="-23" width="276" height="276" rx="63"/></clipPath>
    </defs>
    <style>.decor,.shadow,.sleepy-eyes,.happy-eyes,.smile{display:none}.rim{stroke:white;stroke-width:12;fill:white}</style>
    <g clip-path="url(#tile)">
      <rect x="122" y="-23" width="276" height="276" fill="url(#peach)"/>
      <g transform="translate(24 0) scale(.91)">${art}</g>
      <use href="#spark" transform="translate(173 43) scale(.8)" fill="white"/>
      <use href="#spark" transform="translate(355 61) scale(.54)" fill="white"/>
    </g>
  </svg>`;
  const win = new BrowserWindow({show:false,webPreferences:{sandbox:true}});
  await win.loadURL('about:blank');
  const url = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  const png = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = '${url}';
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1024;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return canvas.toDataURL();
  })()`);
  const icon = require('electron').nativeImage.createFromDataURL(png);
  for (const size of [16,32,128,256,512]) {
    for (const scale of [1,2]) {
      const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png';
      fs.writeFileSync(path.join(out,name), icon.resize({width:size*scale, quality:'best'}).toPNG());
    }
  }
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
