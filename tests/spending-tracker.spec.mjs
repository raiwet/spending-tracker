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
