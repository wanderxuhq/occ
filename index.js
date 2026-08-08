// index.js
import { loadConfig } from './src/config.js';
import { createServer } from './src/server.js';

const config = loadConfig();
const server = createServer(config);

server.listen(config.port, '127.0.0.1', () => {
  console.log(`occ converter listening on http://127.0.0.1:${config.port}`);
  console.log(`upstream: ${config.upstreamUrl}`);
});

function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
