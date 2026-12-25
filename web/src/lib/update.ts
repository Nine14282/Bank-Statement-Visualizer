import { useEffect, useSyncExternalStore } from 'react'
import { api } from '@/lib/api'
import { HOSTED } from '@/lib/utils'

// Updates of the app itself (workspace/self_update.py): one state for the top bar, Settings and the question.
// on: look by itself at every start; ask: never answered yet; failed: why the last install didn't work; page: the release
// on GitHub.
export type Update = {
  state: 'idle' | 'checking' | 'downloading' | 'current' | 'ready' | 'manual' | 'error'
  on: boolean; ask: boolean; current: string; latest: string; message: string; failed: string; page: string
}
type Shown = { update: Update | null; installing: boolean; problem: string }   // problem: a call that didn't go through

let shown: Shown = { update: null, installing: false, problem: '' }
let asked = false
let timer = 0
const listeners = new Set<() => void>()
const show = (s: Partial<Shown>) => { shown = { ...shown, ...s }; for (const l of listeners) l() }

export const busy = (u: Update) => u.state === 'checking' || u.state === 'downloading'

const call = async (path: string, body: object = {}) => {
  clearTimeout(timer)
  try {
    const update: Update = await api(path, body)
    show({ update, problem: '' })
    if (busy(update)) timer = window.setTimeout(call, 1000, '/api/update')
  } catch (e) { show({ problem: (e as Error).message }) }
}

export const checkForUpdate = () => call('/api/update/check')
export const setAutoUpdate = (on: boolean) => call('/api/update/auto', { on })
// The app closes, installs the update and opens again.
export const installUpdate = async () => {
  if (shown.installing) return
  show({ installing: true, problem: '' })
  try { await api('/api/update/install', {}) }
  catch (e) { show({ installing: false, problem: (e as Error).message }) }
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export function useUpdate() {
  useEffect(() => {
    if (!HOSTED || asked) return   // a page opened from disk can't update anything
    asked = true
    call('/api/update')
  }, [])
  return useSyncExternalStore(subscribe, () => shown)
}
