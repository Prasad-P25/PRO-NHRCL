/**
 * Installs the PROTECTHER backend (:5000) as a Windows SERVICE so it:
 *  - starts automatically on boot,
 *  - can be cleanly restarted with `Restart-Service PROTECTHER-Backend`,
 *  - AUTO-RESTARTS if it crashes (node-windows wrapper).
 *
 * Replaces the old "boot-start.bat launches node in session 0" approach that a
 * normal shell couldn't stop (hence the elevated force-kill dance on every deploy).
 *
 * RUN AS ADMINISTRATOR:  node service\install-backend-service.js
 */
const path = require('path');
const { Service } = require('node-windows');

const svc = new Service({
  name: 'PROTECTHER-Backend',
  description: 'PROTECTHER Audit Panel backend API (Node/Express on :5000)',
  script: path.join(__dirname, '..', 'dist', 'index.js'),
  // Run with the backend folder as cwd (belt-and-suspenders; .env is also loaded
  // by absolute path in index.ts).
  workingDirectory: path.join(__dirname, '..'),
  // Crash recovery: wait 2s before restart, back off up to grow, cap the restarts.
  wait: 2,
  grow: 0.5,
  maxRestarts: 20,
});

svc.on('install', () => {
  console.log('PROTECTHER-Backend service installed — starting it...');
  svc.start();
});
svc.on('alreadyinstalled', () => console.log('PROTECTHER-Backend already installed.'));
svc.on('start', () => console.log('PROTECTHER-Backend started. Check http://localhost:5000/health'));
svc.on('error', (e) => console.error('Service error:', e));

svc.install();
