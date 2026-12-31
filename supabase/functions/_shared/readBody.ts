// Shared request-body cap for Edge Functions.
// Content-Length is checked first. The body is then read as text and rejected
// once it passes 64 KB, before any JSON.parse.

export const MAX_BODY_BYTES = 64 * 1024

export async function readBodyText(req: Request): Promise<{ ok: true, text: string } | { ok: false }> {
  const declared = req.headers.get('content-length')
  if (declared !== null && declared !== '') {
    const length = Number(declared)
    if (!Number.isFinite(length) || length > MAX_BODY_BYTES) return { ok: false }
  }

  if (!req.body) return { ok: true, text: '' }

  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      try { await reader.cancel() } catch { /* the rest of the body is discarded */ }
      return { ok: false }
    }
    chunks.push(value)
  }

  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, text: new TextDecoder().decode(bytes) }
}
