// Builds build/icon.ico, the Windows app and installer icon, from the web
// app's 512px icon (web/public, generated from audoria.svg). Run it again after
// the web icons change: node scripts/make-icon.mjs
//
// An .ico holds one image per size; Windows picks the closest one for the
// taskbar, title bar, Start menu and Explorer. Each image is stored as PNG,
// which every Windows since Vista reads.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// sharp is a runtime dependency of the packaged app, installed in ./app.
const sharp = createRequire(path.join(root, 'app/package.json'))('sharp')

const source = path.resolve(root, '../../web/public/icon-512x512.png')
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]

const images = await Promise.all(sizes.map(size => sharp(source).resize(size, size).png().toBuffer()))

const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0) // reserved
header.writeUInt16LE(1, 2) // type: icon
header.writeUInt16LE(images.length, 4)

const entries = []
let offset = header.length + 16 * images.length
for (const [index, image] of images.entries()) {
  const size = sizes[index]
  const entry = Buffer.alloc(16)
  entry.writeUInt8(size === 256 ? 0 : size, 0) // width; 0 means 256
  entry.writeUInt8(size === 256 ? 0 : size, 1) // height
  entry.writeUInt8(0, 2) // no palette
  entry.writeUInt8(0, 3) // reserved
  entry.writeUInt16LE(1, 4) // colour planes
  entry.writeUInt16LE(32, 6) // bits per pixel
  entry.writeUInt32LE(image.length, 8)
  entry.writeUInt32LE(offset, 12)
  entries.push(entry)
  offset += image.length
}

mkdirSync(path.join(root, 'build'), { recursive: true })
const out = path.join(root, 'build/icon.ico')
writeFileSync(out, Buffer.concat([header, ...entries, ...images]))
console.log(`wrote ${path.relative(root, out)} (${sizes.join(', ')} px)`)
