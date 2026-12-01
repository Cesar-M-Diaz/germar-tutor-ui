import 'dotenv/config';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import node from '@astrojs/node';

export default defineConfig({
  output: 'server',
  adapter: node({
    mode: 'standalone',
    // Cap on the body of any request. Without it, the adapter accepts up to 1 GiB and loads the
    // whole thing into memory: an anonymous PUT of hundreds of MB to a public route took down the
    // 256 MB machine. 1 MiB is more than enough for the largest legitimate body (the chat, which
    // also sends only text and has its own character cap).
    bodySizeLimit: 1024 * 1024,
  }),
  integrations: [react()],
  // Content Security Policy (build/preview only; Astro turns it off in `astro dev`).
  // Astro adds hashes for its scripts and styles, so an injected script (e.g. in HTML generated
  // by the AI) does not run, and connect-src/img-src prevent exfiltrating data to other domains.
  // Server-rendered style attributes are blocked: do not use them in SSR (React applies them via
  // CSSOM after hydration, which is fine).
  security: {
    // Astro 6 ignores X-Forwarded-Proto/Host behind Fly.io's TLS proxy unless the domains are
    // declared here; without this, `url.origin` falls back to `http://localhost:8080` and
    // `checkOrigin` answers 403 to POST requests without a body (e.g. "Generar ahora", DELETE or
    // the logout form).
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
        // Profile photos from Google, GitHub and Auth0/Gravatar in the header.
        "img-src 'self' data: https://*.googleusercontent.com https://s.gravatar.com https://avatars.githubusercontent.com https://cdn.auth0.com",
        "media-src 'self'",
        "connect-src 'self'",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        // Allows the 302 redirect after POST /auth/logout to Auth0's /v2/logout.
        "form-action 'self' https://*.auth0.com",
      ],
    },
  },
  // Disables Astro's dev toolbar/overlay in the browser. It only affects
  // `astro dev` (not the production build) and keeps HMR intact.
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss()],
    // The Vite build also pre-bundles deps (Vite >= 5.1) and would overwrite the cache of an
    // `astro dev` running in parallel, mixing dev/prod React builds (jsxDEV missing, react-dom
    // dev with NODE_ENV=production). Astro sets NODE_ENV=development in dev and production in
    // build: separate cache per mode, so the dev cache stays intact when building.
    cacheDir:
      process.env.NODE_ENV === 'production'
        ? 'node_modules/.vite-build'
        : 'node_modules/.vite',
    build: {
      // Keeps Vite from inlining small .woff2 subsets as data: URIs (blocked by the
      // strict `font-src 'self'` CSP).
      assetsInlineLimit: (filePath) => (filePath.endsWith('.woff2') ? false : undefined),
    },
    server: {
      // Allows ephemeral tunnels (ngrok, cloudflared) in development. Astro
      // only applies this with `astro dev`, never in the production build.
      allowedHosts: true,
    },
  },
});