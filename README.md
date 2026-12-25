# Spending Tracker

Records what you spend each day (item, store, location, category, description), with daily, monthly and yearly totals, a search, and categories with emoji icons that you can add, rename and remove. Saves on the device first, then to its own Google Sheet.

Live at **[raiwet.ca/spending-tracker](https://raiwet.ca/spending-tracker/)**, served by GitHub Pages from `docs/`.

## Files

| File | What it is |
| --- | --- |
| `docs/index.html` | The page |
| `docs/assets/css/style.css` | This tool's own styles |
| `docs/assets/js/spending.js` | Spending as data: Sheet rows, categories, totals and CSV imports |
| `docs/assets/js/app.js` | The page itself |

It also loads `/subscription-tracker/assets/js/subscriptions.js`, so each renewal in the [Subscription Tracker](https://raiwet.ca/subscription-tracker/) is added to your spending on its date.
| `docs/assets/svg/icon.svg`, `docs/assets/png/icon.png` | Its icon (the PNG is for home screens) |

## Shared files

It also loads files shared by all the tools from the main site (raiwet.github.io), by
dated release. This one uses **2026-12-25-2**:

- `/projects/assets/css/2026-12-25-2/tool.css` and `scroll.css`: the base look and scroll bars
- `/projects/assets/js/2026-12-25-2/look.js`: the site's look when opened from raiwet.ca
- `/projects/assets/js/2026-12-25-2/sheet-script.gs`: the script its Google Sheet runs

To move it to a newer release, change `2026-12-25-2` in `docs/index.html` and check the
tool still looks and works right. Details are in the main site's
`docs/projects/assets/js/README.md`.

Your data is saved in the browser on raiwet.ca, so it isn't affected by which repo
serves the page.

## Tests

The tests check that it opens without errors, saves on the device (in the browser's database), syncs to a Sheet and on to a second device, restores from a backup and an earlier copy, and works offline. They run on GitHub after every push.

To run them on your own computer (needs Node):

```
cd tests
git clone https://github.com/raiwet/raiwet.github.io .site
npm ci
npx playwright install chromium
npx playwright test
```
