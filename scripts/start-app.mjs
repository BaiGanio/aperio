#!/usr/bin/env node
// `npm start` - load config, start the app, close it in reverse on SIGINT /
// SIGTERM (spec S2.14 §2.5), then open the browser (S3.4c, OPEN_BROWSER). All the work
// is in src/boot/.

import process from 'node:process';
import { bootConfig } from '../src/boot/boot-config.js';
import { startServer } from '../src/boot/start-server.js';
import { openBrowser, appUrl } from '../src/boot/open-browser.js';

const config = await bootConfig(); // S3.5: reads the saved settings too
const app = await startServer({ config: config.values });
if (config.values.OPEN_BROWSER) openBrowser(appUrl(config.values.HOST, app.port), { log: console });

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.info(`[start] ${signal}: closing`);
  try {
    await app.stop();
    process.exitCode = 0;
  } catch (err) {
    console.error(`[start] close failed: ${err.message}`);
    process.exitCode = 1;
  }
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
