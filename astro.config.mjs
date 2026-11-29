import 'dotenv/config';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import node from '@astrojs/node';

export default defineConfig({
  output: 'server',
  adapter: node({
    mode: 'standalone',
    // Tope del cuerpo de cualquier petición. Sin él, el adaptador acepta hasta 1 GiB y lo
    // carga entero en memoria: un PUT anónimo de cientos de MB a una ruta pública tumbaba la
    // máquina de 256 MB. 1 MiB cubre de sobra el mayor cuerpo legítimo (el chat, que además
    // envía solo texto y tiene su propio tope de caracteres).
    bodySizeLimit: 1024 * 1024,
  }),
  integrations: [react()],
  // Content Security Policy (solo en build/preview; Astro la desactiva en `astro dev`).
  // Astro añade hashes para sus scripts y estilos, así que un script inyectado (p. ej. en
  // HTML generado por la IA) no se ejecuta, y connect-src/img-src impiden exfiltrar
  // datos a otros dominios. Los atributos style renderizados en el servidor quedan
  // bloqueados: no los uses en SSR (React los aplica vía CSSOM tras hidratar, eso sí vale).
  security: {
    // Astro 6 ignora X-Forwarded-Proto/Host tras el proxy TLS de Fly.io salvo
    // que los dominios estén declarados aquí; sin esto `url.origin` cae a
    // `http://localhost:8080` y `checkOrigin` responde 403 a POST sin body
    // (p. ej. "Generar ahora", DELETE o el formulario de logout).
    allowedDomains: [
      { protocol: 'https', hostname: 'v-void.com' },
      { protocol: 'https', hostname: 'www.v-void.com' },
      { protocol: 'https', hostname: 'german-tutor.fly.dev' },
      { protocol: 'http', hostname: 'localhost' },
      { protocol: 'http', hostname: '127.0.0.1' },
    ],
    csp: {
      directives: [
        "default-src 'self'",
        // Fotos de perfil de Google, GitHub y Auth0/Gravatar en la cabecera.
        "img-src 'self' data: https://*.googleusercontent.com https://s.gravatar.com https://avatars.githubusercontent.com https://cdn.auth0.com",
        "media-src 'self'",
        "connect-src 'self'",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        // Permite la redirección 302 tras POST /auth/logout hacia /v2/logout de Auth0.
        "form-action 'self' https://*.auth0.com",
      ],
    },
  },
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
    build: {
      // Evita que Vite incruste subconjuntos pequeños de .woff2 como data: URIs
      // (bloqueados por la CSP estricta `font-src 'self'`).
      assetsInlineLimit: (filePath) => (filePath.endsWith('.woff2') ? false : undefined),
    },
    server: {
      // Permite tunnels efímeros (ngrok, cloudflared) en desarrollo. Astro
      // solo aplica esto con `astro dev`, nunca en el build de producción.
      allowedHosts: true,
    },
  },
});