// Runs in an Electron utilityProcess, the same kind of process the embedded API
// will live in, and exercises every native dependency the API relies on.
import type { CheckResult, SelfCheckReport } from './checks'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const dataDir = process.env.AUDORIA_DATA_DIR ?? ''
if (!dataDir) {
  throw new Error('AUDORIA_DATA_DIR is not set')
}
mkdirSync(dataDir, { recursive: true })

/**
 * Binary-shipping packages report paths inside app.asar, which a child process
 * cannot execute; electron-builder puts the real file in app.asar.unpacked.
 */
function unpackedPath(p: string): string {
  return p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
}

async function check(name: string, run: () => Promise<string> | string): Promise<CheckResult> {
  const started = performance.now()
  try {
    const detail = await run()
    return { name, ok: true, ms: Math.round(performance.now() - started), detail }
  }
  catch (error) {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    return { name, ok: false, ms: Math.round(performance.now() - started), detail }
  }
}

function runTool(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', reject)
    proc.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(stderr.trim() || `${bin} exited with ${code}`)))
  })
}

// ── A minimal ONNX model (z = x + y over float[3]), encoded by hand so the
// check needs no model file or download. ──

function varint(n: number): number[] {
  const out: number[] = []
  while (n > 0x7F) {
    out.push((n & 0x7F) | 0x80)
    n >>>= 7
  }
  out.push(n)
  return out
}
function field(no: number, bytes: number[]): number[] {
  return [...varint((no << 3) | 2), ...varint(bytes.length), ...bytes]
}
function fieldInt(no: number, n: number): number[] {
  return [...varint(no << 3), ...varint(n)]
}
function str(s: string): number[] {
  return [...Buffer.from(s, 'utf8')]
}
function valueInfo(name: string): number[] {
  const shape = field(2, field(1, fieldInt(1, 3)))
  const type = field(1, [...fieldInt(1, 1), ...shape])
  return [...field(1, str(name)), ...field(2, type)]
}
function addModel(): Uint8Array {
  const node = [...field(1, str('x')), ...field(1, str('y')), ...field(2, str('z')), ...field(4, str('Add'))]
  const graph = [
    ...field(1, node),
    ...field(2, str('add')),
    ...field(11, valueInfo('x')),
    ...field(11, valueInfo('y')),
    ...field(12, valueInfo('z')),
  ]
  const opset = [...field(1, []), ...fieldInt(2, 13)]
  return Uint8Array.from([...fieldInt(1, 8), ...field(7, graph), ...field(8, opset)])
}

// Each check runs on its own so one broken dependency doesn't hide the others.
const checks: Array<[string, () => Promise<string>]> = [
  ['better-sqlite3', async () => {
    const { default: Database } = await import('better-sqlite3')
    const file = path.join(dataDir, 'selfcheck.sqlite')
    rmSync(file, { force: true })
    const db = new Database(file)
    db.pragma('journal_mode = WAL')
    db.exec('create table t (id integer primary key, title text)')
    db.prepare('insert into t (title) values (?)').run('ハロー')
    const row = db.prepare('select title, sqlite_version() as v from t').get() as { title: string, v: string }
    db.close()
    return `wrote and read back "${row.title}" (SQLite ${row.v})`
  }],
  ['sharp', async () => {
    const { default: sharp } = await import('sharp')
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ff5500' } }).png().toBuffer()
    const { data, info } = await sharp(png).resize(16, 16).webp().toBuffer({ resolveWithObject: true })
    return `64x64 PNG -> ${info.width}x${info.height} WebP, ${data.length} bytes (libvips ${sharp.versions.vips})`
  }],
  ['onnxruntime-node', async () => {
    // Cover masks are off in desktop v1, so the package leaves onnxruntime out
    // (see electron-builder.yml). The API loads it lazily; what matters then is
    // that a missing module fails this one call and nothing else.
    let ort: typeof import('onnxruntime-node')
    try {
      ort = await import('onnxruntime-node')
    }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
        return `excluded from this build: the lazy import failed cleanly with ${code}`
      }
      throw error
    }
    const session = await ort.InferenceSession.create(addModel())
    const x = new ort.Tensor('float32', Float32Array.from([1, 2, 3]), [3])
    const y = new ort.Tensor('float32', Float32Array.from([10, 20, 30]), [3])
    const out = await session.run({ x, y })
    const z = [...(out.z.data as Float32Array)]
    if (z.join(',') !== '11,22,33') {
      throw new Error(`unexpected output ${z.join(',')}`)
    }
    return `Add([1,2,3], [10,20,30]) = [${z.join(', ')}]`
  }],
  ['ffmpeg / ffprobe', async () => {
    const { default: ffmpegPath } = await import('ffmpeg-static') as unknown as { default: string | null }
    const { path: ffprobePath } = await import('ffprobe-static') as unknown as { path: string }
    if (!ffmpegPath) {
      throw new Error('ffmpeg-static has no binary for this platform')
    }
    const ffmpeg = unpackedPath(ffmpegPath)
    const ffprobe = unpackedPath(ffprobePath)
    const out = path.join(dataDir, 'selfcheck.m4a')
    await runTool(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5', '-c:a', 'aac', out])
    const probe = JSON.parse(await runTool(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', out])) as {
      format: { duration: string }
      streams: Array<{ codec_name: string, sample_rate: string }>
    }
    const stream = probe.streams[0]
    return `encoded 1.5 s sine -> ${stream.codec_name} ${stream.sample_rate} Hz, probed ${Number(probe.format.duration).toFixed(2)} s\nffmpeg: ${ffmpeg}\nffprobe: ${ffprobe}`
  }],
]

async function main(): Promise<void> {
  const results: CheckResult[] = []
  for (const [name, run] of checks) {
    results.push(await check(name, run))
  }

  const report: Omit<SelfCheckReport, 'packaged'> = {
    electron: process.versions.electron ?? '?',
    node: process.versions.node,
    abi: process.versions.modules,
    platform: `${process.platform}-${process.arch}`,
    results,
  }
  process.parentPort.postMessage(report)
}

void main()
