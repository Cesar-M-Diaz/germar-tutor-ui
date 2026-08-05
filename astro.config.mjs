import 'dotenv/config';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import node from '@astrojs/node';

export default defineConfig({
  output: 'server',
  adapter: node({
    mode: 'standalone',
  }),
  integrations: [react()],
  // Desactiva la barra/overlay de Astro en el navegador. Sólo afecta a
  // `astro dev` (no al build de producción) y mantiene HMR intacto.
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss()],
    // El build de Vite también optimiza deps (Vite >= 5.1) y pisaría la caché
    // de un `astro dev` corriendo en paralelo, mezclando builds dev/prod de
    // React (jsxDEV ausente, react-dom dev con NODE_ENV=production). Astro
    // fija NODE_ENV=development en dev y production en build: caché separada
    // por modo, el dev cache queda intacto al construir.
    cacheDir:
      process.env.NODE_ENV === 'production'
        ? 'node_modules/.vite-build'
        : 'node_modules/.vite',
    server: {
      // Permite tunnels efímeros (ngrok, cloudflared) en desarrollo. Astro
      // solo aplica esto con `astro dev`, nunca en el build de producción.
      allowedHosts: true,
    },
  },
});