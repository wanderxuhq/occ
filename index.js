// index.js
import { loadConfig } from './src/config.js';

const config = loadConfig();
console.log(`occ converter listening on port ${config.port}`);
console.log(`upstream: ${config.upstreamUrl}`);
