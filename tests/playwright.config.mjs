// The tests: npx playwright test, in this folder (the README says how to set them up)
import { defineConfig } from '@playwright/test';

const SLUG = 'spending-tracker';
const SITE = '.site';  // a copy of raiwet.github.io: the shared files and the test kit
export default defineConfig({
	testDir: '.',
	testIgnore: /\/\.(site|spending)\//,  // other repos' copies
	timeout: 60000,
	workers: 1,  // one stand-in Sheet, shared
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
	use: {
		baseURL: `http://localhost:8174/${SLUG}/`,
		viewport: { width: 1280, height: 900 },
		acceptDownloads: true,
		launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
	},
	projects: [{ name: 'safari', use: { browserName: 'webkit' } }],
	webServer: [
		{ command: `node ${SITE}/tests/kit/serve.mjs`, url: `http://localhost:8174/${SLUG}/`, reuseExistingServer: !process.env.CI, env: { SITE: `${SITE}/docs`, TOOL: '../docs', SLUG, PORT: '8174' } },
		{ command: `node ${SITE}/tests/kit/fakesheet.cjs ${SITE}/docs/projects/assets/js/2026-12-25-2/sheet-script.gs`, url: 'http://localhost:8171/dump', reuseExistingServer: !process.env.CI },
	],
});
