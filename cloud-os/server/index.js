import { createApp } from './app.js';

let instance;
try {
  instance = await createApp();
} catch (error) {
  console.error('[cirrus] Failed to start:', error);
  process.exit(1);
}

const { app, config, close } = instance;
const server = app.listen(config.port, config.host, () => {
  const shownHost = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
  console.log(`[cirrus] ${config.host === '0.0.0.0' ? 'listening' : 'ready'} at http://${shownHost}:${config.port}`);
  console.log(`[cirrus] data directory: ${config.dataDir}`);
});

server.on('error', (error) => {
  console.error('[cirrus] Server error:', error.message);
  if (error.code === 'EADDRINUSE') {
    close();
    process.exit(1);
  }
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[cirrus] ${signal} received, shutting down`);
  const forceTimer = setTimeout(() => {
    close();
    process.exit(1);
  }, 8000);
  forceTimer.unref();
  server.close(() => {
    clearTimeout(forceTimer);
    close();
    process.exit(0);
  });
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
