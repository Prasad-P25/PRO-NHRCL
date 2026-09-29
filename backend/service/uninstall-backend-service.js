/**
 * Removes the PROTECTHER-Backend Windows service (reverses install-backend-service.js).
 * After uninstalling, fall back to boot-start.bat starting the backend.
 *
 * RUN AS ADMINISTRATOR:  node service\uninstall-backend-service.js
 */
const path = require('path');
const { Service } = require('node-windows');

const svc = new Service({
  name: 'PROTECTHER-Backend',
  script: path.join(__dirname, '..', 'dist', 'index.js'),
});

svc.on('uninstall', () => console.log('PROTECTHER-Backend service uninstalled.'));
svc.on('error', (e) => console.error('Service error:', e));

svc.uninstall();
