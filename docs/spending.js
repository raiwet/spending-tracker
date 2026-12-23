// ═════════════════════════════════════════════
// Spending as data: Sheet rows, categories, totals and imports. Nothing here touches the page.
// ═════════════════════════════════════════════
const Spending = (function () {
	const SPENDING = 'Spending', CATEGORIES = 'Categories';

	// The Sheet's columns, with their number formats ('@' is plain text)
	const COLUMNS = [
		['Entry ID', '@'], ['Date', 'yyyy-mm-dd'], ['Amount', '0.00'], ['Item', '@'], ['Store', '@'],
		['Category', '@'], ['Description', '@'], ['Location', '@'], ['Latitude', 'General'], ['Longitude', 'General'], ['Logged', '@'],
	];
	const CATEGORY_COLUMNS = [['Emoji', '@'], ['Name', '@']];

	// A starting list; add, rename and remove them in Settings
	const STARTERS = [
		['🛒', 'Groceries'], ['🍔', 'Eating out'], ['☕', 'Coffee'], ['🍺', 'Drinks'], ['⛽', 'Gas'],
		['🚌', 'Getting around'], ['🏠', 'Home'], ['💡', 'Bills'], ['💊', 'Health'], ['👕', 'Clothes'],
		['🛍️', 'Shopping'], ['🎉', 'Fun'], ['🎁', 'Gifts'], ['✈️', 'Travel'], ['📦', 'Other'],
	].map(([emoji, name]) => ({ emoji, name }));

	const toNumber = v => {
		const s = String(v === null || v === undefined ? '' : v).trim().replace(/[$\s]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.');
		if (s === '') return '';
		const n = Number(s);
		return Number.isFinite(n) ? n : '';
	};
	const toCents = n => Math.round(n * 100) / 100;
	const money = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
	const format = n => money.format(n || 0);

	// One emoji, and nothing else (a flag or a family counts as one)
	function oneEmoji(text) {
		const s = String(text || '').trim();
		if (!s) return false;
		const parts = window.Intl && Intl.Segmenter ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)] : [s];
		return parts.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s);
	}

	const row = e => [e.id, e.date, e.amount, e.item, e.store, e.category, e.about, e.location || '', e.lat === undefined ? '' : e.lat, e.lng === undefined ? '' : e.lng, e.logged];
	// A latitude or longitude, or blank if it isn't one
	const coord = (v, max) => { const n = toNumber(v); return n === '' || Math.abs(n) > max ? '' : n; };

	function fromTable(table) {
		const entries = {};
		if (!table || !table.rows) return entries;
		const at = {};
		table.headers.forEach((name, i) => { at[name] = i; });
		const get = (r, name) => at[name] === undefined ? '' : r[at[name]];
		for (const r of table.rows) {
			const id = String(get(r, 'Entry ID')).trim(), amount = toNumber(get(r, 'Amount'));
			if (!id || amount === '') continue;
			entries[id] = {
				id, date: String(get(r, 'Date')).slice(0, 10), amount: toCents(amount),
				item: String(get(r, 'Item')).trim(), store: String(get(r, 'Store')).trim(),
				category: String(get(r, 'Category')).trim(), about: String(get(r, 'Description')).trim(),
				location: String(get(r, 'Location')).trim(), lat: coord(get(r, 'Latitude'), 90), lng: coord(get(r, 'Longitude'), 180), logged: String(get(r, 'Logged')),
			};
		}
		return entries;
	}

	function categoriesFrom(table) {
		if (!table || !table.rows) return [];
		const at = {};
		table.headers.forEach((name, i) => { at[name] = i; });
		const seen = new Set(), list = [];
		for (const r of table.rows) {
			const name = String(r[at.Name] || '').trim(), emoji = String(r[at.Emoji] || '').trim();
			if (!name || seen.has(name.toLowerCase())) continue;
			seen.add(name.toLowerCase());
			list.push({ emoji: oneEmoji(emoji) ? emoji : '🏷️', name });
		}
		return list;
	}

	// Newest first; within a day, the latest logged first
	const sorted = entries => Object.values(entries).sort((a, b) => b.date.localeCompare(a.date) || String(b.logged).localeCompare(String(a.logged)));
	// Places you've used, most recent first
	function places(entries) {
		const seen = [];
		for (const e of sorted(entries)) if (e.location && !seen.includes(e.location)) seen.push(e.location);
		return seen;
	}
	// A to Z, ignoring capitals
	const alpha = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
	const total = list => toCents(list.reduce((t, e) => t + e.amount, 0));

	// Totals for a stretch of time: by category, by day or month, and the biggest day
	function summary(entries, from, to) {
		const list = Object.values(entries).filter(e => e.date >= from && e.date <= to);
		const byCat = {}, byDay = {}, byMonth = {};
		for (const e of list) {
			const c = e.category || 'Other';
			byCat[c] = toCents((byCat[c] || 0) + e.amount);
			byDay[e.date] = toCents((byDay[e.date] || 0) + e.amount);
			byMonth[e.date.slice(0, 7)] = toCents((byMonth[e.date.slice(0, 7)] || 0) + e.amount);
		}
		const days = Object.entries(byDay).sort((a, b) => b[1] - a[1]);
		return { list, total: total(list), byCat, byDay, byMonth, biggest: days[0] || null };
	}

	// Searching: every word has to be in the item, store, category, description or location
	function search(entries, words, category) {
		const terms = String(words || '').toLowerCase().split(/\s+/).filter(Boolean);
		return sorted(entries).filter(e => {
			if (category && e.category !== category) return false;
			const hay = [e.item, e.store, e.category, e.about, e.location || '', e.date, String(e.amount)].join(' ').toLowerCase();
			return terms.every(t => hay.includes(t));
		});
	}

	// ── Importing a CSV ──────────────────────────
	// Columns can be in any order: Date, Amount, Item, Store, Category, Description, Location.
	// Dates as 2026-12-21, or as your bank writes them (12/21/2026).
	function readCSV(text) {
		const rows = [];
		let row = [], cell = '', quoted = false;
		text = text.replace(/^\uFEFF/, '');
		for (let i = 0; i < text.length; i++) {
			const ch = text[i];
			if (quoted) {
				if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
				else if (ch === '"') quoted = false;
				else cell += ch;
			} else if (ch === '"') quoted = true;
			else if (ch === ',') { row.push(cell); cell = ''; }
			else if (ch === '\n' || ch === '\r') {
				if (ch === '\r' && text[i + 1] === '\n') i++;
				row.push(cell); rows.push(row); row = []; cell = '';
			} else cell += ch;
		}
		if (cell || row.length) { row.push(cell); rows.push(row); }
		return rows.filter(r => r.some(c => c.trim()));
	}
	function toDate(v) {
		const s = String(v).trim();
		let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
		if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
		m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
		if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
		const d = new Date(s);
		return isNaN(d) ? '' : d.toLocaleDateString('en-CA');
	}
	function fromCSV(text) {
		const rows = readCSV(text);
		if (rows.length < 2) return { entries: [], skipped: 0, problem: 'There\u2019s nothing in that file.' };
		const head = rows[0].map(h => h.trim().toLowerCase());
		const col = (...names) => head.findIndex(h => names.includes(h));
		const c = { date: col('date'), amount: col('amount', 'cost', 'price', 'spent'), item: col('item', 'what'), store: col('store', 'where', 'merchant', 'shop'), category: col('category'), about: col('description', 'notes', 'note'), location: col('location', 'place', 'city') };
		if (c.date < 0 || c.amount < 0) return { entries: [], skipped: 0, problem: 'The first row needs at least a Date and an Amount column.' };
		const entries = [];
		let skipped = 0;
		for (const r of rows.slice(1)) {
			const date = toDate(r[c.date] || ''), amount = toNumber(r[c.amount]);
			if (!date || amount === '') { skipped++; continue; }
			const get = k => c[k] < 0 ? '' : String(r[c[k]] || '').trim();
			entries.push({ date, amount: toCents(Math.abs(amount)), item: get('item'), store: get('store'), category: get('category'), about: get('about'), location: get('location') });
		}
		return { entries, skipped };
	}

	return { SPENDING, CATEGORIES, COLUMNS, CATEGORY_COLUMNS, STARTERS, toNumber, toCents, format, oneEmoji, row, fromTable, categoriesFrom, sorted, places, alpha, total, summary, search, fromCSV };
})();
// The old name, until the Subscription Tracker (which loads this file too) has moved to the new one
const S = Object.assign({ num: Spending.toNumber, cents: Spending.toCents }, Spending);
