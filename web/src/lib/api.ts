import { APP, OPEN_APP, bridge } from '@/lib/utils'

export type Api = (path: string, body?: unknown, raw?: boolean) => Promise<any>   // JSON from welcome.py; each caller reads its own fields

// The page's calls to the app. The app window has no server: pywebview's bridge (lib/utils.ts) calls
// workspace/app.py's Api.call with the same paths. PDFs travel base64-encoded.
const base64 = (b: Blob) => new Promise<string>((ok, fail) => {
  const r = new FileReader()
  r.onload = () => ok(String(r.result).split(',', 2)[1])
  r.onerror = () => fail(r.error)
  r.readAsDataURL(b)
})

export const api: Api = async (path, body, raw = false) => {
  if (APP) {
    const [p, q] = path.split('?')
    const j = await (await bridge()).call(p, new URLSearchParams(q).get('name') ?? '', raw ? await base64(body as Blob) : body ?? null)
    if (j?.error) throw new Error(j.error)
    return j
  }
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Setup': '1', ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/pdf' : 'application/json' }) },
    body: body === undefined ? undefined : raw ? (body as Blob) : JSON.stringify(body),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error ?? (r.status === 403 ? `This page's session ended. ${OPEN_APP}` : `Statement Visualizer stopped answering (${r.status}): was its window closed? ${OPEN_APP}`))
  return j
}
