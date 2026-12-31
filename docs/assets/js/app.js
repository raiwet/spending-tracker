Tracker.start(function () {
	const { $, el, newId, today, monthName, pencilButton, binButton, saved, saveRows, replaceRows, deleteRows, view, say, askDelete, formProblem, connectionSettings, downloadCsv, importer, keepSyncing, monthCalendar, locationBox, mapLink } = Tracker;  // the parts every tracker shares
	const STORAGE_KEY = 'spending-tracker';
	const niceDate = date => Tracker.niceDate(date, { weekday: true });

	// ── What's kept on this device ───────────────
	// entries: every purchase. categories: your list. queue: changes the Sheet hasn't got yet.

	const { data, keep } = saved(STORAGE_KEY, { entries: {}, categories: Spending.STARTERS.slice(), queue: [], lastSync: 0, subs: {}, charges: {}, added: {}, subsAt: 0 });
	data.added = data.added || {};
	data.settings = Object.assign({ url: '', key: '' }, data.settings || {});
	const HAS_SUBSCRIPTIONS = typeof Subscriptions !== 'undefined';  // the Subscription Tracker's file loaded: renewals can be added

	// ── Syncing with the Sheet ───────────────────

	function changeToRows(op) {
		if (op.type === 'save') return data.entries[op.id] && saveRows(Spending.SPENDING, Spending.COLUMNS, [Spending.row(data.entries[op.id])]);
		if (op.type === 'delete') return deleteRows(Spending.SPENDING, 'Entry ID', [op.id]);
		if (op.type === 'charge') return HAS_SUBSCRIPTIONS && saveRows(Subscriptions.CHARGES, Subscriptions.CHARGE_COLUMNS, [[op.sub, data.charges[op.sub], JSON.stringify(data.added[op.sub] || {})]]);
		if (op.type === 'categories') return replaceRows(Spending.CATEGORIES, Spending.CATEGORY_COLUMNS, data.categories.map(c => [c.emoji, c.name]));
	}

	// Saving and syncing are the shared sync.js: the Sheet, or a file on this computer. This says
	// how changes become rows (changeToRows) and how what comes back is merged in (apply).
	const syncer = ToolSync({
		tool: 'spending-tracker', name: 'Spending Tracker',
		data: () => data, keep,
		conn: { get: () => data.settings },
		toOps: changeToRows,
		pull: () => [Spending.SPENDING, Spending.CATEGORIES].concat(HAS_SUBSCRIPTIONS ? [Subscriptions.TABLE, Subscriptions.CHARGES] : []),
		apply(tables) {
			data.entries = syncer.merge(Spending.fromTable(tables[Spending.SPENDING]), data.entries);
			const list = Spending.categoriesFrom(tables[Spending.CATEGORIES]);
			if (list.length && !data.queue.some(op => op.type === 'categories')) data.categories = list;
			else if (!list.length) { queue({ type: 'categories' }); }
			// Subscriptions, and how far their renewals have been added (the later date wins)
			if (HAS_SUBSCRIPTIONS) {
				if (syncer.kind() === 'sheet') {  // the two trackers share a Sheet; a file is this tracker's alone
					data.subs = Subscriptions.fromTable(tables[Subscriptions.TABLE]);
					data.subsAt = Date.now();
				}
				const done = Subscriptions.chargesFrom(tables[Subscriptions.CHARGES]);
				for (const k in done.through) {
					if (data.queue.some(op => op.id === 'charge:' + k)) continue;  // this device's newer note goes up next
					if (!(data.charges[k] >= done.through[k])) data.charges[k] = done.through[k];
					data.added[k] = Object.assign({}, data.added[k] || {}, done.added[k] || {});
				}
			}
		},
		everything: () => Object.keys(data.entries).map(id => ({ type: 'save', id })).concat([{ type: 'categories' }], Object.keys(data.charges || {}).map(sub => ({ type: 'charge', id: 'charge:' + sub, sub }))),
		render: () => { renderAll(); setTimeout(addRenewals); },
		shown: () => connectionPart.showNudge(),
	});
	const { queue, run: sync, show: showSync, connected } = syncer;

	// ── Views ────────────────────────────────────

	function showView() {
		for (const v of ['log', 'history', 'totals']) $('view-' + v).hidden = view() !== v;
		if (view() === 'history') renderHistory();
		if (view() === 'totals') renderTotals();
	}
	document.querySelectorAll('[name=view]').forEach(r => r.addEventListener('change', showView));

	// A category's emoji; one that's been removed from the list gets a plain tag
	const emojiOf = name => (data.categories.find(c => c.name === name) || { emoji: '🏷️' }).emoji;
	const categoryLabel = name => `${emojiOf(name)} ${name || 'No category'}`;

	// ── Subscription renewals ────────────────────
	// Each renewal from the Subscription Tracker goes in on its date, once. The last one added
	// is noted in the Sheet, so one you delete isn't added again, on any device.

	function subscriptions() {
		const here = Subscriptions.onDevice();  // the Subscription Tracker on this device, if it's newer than the last sync (or the only copy, when saving to a file)
		const list = here && here.subs && (!connected() || syncer.kind() !== 'sheet' || (here.queue || []).length || (here.lastSync || 0) > data.subsAt) ? here.subs : data.subs || {};
		return Object.values(list).map(s => Subscriptions.tidy(Object.assign({}, s)));
	}
	let adding = false;
	async function addRenewals() {
		if (adding || !HAS_SUBSCRIPTIONS) return;
		adding = true;
		const added = [];
		let changed = 0;
		const entryFor = async (s, d) => {
			const p = Subscriptions.payment(s, d), amount = await Subscriptions.cadOn(s, d);
			const conv = s.currency !== 'CAD' && p.cad === '' ? `${Subscriptions.money(p.amount, s.currency)} at ${(amount / p.amount).toFixed(4)}` : s.currency !== 'CAD' ? Subscriptions.money(p.amount, s.currency) : '';
			return { amount, about: [p.note, conv].filter(Boolean).join(' · ') };
		};
		try {
			for (const subscription of subscriptions()) {
				if (!subscription.toSpending) continue;
				const seen = data.added[subscription.id] || (data.added[subscription.id] = {});
				let noted = false;
				// Payments already added that have changed since (a discount, or not charged)
				for (const date of Object.keys(seen)) {
					const p = Subscriptions.payment(subscription, date), now = Subscriptions.signature(p);
					if (now === seen[date]) continue;
					const id = `sub-${subscription.id}-${date}`, e = data.entries[id], wasSkipped = String(seen[date]).startsWith('skip');
					if (p.skip) {
						if (e) { delete data.entries[id]; queue({ type: 'delete', id }); changed++; }
					} else if (e || wasSkipped) {
						let got;
						try { got = await entryFor(subscription, date); } catch (err) { continue; }
						data.entries[id] = Object.assign(e || { id, date: date, item: subscription.service, store: subscription.company || '', category: subscription.category || 'Other', location: '', lat: '', lng: '', logged: new Date().toISOString() }, got);
						queue({ type: 'save', id });
						changed++;
					}
					seen[date] = now;
					noted = true;
				}
				// New renewals, up to today
				const from = data.charges[subscription.id] && data.charges[subscription.id] > (subscription.spendFrom || '') ? data.charges[subscription.id] : subscription.spendFrom;
				for (const payment of Subscriptions.renewals(subscription, from, today()).map(d => Subscriptions.payment(subscription, d))) {
					const id = `sub-${subscription.id}-${payment.date}`;
					if (!payment.skip && !data.entries[id]) {
						let got;
						try { got = await entryFor(subscription, payment.date); } catch (err) { break; }  // no exchange rate yet (offline): try again next time
						data.entries[id] = Object.assign({ id, date: payment.date, item: subscription.service, store: subscription.company || '', category: subscription.category || 'Other', location: '', lat: '', lng: '', logged: new Date().toISOString() }, got);
						queue({ type: 'save', id });
						added.push(subscription.service);
					}
					seen[payment.date] = Subscriptions.signature(payment);
					data.charges[subscription.id] = payment.date;
					noted = true;
				}
				if (noted) queue({ type: 'charge', id: 'charge:' + subscription.id, sub: subscription.id });
			}
		} finally {
			adding = false;
		}
		if (!added.length && !changed) return;
		keep();
		renderAll();
		const names = [...new Set(added)];
		say(added.length ? `Added ${added.length === 1 ? 'a subscription renewal' : `${added.length} subscription renewals`}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ', and more' : ''}.` : `Updated ${changed === 1 ? 'a subscription payment' : `${changed} subscription payments`} from the Subscription Tracker.`);
		sync();
	}
	const fromSubscription = e => e.id.startsWith('sub-');

	// ── Log ──────────────────────────────────────

	let editing = null, category = '', showingAllCategories = false, lat = '', lng = '';
	const MANY_CATEGORIES = 12, RECENT_SHOWN = 8;  // with 12 or more categories, show the 8 most recent until expanded

	// Your 8 most recently used categories, newest first (topped up A to Z if you've used fewer),
	// or all of them A to Z
	function recentCategories() {
		const last = {};
		for (const e of Object.values(data.entries)) {
			const k = e.date + '|' + e.logged;
			if (e.category && !(last[e.category] >= k)) last[e.category] = k;
		}
		const all = data.categories.map(c => c.name);
		const used = all.filter(n => last[n]).sort((a, b) => last[b].localeCompare(last[a]));
		return used.concat(all.filter(n => !last[n]).sort(Spending.alpha)).slice(0, RECENT_SHOWN);
	}
	function renderCategories() {
		const box = $('category-choices');
		const many = data.categories.length >= MANY_CATEGORIES;
		const names = many && !showingAllCategories ? recentCategories() : data.categories.map(c => c.name).sort(Spending.alpha);
		if (category && !names.includes(category)) names.push(category);  // one that's picked stays in view, even if it's been removed
		const newBtn = el('button', { type: 'button', className: 'new-category', textContent: '+ New' });
		newBtn.setAttribute('aria-label', 'New category');
		newBtn.addEventListener('click', () => openCategory(true));
		box.replaceChildren(newBtn, ...names.map(name => {
			const input = el('input', { type: 'radio', name: 'category', value: name, checked: name === category });
			// Tapping the picked one again un-picks it
			input.addEventListener('click', () => {
				if (category === name) { input.checked = false; category = ''; } else category = name;
			});
			return el('label', {}, input, el('span', { textContent: `${emojiOf(name)}\u2002${name}` }));
		}), ...(many ? [(() => {
			const b = el('button', { type: 'button', className: 'all-categories', innerHTML: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="${showingAllCategories ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'}"/></svg>${showingAllCategories ? 'Collapse' : 'Expand'}` });
			b.setAttribute('aria-expanded', String(showingAllCategories));
			b.addEventListener('click', toggleCategories);
			return b;
		})()] : []));
	}
	function toggleCategories() {
		showingAllCategories = !showingAllCategories;
		renderCategories();
	}
	function setCategory(name) {
		category = name || '';
		document.querySelectorAll('[name=category]').forEach(r => { r.checked = r.value === category; });
	}

	// What you've bought and where, most used first, for the boxes to suggest
	function renderSuggestions() {
		const count = key => {
			const n = {};
			for (const e of Object.values(data.entries)) if (e[key]) n[e[key]] = (n[e[key]] || 0) + 1;
			return Object.keys(n).sort((a, b) => n[b] - n[a]).slice(0, 200);
		};
		$('items').replaceChildren(...count('item').map(v => el('option', { value: v })));
		$('stores').replaceChildren(...count('store').map(v => el('option', { value: v })));
	}

	locationBox({ found: (latitude, longitude) => { lat = latitude; lng = longitude; } });
	function placeLine(e) {
		if (!e.location) return [];
		const p = el('span', { className: 'place muted', textContent: '\u{1F4CD} ' });
		p.append(mapLink(e) || e.location);
		return [p];
	}
	// Something you've bought before: its last category and store fill in, if you haven't picked them
	$('item').addEventListener('change', () => {
		const item = $('item').value.trim().toLowerCase();
		if (!item || editing) return;
		const last = Spending.sorted(data.entries).find(e => e.item.toLowerCase() === item);
		if (!last) return;
		if (!category) setCategory(last.category);
		if (!$('store').value.trim() && last.store) $('store').value = last.store;
	});

	function clearForm() {
		editing = null;
		for (const id of ['amount', 'item', 'store', 'about', 'location']) $(id).value = '';
		lat = lng = '';
		$('locate-status').textContent = '';
		showingAllCategories = false;
		setCategory('');
		$('editing').hidden = true;
		$('delete').hidden = true;
		$('save').textContent = 'Add';
		renderCategories();
	}

	function edit(id) {
		const entry = data.entries[id];
		if (!entry) return;
		editing = id;
		category = entry.category;
		renderCategories();
		$('date').value = entry.date;
		$('amount').value = entry.amount.toFixed(2);
		$('item').value = entry.item;
		$('store').value = entry.store;
		$('about').value = entry.about;
		$('location').value = entry.location || '';
		lat = entry.lat ?? ''; lng = entry.lng ?? '';
		$('locate-status').textContent = '';
		$('editing-name').textContent = `${entry.item || entry.category}, ${niceDate(entry.date)}`;
		$('editing').hidden = false;
		$('delete').hidden = false;
		$('save').textContent = 'Save';
		document.querySelector('[name=view][value=log]').checked = true;
		showView();
		renderDay();
		scrollTo({ top: 0, behavior: 'smooth' });
	}

	const same = (a, b) => ['date', 'amount', 'item', 'store', 'category', 'about', 'location', 'lat', 'lng'].every(k => String(a[k] ?? '') === String(b[k] ?? ''));
	$('save').addEventListener('click', () => {
		const amount = Spending.toNumber($('amount').value), item = $('item').value.trim().replace(/\s+/g, ' ');
		if (amount === '' || amount <= 0) { $('amount').focus(); return say('Fill in the amount first.'); }
		if (!item) { $('item').focus(); return say('Fill in what you bought.'); }
		if (!category) return say('Pick a category.');
		const before = editing && data.entries[editing];
		const entry = {
			id: editing || newId(), date: $('date').value || today(), amount: Spending.toCents(amount), item,
			store: $('store').value.trim().replace(/\s+/g, ' '), category: category, about: $('about').value.trim(),
			...(() => { const place = $('location').value.trim().replace(/\s+/g, ' '); return { location: place, lat: place ? lat : '', lng: place ? lng : '' }; })(),
			logged: before ? before.logged : new Date().toISOString(),
		};
		if (before && same(before, entry)) { clearForm(); renderDay(); return; }  // nothing changed: just close it
		data.entries[entry.id] = entry;
		queue({ type: 'save', id: entry.id });
		say(before ? 'Changes saved.' : `Added ${Spending.format(entry.amount)}, ${entry.item}.`);
		clearForm();
		renderAll();
		sync();
	});
	$('cancel-edit').addEventListener('click', () => { clearForm(); renderDay(); });
	$('delete').addEventListener('click', () => {
		const entry = data.entries[editing];
		if (!entry) return;
		const change = type => { queue({ type, id: entry.id }); renderAll(); sync(); };
		askDelete('purchase', {
			name: entry.item,
			details: `${Spending.format(entry.amount)} \u00b7 ${niceDate(entry.date)}`,
			remove: () => { delete data.entries[entry.id]; clearForm(); change('delete'); },
			restore: () => { data.entries[entry.id] = entry; change('save'); },
		});
	});
	$('date').addEventListener('change', renderDay);

	// One purchase in a list: emoji, what and where, the amount, and a pencil
	function entryRow(entry, withDate) {
		const pencil = pencilButton(`Edit ${entry.item}, ${niceDate(entry.date)}`, () => edit(entry.id));
		const where = [withDate ? niceDate(entry.date) : '', entry.store, entry.category, fromSubscription(entry) ? 'Subscription' : ''].filter(Boolean).join(' · ');
		return el('div', { className: 'purchase' + (entry.id === editing ? ' is-editing' : '') },
			el('span', { className: 'emoji', textContent: emojiOf(entry.category), title: entry.category }),
			el('div', {}, el('b', { textContent: entry.item || entry.category }), el('span', { className: 'muted', textContent: where }),
				...placeLine(entry), ...(entry.about ? [el('span', { className: 'about', textContent: entry.about })] : [])),
			el('span', { className: 'amount', textContent: Spending.format(entry.amount) }),
			pencil);
	}

	// Beside the form: the day's spending, and the month so far
	function renderDay() {
		const d = $('date').value || today(), list = Spending.sorted(data.entries).filter(e => e.date === d);
		const month = Spending.summary(data.entries, d.slice(0, 7) + '-01', d.slice(0, 7) + '-31').total;
		$('day-summary').replaceChildren(
			el('div', { className: 'list-head' }, el('h2', { textContent: d === today() ? 'Today' : niceDate(d) }), el('span', { className: 'amount', textContent: Spending.format(Spending.total(list)) })),
			...(list.length ? list.map(e => entryRow(e)) : [el('p', { className: 'muted', textContent: 'Nothing yet.' })]),
			el('p', { className: 'muted month-so-far', textContent: `${monthName(d.slice(0, 7)).split(' ')[0]} so far: ${Spending.format(month)}` }));
	}

	// ── History ──────────────────────────────────

	let shownCount = 60, foundEntries = [];
	function renderHistory() {
		const names = [...new Set(data.categories.map(c => c.name).concat(Object.values(data.entries).map(e => e.category).filter(Boolean)))].sort(Spending.alpha);
		const was = $('history-category').value;
		$('history-category').replaceChildren(el('option', { value: '', textContent: 'All categories' }), ...names.map(n => el('option', { value: n, textContent: categoryLabel(n) })));
		$('history-category').value = names.includes(was) ? was : '';
		const words = $('history-search').value, only = $('history-category').value, list = Spending.search(data.entries, words, only);
		$('found').textContent = words.trim() || only ? `${list.length === 1 ? '1 found' : `${list.length} found`} · ${Spending.format(Spending.total(list))}` : '';
		const rows = [];
		let month = '';
		const monthTotals = {};
		for (const e of list) monthTotals[e.date.slice(0, 7)] = (monthTotals[e.date.slice(0, 7)] || 0) + e.amount;
		for (const e of list.slice(0, shownCount)) {
			if (e.date.slice(0, 7) !== month) {
				month = e.date.slice(0, 7);
				rows.push(el('div', { className: 'list-head' }, el('h2', { textContent: monthName(month) }), el('span', { className: 'amount', textContent: Spending.format(monthTotals[month]) })));
			}
			rows.push(entryRow(e, true));
		}
		$('history').replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', textContent: Object.keys(data.entries).length ? 'Nothing matches.' : 'Nothing recorded yet.' })]));
		$('more-history').hidden = list.length <= shownCount;
		const asCal = historyView() === 'calendar';
		$('history-list').hidden = asCal;
		$('history-calendar').hidden = !asCal;
		foundEntries = list;
		if (asCal) calendar.draw();
	}
	const historyView = () => document.querySelector('[name=history-view]:checked').value;
	// History as a calendar: a month at a time, of what the search and category show
	const calendar = monthCalendar({
		month(from, to) {
			const days = {}, list = foundEntries.filter(e => e.date >= from && e.date <= to);
			for (const date of new Set(list.map(e => e.date))) {
				// Where it went that day, biggest first
				const that = list.filter(e => e.date === date), amount = Spending.total(that), by = {};
				for (const e of that) by[e.category] = (by[e.category] || 0) + e.amount;
				const names = Object.keys(by).sort((a, b) => by[b] - by[a]);
				days[date] = { amount, about: `${Spending.format(amount)}, ${names.join(', ')}`, title: `${niceDate(date)}: ${Spending.format(amount)}\n` + names.map(name => `${emojiOf(name)} ${name}: ${Spending.format(by[name])}`).join('\n') };
			}
			return { days, total: Spending.format(Spending.total(list)) };
		},
		details(date) {
			const list = foundEntries.filter(e => e.date === date);
			return [el('div', { className: 'list-head' }, el('h2', { textContent: niceDate(date) }), el('span', { className: 'amount', textContent: Spending.format(Spending.total(list)) })),
				...(list.length ? list.map(e => entryRow(e)) : [el('p', { className: 'muted', textContent: 'Nothing this day.' })])];
		},
		dayName: niceDate,
		week: Spending.format,
	});
	document.querySelectorAll('[name=history-view]').forEach(r => r.addEventListener('change', renderHistory));

	$('history-search').addEventListener('input', () => { shownCount = 60; renderHistory(); });
	$('history-category').addEventListener('change', () => { shownCount = 60; renderHistory(); });
	$('more-history').addEventListener('click', () => { shownCount += 60; renderHistory(); });

	// ── Totals ───────────────────────────────────

	function renderTotals() {
		const now = today(), month = now.slice(0, 7), year = now.slice(0, 4);
		const stat = (label, value, note) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: value }), ...(note ? [el('span', { className: 'muted', textContent: note })] : []));
		$('summary-stats').replaceChildren(
			stat('Today', Spending.format(Spending.summary(data.entries, now, now).total)),
			stat('This month', Spending.format(Spending.summary(data.entries, month + '-01', month + '-31').total)),
			stat('This year', Spending.format(Spending.summary(data.entries, year + '-01-01', year + '-12-31').total)));

		const span = document.querySelector('[name=period]:checked').value;
		const dates = Object.values(data.entries).map(e => e.date).concat([now]);
		const options = [...new Set(dates.map(d => span === 'month' ? d.slice(0, 7) : d.slice(0, 4)))].sort().reverse();
		const was = $('period-choice').value;
		$('period-choice').replaceChildren(...options.map(o => el('option', { value: o, textContent: span === 'month' ? monthName(o) : o })));
		$('period-choice').value = options.includes(was) ? was : options[0];
		const when = $('period-choice').value;
		const from = span === 'month' ? when + '-01' : when + '-01-01', to = span === 'month' ? when + '-31' : when + '-12-31';
		const summary = Spending.summary(data.entries, from, to);

		// Days so far in that month or year, for the daily average
		const end = to < now ? new Date(span === 'month' ? new Date(when + '-01T12:00').getFullYear() : +when, span === 'month' ? new Date(when + '-01T12:00').getMonth() + 1 : 12, 0) : new Date(now + 'T12:00');
		const days = Math.max(1, Math.round((end - new Date(from + 'T12:00')) / 864e5) + 1);
		$('period-stats').replaceChildren(
			stat('Total', Spending.format(summary.total), `${summary.list.length === 1 ? '1 purchase' : `${summary.list.length} purchases`}`),
			stat('Daily average', Spending.format(summary.total / days), `over ${days === 1 ? '1 day' : `${days} days`}`),
			stat('Biggest day', summary.biggest ? Spending.format(summary.biggest[1]) : '—', summary.biggest ? niceDate(summary.biggest[0]) : ''));

		// A bar for each day of the month, or each month of the year
		let bars;
		if (span === 'month') {
			const n = new Date(new Date(when + '-01T12:00').getFullYear(), new Date(when + '-01T12:00').getMonth() + 1, 0).getDate();
			bars = Array.from({ length: n }, (_, i) => { const d = `${when}-${String(i + 1).padStart(2, '0')}`; return [String(i + 1), summary.byDay[d] || 0, niceDate(d), (i + 1) % 5 === 1 || i + 1 === n]; });
			$('period-chart-title').textContent = 'Each day';
		} else {
			bars = Array.from({ length: 12 }, (_, i) => { const k = `${when}-${String(i + 1).padStart(2, '0')}`; const name = new Date(k + '-15T12:00').toLocaleDateString('en-CA', { month: 'short' }); return [name.slice(0, 1), summary.byMonth[k] || 0, monthName(k), true]; });
			$('period-chart-title').textContent = 'Each month';
		}
		const top = Math.max(...bars.map(b => b[1]), 1);
		$('period-chart').className = 'column-chart' + (span === 'month' ? ' days' : '');
		$('period-chart').replaceChildren(...bars.map(([label, v, title, showLabel]) => {
			const col = el('div', { className: 'column', title: `${title}: ${Spending.format(v)}` },
				el('span', { className: 'column-fill', style: `height: ${Math.max(v ? 2 : 0, v / top * 100)}%` }),
				el('span', { className: 'column-label', textContent: showLabel ? label : '' }));
			col.setAttribute('aria-label', `${title}: ${Spending.format(v)}`);
			return col;
		}));

		// Where it went
		const cats = Object.entries(summary.byCat).sort((a, b) => b[1] - a[1]);
		$('period-categories').className = 'bars';
		$('period-categories').replaceChildren(...(cats.length ? cats.map(([name, v]) => el('div', { className: 'bar-row' },
			el('span', { className: 'emoji', textContent: emojiOf(name) }),
			el('div', {}, el('div', { className: 'bar-label' }, el('span', { textContent: name }), el('span', { className: 'amount', textContent: `${Spending.format(v)} · ${Math.round(v / summary.total * 100)}%` })),
				el('div', { className: 'meter' }, el('span', { style: `width: ${v / cats[0][1] * 100}%` }))))) : [el('p', { className: 'muted', textContent: 'Nothing recorded then.' })]));
	}
	document.querySelectorAll('[name=period]').forEach(r => r.addEventListener('change', () => { $('period-choice').value = ''; renderTotals(); }));
	$('period-choice').addEventListener('change', renderTotals);

	// ── Settings ─────────────────────────────────

	function openSettings() {
		connectionPart.fill();
		renderCategoryList();
		$('settings').showModal();
	}
	$('open-settings').addEventListener('click', openSettings);

	// ── The Sheet connection ─────────────────────
	// Once connected, the address and key are put away until you tap Edit.

	const connectionPart = connectionSettings({
		syncer,
		get: () => data.settings,
		set: changed => { Object.assign(data.settings, changed); keep(); },
		syncing: 'Your spending is syncing', staying: 'Your spending stays here',
	});

	// ── Categories ───────────────────────────────

	function renderCategoryList() {
		const count = {};
		for (const e of Object.values(data.entries)) count[e.category] = (count[e.category] || 0) + 1;
		$('category-list').replaceChildren(...data.categories.slice().sort((a, b) => Spending.alpha(a.name, b.name)).map(item => {
			const pencil = pencilButton(`Edit ${item.name}`, () => openCategory(false, item));
			const bin = binButton(`Delete ${item.name}`, () => {
				const change = () => { queue({ type: 'categories' }); renderCategoryList(); renderCategories(); sync(); };
				const at = () => data.categories.findIndex(x => x.name === item.name);  // by name: a sync may have brought a fresh copy
				let index;
				askDelete('category', {
					name: `${item.emoji} ${item.name}`,
					text: 'What\u2019s recorded under it stays.',
					remove: () => { index = at(); if (index >= 0) data.categories.splice(index, 1); change(); },
					restore: () => { if (at() < 0) data.categories.splice(Math.max(0, Math.min(index, data.categories.length)), 0, item); change(); },
				});
			});
			const n = count[item.name] || 0;
			return el('div', { className: 'list-item' },
				el('span', { className: 'category-name' }, el('span', { className: 'emoji', textContent: item.emoji }), el('span', {}, item.name, el('span', { className: 'muted category-count', textContent: n ? (n === 1 ? '1 purchase' : `${n} purchases`) : '' }))),
				el('span', { className: 'item-buttons' }, pencil, bin));
		}));
	}

	// One pop-up for adding a category and for editing one. Renaming moves everything
	// recorded under the old name. It remembers the category by name, since a sync can
	// bring a fresh copy of the list while it's open.
	let categoryFromPicker = false, changingCategory = null;
	function openCategory(fromPicker, c) {
		categoryFromPicker = fromPicker;
		changingCategory = c ? c.name : null;
		$('category-title').textContent = c ? 'Edit category' : 'New category';
		$('category-save').textContent = c ? 'Save' : 'Add';
		$('category-emoji').value = c ? c.emoji : '';
		$('category-name').value = c ? c.name : '';
		showCategoryProblem('');
		$('category-dialog').showModal();
		if (!c) $('category-emoji').focus();
	}
	const showCategoryProblem = formProblem('category');  // said in the pop-up itself, beside the box it's about
	$('add-category').addEventListener('click', () => openCategory(false));
	$('category-form').addEventListener('submit', e => {
		e.preventDefault();
		const emoji = $('category-emoji').value.trim(), name = $('category-name').value.trim().replace(/\s+/g, ' ');
		if (!Spending.oneEmoji(emoji)) return showCategoryProblem('Pick one emoji, like 🛒 or ☕. On a phone, the emoji key is on the keyboard.', $('category-emoji'));
		if (!name) return showCategoryProblem('Give it a name.', $('category-name'));
		if (data.categories.some(x => x.name.toLowerCase() === name.toLowerCase() && x.name !== changingCategory)) return showCategoryProblem('There\u2019s already a category with that name.', $('category-name'));
		let said;
		if (changingCategory) {
			const c = data.categories.find(x => x.name === changingCategory);
			if (!c) return showCategoryProblem('That category was removed on another device.');
			if (c.emoji === emoji && c.name === name) { $('category-dialog').close(); return; }  // nothing changed
			if (name !== c.name) {
				// Rename: everything recorded under the old name moves to the new one
				for (const x of Object.values(data.entries)) if (x.category === c.name) { x.category = name; queue({ type: 'save', id: x.id }); }
				if (category === c.name) category = name;
				said = `Renamed ${c.name} to ${name}.`;
			} else said = `Saved ${name}.`;
			Object.assign(c, { emoji, name });
		} else {
			data.categories.push({ emoji, name });
			said = `Added ${emoji} ${name}.`;
			if (categoryFromPicker) category = name;
		}
		queue({ type: 'categories' });
		$('category-dialog').close();
		renderAll();
		renderCategoryList();
		say(said);
		sync();
	});
	$('category-emoji').addEventListener('input', () => { if ($('category-emoji').classList.contains('bad')) showCategoryProblem(''); });

	// ── Import ───────────────────────────────────

	const showImport = importer(async ([file]) => {
		const { entries, problem } = Spending.fromCSV(await file.text());
		if (problem || !entries.length) return showImport(problem || 'No purchases found in that file. The Guide shows the columns it reads.');
		const dates = entries.map(e => e.date).sort();
		showImport(`Found ${purchases(entries.length)} from ${niceDate(dates[0])} to ${niceDate(dates[dates.length - 1])}, ${Spending.format(Spending.total(entries))} in all.`, { run: () => bringIn(entries) });
	});
	const purchases = n => n === 1 ? '1 purchase' : `${n.toLocaleString('en-CA')} purchases`;
	function bringIn(entries) {
		const logged = new Date().toISOString();
		for (const p of entries) {
			const category = p.category || 'Other', same = c => c.name.toLowerCase() === category.toLowerCase();
			if (!data.categories.some(same)) { data.categories.push({ emoji: '🏷️', name: category }); queue({ type: 'categories' }); }
			const { name } = data.categories.find(same);
			const entry = { id: newId(), date: p.date, amount: p.amount, item: p.item || name, store: p.store, category: name, about: p.about, location: p.location, lat: '', lng: '', logged };
			data.entries[entry.id] = entry;
			queue({ type: 'save', id: entry.id });
		}
		showImport(`Imported ${purchases(entries.length)}.`);
		renderAll();
		sync();
	}

	$('export').addEventListener('click', () => {
		downloadCsv([Spending.COLUMNS.map(c => c[0])].concat(Spending.sorted(data.entries).map(Spending.row)), `spending-${today()}.csv`);
	});

	// ── Starting up ──────────────────────────────

	function renderAll() {
		renderCategories();
		renderSuggestions();
		renderDay();
		if (view() === 'history') renderHistory();
		if (view() === 'totals') renderTotals();
	}

	// ── Adding from a link, like an iOS Shortcut ──
	// raiwet.ca/spending-tracker/?amount=4.75&item=Latte&store=Starbucks&category=Coffee&save=yes
	// fills in the form; with save=yes it's added straight away. The Guide lists everything it reads.

	function fromLink() {
		const params = new URLSearchParams(location.search);
		if (!['amount', 'item', 'store'].some(k => params.has(k))) return;
		const asked = location.search;
		history.replaceState(null, '', location.pathname + location.hash);  // so a reload doesn't add it twice
		try {  // the same link opened twice within two minutes is only used once
			const last = JSON.parse(sessionStorage.getItem('spending-link') || 'null');
			if (last && last.q === asked && Date.now() - last.at < 120000) return;
			sessionStorage.setItem('spending-link', JSON.stringify({ q: asked, at: Date.now() }));
		} catch (e) {}
		const param = k => (params.get(k) || '').trim().replace(/\s+/g, ' ');
		const amount = Spending.toNumber(param('amount').replace(/[^\d.,-]/g, ''));  // "$4.75" or "CA$4.75" from Apple Pay
		const store = param('store') || param('merchant');
		const item = param('item') || store;
		const want = param('category');
		const c = want && data.categories.find(x => x.name.toLowerCase() === want.toLowerCase() || x.emoji === want);
		const date = /^\d{4}-\d{2}-\d{2}$/.test(param('date')) ? param('date') : today();
		clearForm();
		$('date').value = date;
		if (amount !== '') $('amount').value = Math.abs(amount).toFixed(2);
		$('item').value = item;
		$('store').value = store;
		$('about').value = param('description') || param('note');
		$('location').value = param('location');
		const la = Spending.toNumber(param('lat')), lo = Spending.toNumber(param('lng') || param('lon'));
		if (param('location') && la !== '' && lo !== '' && Math.abs(la) <= 90 && Math.abs(lo) <= 180) { lat = la; lng = lo; }
		if (c) setCategory(c.name);
		else if (item) $('item').dispatchEvent(new Event('change'));  // something bought before: its last category
		renderCategories();
		renderDay();
		document.querySelector('[name=view][value=log]').checked = true;
		showView();
		const save = /^(1|yes|true|y)$/i.test(param('save'));
		if (save && amount > 0 && item && category) return $('save').click();
		const missing = !(amount > 0) ? 'the amount' : !item ? 'what you bought' : !category ? (want ? `a category (there's none called ${want})` : 'a category') : '';
		say(missing ? `Filled in from your shortcut. Add ${missing}, then tap Add.` : 'Filled in from your shortcut. Check it, then tap Add.');
	}

	$('date').value = today();
	renderAll();
	fromLink();
	showSync();
	sync();
	if (!connected()) addRenewals();  // with a Sheet, this waits for it, so nothing deleted elsewhere comes back
	keepSyncing(syncer, () => data.lastSync);
});
