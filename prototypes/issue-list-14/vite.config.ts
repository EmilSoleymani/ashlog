import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// PROTOTYPE for #14. `pnpm build` makes one self-contained dist/index.html.
export default defineConfig({ plugins: [react(), tailwindcss(), viteSingleFile()] })
