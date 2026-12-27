/* Buchiron Agenda — Service Worker.
   - Guarda o app e as bibliotecas para abrir rápido e funcionar sem internet.
   - NUNCA guarda chamadas de dados (Supabase, /api): dados de contas ficam só no aparelho da própria pessoa (localStorage do app). */
const VERSAO = 'bch-sw-v1';
const CACHE_APP = VERSAO + '-app';
const CACHE_LIBS = VERSAO + '-libs';
const APP = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon-180.png'];
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/react/18.2.0/umd/react.production.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.2.0/umd/react-dom.production.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js',
];
const HOSTS_LIBS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const app = await caches.open(CACHE_APP);
    await Promise.all(APP.map((u) => app.add(u).catch(() => {})));
    const libs = await caches.open(CACHE_LIBS);
    await Promise.all(LIBS.map((u) => fetch(u, { mode: 'no-cors' }).then((r) => libs.put(u, r)).catch(() => {})));
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter((n) => !n.startsWith(VERSAO)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

function comTempo(promessa, ms) {
  return new Promise((ok, falha) => { const t = setTimeout(() => falha(new Error('tempo')), ms); promessa.then((r) => { clearTimeout(t); ok(r); }, (er) => { clearTimeout(t); falha(er); }); });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('supabase.co') || url.hostname.endsWith('supabase.in') || url.pathname.startsWith('/api/')) return; // dados: sempre direto na rede

  // Página: rede primeiro (sempre pega a versão nova), cai para a guardada se a rede demorar ou falhar
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE_APP);
      try {
        const r = await comTempo(fetch(req), 3500);
        if (r && r.ok) cache.put('/index.html', r.clone());
        return r;
      } catch (err) {
        const guardada = (await cache.match('/index.html')) || (await cache.match('/'));
        if (guardada) return guardada;
        return fetch(req);
      }
    })());
    return;
  }

  // Bibliotecas e fontes (endereços com versão fixa): do cache, e preenche se faltar
  if (HOSTS_LIBS.includes(url.hostname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE_LIBS);
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const r = await fetch(req);
        if (r && (r.ok || r.type === 'opaque')) cache.put(req, r.clone());
        return r;
      } catch (err) { return hit || Response.error(); }
    })());
    return;
  }

  // Ícones, manifest, imagens do próprio site: cache primeiro e atualiza por trás
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE_APP);
      const hit = await cache.match(req);
      const rede = fetch(req).then((r) => { if (r && r.ok) cache.put(req, r.clone()); return r; }).catch(() => null);
      return hit || (await rede) || Response.error();
    })());
  }
});
