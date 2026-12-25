// Served as /projects/biwa-ride/service-worker.js (cloudflare/site/_redirects).
// The Biwa ride app is off the site, but phones that opened it keep an offline
// copy. This replaces its service worker, clears that copy and removes itself.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
	event.waitUntil((async () => {
		for (const name of await caches.keys()) {
			if (name.startsWith('biwa-ride-')) await caches.delete(name);
		}
		const pages = await self.clients.matchAll({ type: 'window' });
		await Promise.allSettled(pages.map((page) => page.navigate('/projects')));
		await self.registration.unregister();
	})());
});
