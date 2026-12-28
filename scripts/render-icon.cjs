// Rasterize scripts/flux-icon.svg -> build/icon.png using Electron's renderer
// (we have no SVG CLI installed). Run: npx electron scripts/render-icon.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const SVG = fs.readFileSync(path.join(__dirname, 'flux-icon.svg'), 'utf8')
const OUT = path.join(__dirname, '..', 'build', 'icon.png')

app.disableHardwareAcceleration()

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    transparent: true,
    frame: false,
    backgroundColor: '#00000000'
  })

  const html = `<!doctype html><html><head><meta charset="utf-8">
    <style>html,body{margin:0;padding:0;width:1024px;height:1024px;background:transparent;overflow:hidden}
    svg{display:block}</style></head><body>${SVG}</body></html>`

  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  await new Promise((r) => setTimeout(r, 700))
  const img = await win.webContents.capturePage()
  fs.writeFileSync(OUT, img.toPNG())
  console.log('wrote', OUT, img.getSize())
  app.quit()
})
