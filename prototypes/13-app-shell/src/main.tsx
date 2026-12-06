// THROWAWAY prototype for #13 (app shell and navigation).
// Three shells around the same fake pages, switchable via ?variant= and the floating bar (or ← →).
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { Overlays, useShell } from './shared'
import * as A from './VariantA'
import * as B from './VariantB'
import * as C from './VariantC'

const variants = { A: { C: A.VariantA, name: A.name }, B: { C: B.VariantB, name: B.name }, C: { C: C.VariantC, name: C.name } }
type Key = keyof typeof variants
const keys = Object.keys(variants) as Key[]

function readVariant(): Key {
  const v = new URLSearchParams(location.search).get('variant')?.toUpperCase()
  return (keys as string[]).includes(v ?? '') ? (v as Key) : 'A'
}

function App() {
  const s = useShell()
  const [v, setV] = useState<Key>(readVariant)
  const cycle = (d: number) => setV((cur) => keys[(keys.indexOf(cur) + d + keys.length) % keys.length])
  useEffect(() => {
    try {
      const u = new URL(location.href)
      u.searchParams.set('variant', v)
      history.replaceState(null, '', u)
    } catch { /* sandboxed preview */ }
  }, [v])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || s.overlay) return
      if (e.key === 'ArrowLeft') cycle(-1)
      if (e.key === 'ArrowRight') cycle(1)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })
  const V = variants[v].C
  return (
    <>
      <V s={s} />
      <Overlays s={s} />
      <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1 rounded-full bg-fuchsia-600 px-2 py-1 text-sm text-white shadow-2xl ring-2 ring-white">
        <button onClick={() => cycle(-1)} className="rounded-full px-2 py-0.5 hover:bg-white/20">←</button>
        <span className="px-2 font-medium">Prototype {v} · {variants[v].name}</span>
        <button onClick={() => cycle(1)} className="rounded-full px-2 py-0.5 hover:bg-white/20">→</button>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
