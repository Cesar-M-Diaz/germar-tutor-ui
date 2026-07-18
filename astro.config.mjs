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
  vite: {
    plugins: [tailwindcss()],
    server: {
      // Permite tunnels efímeros (ngrok, cloudflared) en desarrollo. Astro
      // solo aplica esto con `astro dev`, nunca en el build de producción.
      allowedHosts: true,
    },
  },
});