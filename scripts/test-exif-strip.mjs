// Prove the existing upload resize drops EXIF, including GPS.
// resizeImage re-encodes through canvas; this test does not add a new pipeline.
//
//   node scripts/test-exif-strip.mjs
//
// Needs a Chromium binary because the resize runs in the browser APIs the
// upload pages already use (createImageBitmap, canvas).

import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { extname, join } from 'node:path'

const root = process.cwd()
const photosPage = readFileSync('src/pages/Photos.jsx', 'utf8')
const uploadPage = readFileSync('src/pages/PhotoUpload.jsx', 'utf8')
if (!/resizeImage\(/.test(photosPage) || !/resizeImage\(/.test(uploadPage)) {
  console.error('FAIL  both upload pages must call resizeImage')
  process.exit(1)
}
console.log('PASS  Photos and PhotoUpload both call resizeImage')

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/local/bin/google-chrome',
  ].filter(Boolean)
  return candidates.find((path) => existsSync(path))
}

function exifApp1WithGps() {
  // Little-endian TIFF. IFD0 has one entry: GPSInfo pointer at 26.
  // GPS IFD has GPSLatitudeRef = N and GPSLatitude = 1/1, 2/1, 3/1.
  const tiff = Buffer.alloc(80)
  tiff.write('II', 0)
  tiff.writeUInt16LE(42, 2)
  tiff.writeUInt32LE(8, 4)
  tiff.writeUInt16LE(1, 8) // IFD0 count
  tiff.writeUInt16LE(0x8825, 10) // GPSInfo tag
  tiff.writeUInt16LE(4, 12) // LONG
  tiff.writeUInt32LE(1, 14)
  tiff.writeUInt32LE(26, 18) // offset of GPS IFD
  tiff.writeUInt32LE(0, 22)
  tiff.writeUInt16LE(2, 26) // GPS IFD count
  tiff.writeUInt16LE(1, 28) // GPSLatitudeRef
  tiff.writeUInt16LE(2, 30)
  tiff.writeUInt32LE(2, 32)
  tiff.write('N\0', 36)
  tiff.writeUInt16LE(2, 40) // GPSLatitude
  tiff.writeUInt16LE(5, 42) // RATIONAL
  tiff.writeUInt32LE(3, 44)
  tiff.writeUInt32LE(56, 48)
  tiff.writeUInt32LE(0, 52)
  tiff.writeUInt32LE(1, 56); tiff.writeUInt32LE(1, 60)
  tiff.writeUInt32LE(2, 64); tiff.writeUInt32LE(1, 68)
  tiff.writeUInt32LE(3, 72); tiff.writeUInt32LE(1, 76)

  const payload = Buffer.concat([Buffer.from('Exif\0\0'), tiff])
  const app1 = Buffer.alloc(4 + payload.length)
  app1[0] = 0xff
  app1[1] = 0xe1
  app1.writeUInt16BE(payload.length + 2, 2)
  payload.copy(app1, 4)
  return app1
}

function hasExifOrGps(buf) {
  const text = buf.toString('latin1')
  return text.includes('Exif') || text.includes('GPS')
}

const chrome = chromePath()
if (!chrome) {
  console.error('FAIL  no Chromium binary found for the canvas resize')
  process.exit(1)
}

const page = `<!doctype html>
<meta charset="utf-8">
<title>pending</title>
<script type="module">
  import { resizeImage } from '/src/utils/imageResize.js'
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 8
    canvas.height = 8
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#c40'
    ctx.fillRect(0, 0, 8, 8)
    const plain = new Uint8Array(await (await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('encode failed')), 'image/jpeg', 0.9)
    })).arrayBuffer())
    const app1 = Uint8Array.from(atob('${exifApp1WithGps().toString('base64')}'), (c) => c.charCodeAt(0))
    const raw = new Uint8Array(2 + app1.length + plain.length - 2)
    raw.set(plain.subarray(0, 2), 0)
    raw.set(app1, 2)
    raw.set(plain.subarray(2), 2 + app1.length)
    const file = new File([raw], 'gps.jpg', { type: 'image/jpeg' })
    const inputHasExif = new TextDecoder('latin1').decode(raw).includes('Exif')
    const out = await resizeImage(file, 1200, 0.85)
    const bytes = new Uint8Array(await out.arrayBuffer())
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    const wide = document.createElement('canvas')
    wide.width = 1600
    wide.height = 400
    wide.getContext('2d').fillRect(0, 0, 1600, 400)
    const wideBlob = await new Promise((resolve, reject) => wide.toBlob((b) => b ? resolve(b) : reject(new Error('wide encode failed')), 'image/jpeg', 0.9))
    const resizedWide = await resizeImage(new File([wideBlob], 'wide.jpg', { type: 'image/jpeg' }), 1200, 0.85)
    const wideBitmap = await createImageBitmap(resizedWide)
    const resizedWidth = wideBitmap.width
    const resizedHeight = wideBitmap.height
    wideBitmap.close?.()
    let corruptRejected = false
    try {
      await resizeImage(new File([new Uint8Array([1, 2, 3, 4])], 'bad.jpg', { type: 'image/jpeg' }), 1200, 0.85)
    } catch {
      corruptRejected = true
    }
    await fetch('/exif-result', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        inputHasExif,
        output: btoa(binary),
        outputType: out.type,
        resizedWidth,
        resizedHeight,
        corruptRejected,
      }),
    })
  } catch (error) {
    await fetch('/exif-result', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: String(error && error.message ? error.message : error) }),
    })
  }
</script>`

const types = { '.js': 'text/javascript', '.html': 'text/html' }
let resolveResult
const resultPromise = new Promise((resolve) => { resolveResult = resolve })
const server = createServer((req, res) => {
  if (req.url === '/exif-test.html') {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(page)
    return
  }
  if (req.method === 'POST' && req.url === '/exif-result') {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      res.writeHead(204)
      res.end()
      resolveResult(Buffer.concat(chunks).toString('utf8'))
    })
    return
  }
  const path = join(root, decodeURIComponent(req.url.split('?')[0]))
  if (!path.startsWith(root) || !existsSync(path)) {
    res.writeHead(404)
    res.end('missing')
    return
  }
  res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' })
  res.end(readFileSync(path))
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()

const chromeProc = spawn(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  `http://127.0.0.1:${port}/exif-test.html`,
])
let chromeErr = ''
chromeProc.stderr.on('data', (chunk) => { chromeErr += chunk })

let timeoutId
const encoded = await Promise.race([
  resultPromise,
  new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(chromeErr || 'resizeImage did not finish')), 30000)
  }),
]).catch((error) => {
  chromeProc.kill()
  server.close()
  console.error('FAIL  resizeImage did not finish')
  console.error(error.message)
  process.exit(1)
})

clearTimeout(timeoutId)
chromeProc.kill()
server.close()

let parsed
try { parsed = JSON.parse(encoded) } catch { parsed = null }
if (parsed?.error || !parsed?.output) {
  console.error('FAIL  resizeImage did not produce output')
  console.error(parsed?.error || encoded)
  process.exit(1)
}
if (!parsed.inputHasExif) {
  console.error('FAIL  fixture JPEG does not contain EXIF')
  process.exit(1)
}
console.log('PASS  fixture JPEG contains EXIF and GPS bytes')
const output = Buffer.from(parsed.output, 'base64')
if (output[0] !== 0xff || output[1] !== 0xd8) {
  console.error('FAIL  output is not a JPEG')
  process.exit(1)
}
console.log('PASS  resized output is a JPEG')
if (hasExifOrGps(output)) {
  console.error('FAIL  resized output still contains EXIF or GPS bytes')
  process.exit(1)
}
console.log('PASS  resized output contains no EXIF or GPS bytes')
if (parsed.outputType !== 'image/jpeg') {
  console.error('FAIL  resize output type is not image/jpeg')
  process.exit(1)
}
console.log('PASS  resize output type is image/jpeg')
if (parsed.resizedWidth !== 1200 || parsed.resizedHeight !== 300) {
  console.error(`FAIL  1600x400 image was not limited to 1200px, got ${parsed.resizedWidth}x${parsed.resizedHeight}`)
  process.exit(1)
}
console.log('PASS  longest edge is limited to 1200px')
if (!parsed.corruptRejected) {
  console.error('FAIL  corrupt image was not rejected')
  process.exit(1)
}
console.log('PASS  corrupt image is rejected')
