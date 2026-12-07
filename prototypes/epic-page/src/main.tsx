// PROTOTYPE for #16: three epic page layouts, switchable via ?variant=A|B|C. Throwaway.
// The switcher is shown in the built file on purpose: the build *is* the prototype handed to the owner.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { initialNotes, type Note } from "./data";
import { variants } from "./variants";

function readVariant() {
  const v = new URLSearchParams(location.search).get("variant") ?? "A";
  return Math.max(0, variants.findIndex((x) => x.key === v));
}

function App() {
  const [i, setI] = useState(readVariant);
  const [notes, setNotes] = useState<Note[]>(initialNotes);
  const [dark, setDark] = useState(() => { try { return localStorage.getItem("proto-dark") === "1"; } catch { return false; } });
  useEffect(() => { document.body.style.background = dark ? "#0b1220" : ""; try { localStorage.setItem("proto-dark", dark ? "1" : "0"); } catch {} }, [dark]);
  const go = (d: number) => setI((cur) => {
    const n = (cur + d + variants.length) % variants.length;
    try { const u = new URL(location.href); u.searchParams.set("variant", variants[n].key); history.replaceState(null, "", u); } catch {}
    return n;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
      if (e.key === "d" || e.key === "D") setDark((d) => !d);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  const V = variants[i];
  return (
    <div className={dark ? "dark min-h-screen bg-slate-50" : "min-h-screen"}>
      <V.C notes={notes} add={(n) => setNotes((ns) => [...ns, n])} />
      <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full bg-black px-4 py-2 text-sm text-white shadow-2xl ring-2 ring-yellow-400">
        <span className="rounded bg-yellow-400 px-1.5 text-[10px] font-bold text-black">PROTOTYPE #16</span>
        <button onClick={() => go(-1)} className="px-1 text-lg">←</button>
        <span className="min-w-56 text-center font-medium">{V.key} ({V.name})</span>
        <button onClick={() => go(1)} className="px-1 text-lg">→</button>
        <button onClick={() => setDark(!dark)} className="ml-1 rounded-full border border-white/30 px-2 py-0.5 text-xs" title="Toggle dark mode (or press D)">{dark ? "☀ Light" : "☾ Dark"}</button>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
