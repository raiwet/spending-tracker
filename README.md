# Spending Tracker

Records what you spend each day (item, store, location, category, description), with daily, monthly and yearly totals, a search, and categories with emoji icons that you can add, rename and remove. Saves on the device first, then to its own Google Sheet.

Live at **[raiwet.ca/spending-tracker](https://raiwet.ca/spending-tracker/)**, served by GitHub Pages from `docs/`.

## Files

| File | What it is |
| --- | --- |
| `docs/index.html` | The page |
| `docs/style.css` | This tool's own styles |
| `docs/spending.js` | Spending as data: Sheet rows, categories, totals and CSV imports |
| `docs/app.js` | The page itself |

It also loads `/subscription-tracker/subs.js`, so each renewal in the [Subscription Tracker](https://raiwet.ca/subscription-tracker/) is added to your spending on its date.
| `docs/icon.svg`, `docs/icon.png` | Its icon (the PNG is for home screens) |

## Shared files

It also loads a few files shared by all the tools from the main site, by dated release.
This one uses **2026-12**:

- `/assets/tools/2026-12/tool.css` and `scroll.css`: the base look and scroll bars
- `/assets/tools/2026-12/look.js`: the site's look when opened from raiwet.ca
- `/assets/tools/2026-12/sheet-script.gs`: the script its Google Sheet runs

To move it to a newer release, change `2026-12` in `docs/index.html` and check the
tool still looks and works right. Details are in the main site's
`docs/assets/tools/README.md`.

Your data is saved in the browser on raiwet.ca, so it isn't affected by which repo
serves the page.
