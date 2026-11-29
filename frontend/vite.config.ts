import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{
            name: 'three-vendor',
            test: /node_modules[\\/]three/,
            minSize: 100_000,
            maxSize: 350_000,
          }],
        },
      },
    },
  },
})
