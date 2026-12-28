/**
 * CommonJS startup shim for cPanel / Phusion Passenger Node.js hosting.
 * Select `app.cjs` (or `server.js` on newer Node 20/22 Passenger builds) as
 * the Application Startup File in cPanel > Setup Node.js App.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'production';

import('./server.js').catch((err) => {
  console.error('Failed to start rYN Plan via app.cjs:', err);
  process.exit(1);
});
