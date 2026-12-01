import type { SelfCheckReport } from './checks'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { app, BrowserWindow, utilityProcess } from 'electron'

// `--selfcheck-exit` runs the checks without a window, for scripted runs: the
// exit code is 0 only when every check passed.
const exitAfterCheck = process.argv.includes('--selfcheck-exit')

const htmlEscapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
function escapeHtml(s: string): string {
  return s.replaceAll(/[&<>"]/g, c => htmlEscapes[c])
}

function page(body: string): string {
  const html = `<!doctype html><meta charset="utf-8"><title>Audoria self-check</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; margin: 24px; background: #161618; color: #eee; }
  table { border-collapse: collapse; width: 100%; }
  td, th { text-align: left; vertical-align: top; padding: 6px 10px; border-bottom: 1px solid #333; }
  pre { margin: 0; white-space: pre-wrap; font-size: 12px; color: #bbb; }
  .ok { color: #6c6; } .fail { color: #f66; }
  .ms { font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>${body}`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

function render(report: SelfCheckReport, logFile: string): string {
  const rows = report.results.map(r => `<tr>
    <td class="${r.ok ? 'ok' : 'fail'}">${r.ok ? 'PASS' : 'FAIL'}</td>
    <td>${escapeHtml(r.name)}</td>
    <td class="ms">${r.ms} ms</td>
    <td><pre>${escapeHtml(r.detail)}</pre></td></tr>`).join('')
  return page(`<h2>Native dependency self-check</h2>
<p>Electron ${report.electron} · Node ${report.node} · ABI ${report.abi} · ${report.platform} · ${report.packaged ? 'packaged' : 'dev'}</p>
<table>${rows}</table><p>Log: ${escapeHtml(logFile)}</p>`)
}

async function runSelfCheck(): Promise<SelfCheckReport> {
  const dataDir = path.join(app.getPath('userData'), 'selfcheck')
  // The main process is bundled to CommonJS, where __dirname is app/dist.
  // eslint-disable-next-line unicorn/prefer-module
  const child = utilityProcess.fork(path.join(__dirname, 'selfcheck.cjs'), [], {
    env: { ...process.env, AUDORIA_DATA_DIR: dataDir },
    stdio: 'inherit',
    serviceName: 'Audoria self-check',
  })
  return new Promise((resolve, reject) => {
    child.once('message', (report: Omit<SelfCheckReport, 'packaged'>) => {
      resolve({ ...report, packaged: app.isPackaged })
      child.kill()
    })
    child.once('exit', code => reject(new Error(`self-check process exited with ${code} before reporting`)))
  })
}

async function start(): Promise<void> {
  const win = exitAfterCheck
    ? null
    : new BrowserWindow({ width: 1000, height: 640, backgroundColor: '#161618' })
  await win?.loadURL(page('<p>Running checks…</p>'))

  const logDir = app.getPath('logs')
  mkdirSync(logDir, { recursive: true })
  const logFile = path.join(logDir, 'selfcheck.log')

  let report: SelfCheckReport
  try {
    report = await runSelfCheck()
  }
  catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
    appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`)
    console.error(message)
    if (exitAfterCheck) {
      app.exit(2)
      return
    }
    await win?.loadURL(page(`<pre class="fail">${escapeHtml(message)}</pre>`))
    return
  }

  const allOk = report.results.every(r => r.ok)
  const text = JSON.stringify({ at: new Date().toISOString(), allOk, ...report }, null, 2)
  writeFileSync(logFile, `${text}\n`)
  process.stdout.write(`${text}\n`)

  if (exitAfterCheck) {
    app.exit(allOk ? 0 : 1)
    return
  }
  await win?.loadURL(render(report, logFile))
}

app.whenReady().then(start, (error) => {
  console.error(error)
  app.exit(3)
})

app.on('window-all-closed', () => app.quit())
