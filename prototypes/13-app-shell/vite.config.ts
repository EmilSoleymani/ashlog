// THROWAWAY prototype for #13. Builds to one self-contained HTML file.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({ plugins: [react(), tailwindcss(), viteSingleFile()] })
