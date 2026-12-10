import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const port = 4178;
const url = `http://127.0.0.1:${port}`;
const chrome = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? [
  process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA,
].flatMap(dir => dir ? [join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []).find(existsSync);

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  outputDir: './test-results/playwright',
  use: { baseURL: url, headless: true, viewport: { width: 1000, height: 700 }, launchOptions: { executablePath: chrome } },
  webServer: { command: `npm run dev -- --port ${port} --strictPort`, url, timeout: 30000 },
});
