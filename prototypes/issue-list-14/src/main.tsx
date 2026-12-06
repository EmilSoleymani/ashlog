// PROTOTYPE (#14): three ways to find, create and edit issues, switchable via ?variant=A|B|C
// and the floating bottom bar (or ← →). Fake in-memory data; reload resets.
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { StateLog } from './bits'
import { VariantA, nameA } from './VariantA'
import { VariantB, nameB } from './VariantB'
import { VariantC, nameC } from './VariantC'

const variants = { A: [VariantA, nameA], B: [VariantB, nameB], C: [VariantC, nameC] } as const
type V = keyof typeof variants
const keys = Object.keys(variants) as V[]

function readVariant(): V {
  const v = new URLSearchParams(location.search).get('variant')?.toUpperCase()
  return keys.includes(v as V) ? (v as V) : 'A'
}

function App() {
  const [v, setV] = useState<V>(readVariant)
  const go = (d: number) => {
    const next = keys[(keys.indexOf(v) + d + keys.length) % keys.length]
    setV(next)
    try {
      const u = new URL(location.href)
      u.searchParams.set('variant', next)
      history.replaceState(null, '', u)
    } catch {}
  }
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]')) return
      if (e.key === 'ArrowLeft') go(-1)
      if (e.key === 'ArrowRight') go(1)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  const [C, name] = variants[v]
  return (
    <>
      <C />
      <StateLog />
      <div className="fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-1 rounded-full bg-white px-2 py-1 text-sm font-semibold text-black shadow-2xl ring-4 ring-fuchsia-500">
        <button onClick={() => go(-1)} className="rounded-full px-2 hover:bg-zinc-200">
          ←
        </button>
        <span className="px-2">
          PROTOTYPE {v} ({name})
        </span>
        <button onClick={() => go(1)} className="rounded-full px-2 hover:bg-zinc-200">
          →
        </button>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
