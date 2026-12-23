// The Spending Tracker's tests
import { test, expect, trackerTests, stored } from './.site/tests/kit/common.mjs';

async function add(page, item, amount = '12.50') {
	await page.click('label:has(input[value="log"])');
	await page.fill('#amount', amount);
	await page.fill('#item', item);
	await page.locator('#category-choices label').first().click();
	await page.click('#save');
	await expect(page.locator('#toast-text')).toBeVisible();
}
const items = async page => Object.values((await stored(page, 'spending-tracker'))?.entries || {}).map(e => e.item);

trackerTests({ name: 'Spending Tracker', store: 'spending-tracker', backup: 'safety', add, labels: items });

test('Totals add up what was spent', async ({ page }) => {
	await page.goto('./');
	await add(page, 'Coffee', '4.25');
	await add(page, 'Lunch', '15.75');
	await page.click('label:has(input[value="totals"])');
	await expect(page.locator('#period-stats')).toContainText('20.00');
});

test('deleting a category asks first, and can be undone', async ({ page }) => {
	const names = async () => page.locator('#category-list .category-name').allTextContents();
	await page.goto('./');
	await page.click('#open-settings');
	const before = await names();
	await page.locator('#category-list button[aria-label^="Delete "]').first().click();
	await page.click('#ask-yes');
	await expect.poll(names).toHaveLength(before.length - 1);
	await page.click('#toast-undo');
	await expect.poll(names).toEqual(before);
});

// A file, as if picked in Settings
const csv = (page, text) => page.setInputFiles('#import-file', { name: 'mine.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });

test('imports a CSV, and the calendar shows it', async ({ page }) => {
	const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
	await page.goto('./');
	await csv(page, `Date,Amount,Item,Category\n${month}-01,10.00,Bread,Groceries\n${month}-01,5.00,Book,Zines\n`);
	await expect(page.locator('#import-text')).toContainText('Found 2 purchases');
	await page.click('#import-go');
	await expect(page.locator('#import-text')).toContainText('Imported 2 purchases.');
	await page.click('#import-cancel');
	expect((await stored(page, 'spending-tracker')).categories.map(c => c.name)).toContain('Zines');
	await page.click('label:has([name=view][value=history])');
	await page.click('label:has([name=history-view][value=calendar])');
	await expect(page.locator('#calendar-total')).toContainText('15.00');
	const first = page.locator('#calendar button.day').first();
	await expect(first).toHaveClass(/hot/);
	await first.click();
	await expect(page.locator('#calendar-day')).toContainText('Bread');
	await first.click();
	await expect(page.locator('#calendar-day')).toBeEmpty();
	await page.click('#calendar-previous');
	await expect(page.locator('#calendar-total')).toContainText('0.00');
	await page.click('#calendar-next');
	await expect(page.locator('#calendar-total')).toContainText('15.00');
});
