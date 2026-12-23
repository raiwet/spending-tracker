(function () {
	const $ = id => document.getElementById(id);
	const STORAGE_KEY = 'spending-tracker';
	const today = () => new Date().toLocaleDateString('en-CA');  // 2026-12-21
	const niceDate = d => new Date(d + 'T12:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: d.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric' });
	const monthName = m => new Date(m + '-15T12:00').toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
	const uuid = () => crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
	const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
	const PENCIL_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
	const BIN_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5.5M14 11v5.5"/></svg>';

	// ── What's kept on this device ───────────────
	// entries: every purchase. categories: your list. queue: changes the Sheet hasn't got yet.

	let data;
	try { data = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch (e) {}
	data = Object.assign({ entries: {}, categories: Spending.STARTERS.slice(), queue: [], lastSync: 0, subs: {}, charges: {}, added: {}, subsAt: 0 }, data || {});
	// What's saved has a version. When its shape changes, raise DATA_VERSION and upgrade older
	// data here, one version at a time (if (data.v < 2) { …; data.v = 2; }), so nothing saved is lost.
	const DATA_VERSION = 1;
	if (!(data.v >= 1)) data.v = 1;  // saved before versions were added
	if (data.v > DATA_VERSION) console.warn('Saved by a newer version of this tool; it may not all show here.');
	data.added = data.added || {};
	data.settings = Object.assign({ url: '', key: '' }, data.settings || {});
	const HAS_SUBSCRIPTIONS = typeof Subscriptions !== 'undefined';  // the Subscription Tracker's file loaded: renewals can be added
	const keep = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (e) { say('This device is out of room, so this wasn\u2019t saved.'); } };

	const queue = (op, later) => syncer.queue(op, later);  // waits for the next sync (sync.js)

	// ── Syncing with the Sheet ───────────────────

	const connected = () => syncer.connected();  // to a Sheet, or a file
	const headers = cols => cols.map(c => c[0]), formats = cols => cols.map(c => c[1]);

	function changeToRows(op) {
		if (op.type === 'save') return data.entries[op.id] && { action: 'save', table: Spending.SPENDING, headers: headers(Spending.COLUMNS), formats: formats(Spending.COLUMNS), rows: [Spending.row(data.entries[op.id])] };
		if (op.type === 'delete') return { action: 'delete', table: Spending.SPENDING, id: 'Entry ID', ids: [op.id] };
		if (op.type === 'charge') return HAS_SUBSCRIPTIONS && { action: 'save', table: Subscriptions.CHARGES, headers: headers(Subscriptions.CHARGE_COLUMNS), formats: formats(Subscriptions.CHARGE_COLUMNS), rows: [[op.sub, data.charges[op.sub], JSON.stringify(data.added[op.sub] || {})]] };
		if (op.type === 'categories') return { action: 'replace', table: Spending.CATEGORIES, headers: headers(Spending.CATEGORY_COLUMNS), formats: formats(Spending.CATEGORY_COLUMNS), rows: data.categories.map(c => [c.emoji, c.name]) };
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
			// What the Sheet has, with any changes made while this was happening on top
			const fresh = Spending.fromTable(tables[Spending.SPENDING]);
			for (const op of data.queue) {
				if (op.type === 'save' && data.entries[op.id]) fresh[op.id] = data.entries[op.id];
				if (op.type === 'delete') delete fresh[op.id];
			}
			data.entries = fresh;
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
		shown: () => { showNudge(); },
	});
	const sync = () => syncer.run();

	const showSync = () => syncer.show();

	// ── Views ────────────────────────────────────

	const view = () => document.querySelector('[name=view]:checked').value;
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

	// ── Messages ─────────────────────────────────

	// Messages pop up at the bottom for a few seconds, longer if there's more to read; a deletion offers Undo.
	let toastTimer;
	function say(text, undo) {
		if (!text) return;  // nothing to say: let any message finish on its own
		const toast = $('toast');
		clearTimeout(toastTimer);
		$('toast-text').textContent = text;
		$('toast-undo').hidden = !undo;
		$('toast-undo').onclick = () => { hide(); undo(); };
		// An open pop-up blocks taps outside it, so the toast goes inside the top one (or back under the page)
		const host = [...document.querySelectorAll('dialog[open]')].pop() || $('toast-home');
		if (toast.parentElement !== host) { toast.classList.remove('show'); host.append(toast); }
		requestAnimationFrame(() => requestAnimationFrame(() => toast.classList.add('show')));
		const hide = () => toast.classList.remove('show');
		toastTimer = setTimeout(hide, Math.min(8000, (undo ? 6000 : 3000) + text.length * 30));
	}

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

	// Location: type one, pick one you've used, or tap the pin to fill in where you are
	let typedFrom = '';
	$('location').addEventListener('focus', () => { typedFrom = $('location').value; });
	$('location').addEventListener('input', () => {
		if ($('location').value.trim() !== typedFrom.trim()) { lat = lng = ''; }  // a different place than the pin found
		$('locate-status').textContent = '';
	});
	$('locate').addEventListener('click', () => {
		if (!navigator.geolocation) { $('locate-status').textContent = 'This browser can\u2019t find your location. Type a place instead.'; return; }
		$('locate').disabled = true;
		$('locate-status').textContent = 'Finding where you are…';
		navigator.geolocation.getCurrentPosition(async pos => {
			const la = Math.round(pos.coords.latitude * 1e4) / 1e4, lo = Math.round(pos.coords.longitude * 1e4) / 1e4;
			let name = '';
			try { name = await placeName(la, lo); } catch (e) {}
			$('locate').disabled = false;
			$('location').value = name || `${la}, ${lo}`;
			typedFrom = $('location').value;
			lat = la; lng = lo;
			$('locate-status').textContent = name ? 'Filled in from where you are. You can change the wording.' : 'Couldn\u2019t look up the place name, so the coordinates are filled in. You can type a name over them.';
		}, err => {
			$('locate').disabled = false;
			$('locate-status').textContent = err.code === 1 ? 'Location is off for this site. Allow it in your browser or phone settings, or type a place.' : 'Couldn\u2019t find where you are just now. Type a place instead.';
		}, { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
	});
	// A town or city name from OpenStreetMap; only asked when you tap the pin
	async function placeName(la, lo) {
		const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&addressdetails=1&lat=${la}&lon=${lo}`, { referrerPolicy: 'origin', headers: { 'Accept-Language': navigator.language || 'en' } });
		if (!r.ok) return '';
		const a = (await r.json()).address || {};
		const town = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || '';
		const region = a.state || a.province || a.region || '';
		return [town, region && region !== town ? region : (town ? '' : a.country)].filter(Boolean).join(', ') || a.country || '';
	}
	// A place shown with a purchase, with a map link when it came from the pin
	const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
	function placeLine(e) {
		if (!e.location) return [];
		const p = el('span', { className: 'place muted', textContent: '\u{1F4CD} ' });
		if (e.lat !== '' && e.lat !== undefined && e.lng !== '' && e.lng !== undefined) {
			const href = apple ? `https://maps.apple.com/?ll=${e.lat},${e.lng}&q=${encodeURIComponent(e.location)}` : `https://www.google.com/maps/search/?api=1&query=${e.lat},${e.lng}`;
			p.append(el('a', { href, target: '_blank', rel: 'noopener', textContent: e.location }));
		} else p.append(e.location);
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
			id: editing || uuid(), date: $('date').value || today(), amount: Spending.toCents(amount), item,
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
		delete data.entries[entry.id];
		queue({ type: 'delete', id: entry.id });
		clearForm();
		renderAll();
		sync();
		say(`Deleted ${entry.item}, ${Spending.format(entry.amount)}.`, () => {  // Undo puts it back as it was
			data.entries[entry.id] = entry;
			queue({ type: 'save', id: entry.id });
			renderAll();
			sync();
			say(`${entry.item} is back.`);
		});
	});
	$('date').addEventListener('change', renderDay);

	// One purchase in a list: emoji, what and where, the amount, and a pencil
	function entryRow(entry, withDate) {
		const pencil = el('button', { type: 'button', className: 'icon-btn', innerHTML: PENCIL_ICON });
		pencil.setAttribute('aria-label', `Edit ${entry.item}, ${niceDate(entry.date)}`);
		pencil.addEventListener('click', () => edit(entry.id));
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
			el('div', { className: 'day-head' }, el('h2', { textContent: d === today() ? 'Today' : niceDate(d) }), el('span', { className: 'amount', textContent: Spending.format(Spending.total(list)) })),
			...(list.length ? list.map(e => entryRow(e)) : [el('p', { className: 'muted', textContent: 'Nothing yet.' })]),
			el('p', { className: 'muted month-so-far', textContent: `${monthName(d.slice(0, 7)).split(' ')[0]} so far: ${Spending.format(month)}` }));
	}

	// ── History ──────────────────────────────────

	let shownCount = 60;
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
				rows.push(el('div', { className: 'month-head' }, el('h2', { textContent: monthName(month) }), el('span', { className: 'amount', textContent: Spending.format(monthTotals[month]) })));
			}
			rows.push(entryRow(e, true));
		}
		$('history').replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', textContent: Object.keys(data.entries).length ? 'Nothing matches.' : 'Nothing recorded yet.' })]));
		$('more-history').hidden = list.length <= shownCount;
		const asCal = historyView() === 'calendar';
		$('history-list').hidden = asCal;
		$('history-calendar').hidden = !asCal;
		if (asCal) renderCalendar(list);
	}
	// History as a calendar: a month at a time, of what the search and category show
	let calendarMonth = today().slice(0, 7), calendarPicked = '';
	const historyView = () => document.querySelector('[name=history-view]:checked').value;
	function renderCalendar(list) {
		const [y, m] = calendarMonth.split('-').map(Number), days = new Date(y, m, 0).getDate(), lead = new Date(y, m - 1, 1).getDay();
		const byDay = {};
		for (const e of list) if (e.date.startsWith(calendarMonth)) (byDay[e.date] = byDay[e.date] || []).push(e);
		const totals = Object.fromEntries(Object.entries(byDay).map(([d, l]) => [d, Spending.total(l)]));
		const most = Math.max(0, ...Object.values(totals)), monthTotal = Spending.total(Object.values(byDay).flat());
		const cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => el('span', { className: 'weekday', textContent: d }));
		cells.push(el('span', { className: 'weekday week-total', textContent: 'Week' }));
		let week = 0;
		const endWeek = () => { cells.push(el('span', { className: 'week-total', textContent: week ? Spending.format(week) : '' })); week = 0; };
		for (let i = 0; i < lead; i++) cells.push(el('span', { className: 'day blank' }));
		for (let dayOfMonth = 1; dayOfMonth <= days; dayOfMonth++) {
			const date = `${calendarMonth}-${String(dayOfMonth).padStart(2, '0')}`, l = byDay[date] || [], spent = totals[date] || 0;
			week += spent;
			// Where it went that day, biggest first
			const cats = {};
			for (const e of l) cats[e.category] = (cats[e.category] || 0) + e.amount;
			const order = Object.keys(cats).sort((a, b) => cats[b] - cats[a]);
			// A heat map: just the date, darker the more was spent (tap it for the details)
			const heat = spent ? Math.round(12 + 58 * Math.sqrt(spent / most)) : 0;  // square root, so small days still show
			const b = el('button', { type: 'button', className: 'day' + (date === today() ? ' today' : '') + (date === calendarPicked ? ' picked' : '') + (heat > 45 ? ' hot' : '') },
				el('span', { className: 'day-number', textContent: dayOfMonth }));
			b.style.setProperty('--heat', heat + '%');
			b.title = spent ? `${niceDate(date)}: ${Spending.format(spent)}\n` + order.map(c => `${emojiOf(c)} ${c}: ${Spending.format(cats[c])}`).join('\n') : niceDate(date);
			b.setAttribute('aria-label', spent ? `${niceDate(date)}, ${Spending.format(spent)}: ${order.join(', ')}` : `${niceDate(date)}, nothing`);
			b.addEventListener('click', () => { calendarPicked = calendarPicked === date ? '' : date; renderHistory(); });
			cells.push(b);
			if ((lead + dayOfMonth) % 7 === 0) endWeek();
		}
		if ((lead + days) % 7) { for (let i = (lead + days) % 7; i < 7; i++) cells.push(el('span', { className: 'day blank' })); endWeek(); }
		$('calendar').replaceChildren(...cells);
		$('calendar-title').textContent = monthName(calendarMonth);
		$('calendar-total').textContent = Spending.format(monthTotal);
		const l = calendarPicked.startsWith(calendarMonth) ? byDay[calendarPicked] || [] : null;
		$('calendar-day').replaceChildren(...(l ? [el('div', { className: 'day-head' }, el('h2', { textContent: niceDate(calendarPicked) }), el('span', { className: 'amount', textContent: Spending.format(Spending.total(l)) })),
			...(l.length ? l.map(e => entryRow(e)) : [el('p', { className: 'muted', textContent: 'Nothing this day.' })])] : []));
	}
	const shiftMonth = k => { const [y, m] = calendarMonth.split('-').map(Number); calendarMonth = new Date(y, m - 1 + k, 15).toLocaleDateString('en-CA').slice(0, 7); renderHistory(); };
	$('calendar-previous').addEventListener('click', () => shiftMonth(-1));
	$('calendar-next').addEventListener('click', () => shiftMonth(1));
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

	// ── A bubble above Settings until a Sheet is connected ──

	// Closing it hides it until the page is opened again
	let nudgeClosed = false;
	function showNudge() {
		$('nudge').hidden = connected() || nudgeClosed;
	}
	$('nudge-close').addEventListener('click', () => {
		nudgeClosed = true;
		$('nudge').hidden = true;
	});
	$('nudge-settings').addEventListener('click', () => $('open-settings').click());

	// ── Pop-ups ──────────────────────────────────


	// Opening a pop-up focuses the pop-up itself, so Done isn't highlighted
	const showModal = HTMLDialogElement.prototype.showModal;
	HTMLDialogElement.prototype.showModal = function () {
		showModal.call(this);
		this.tabIndex = -1;
		this.focus({ preventScroll: true });
	};

	// iPhone: keep pop-ups above the keyboard, and their header (with Done) in view
	(function () {
		const viewport = window.visualViewport;
		if (viewport) {
			// With the keyboard up, Safari shifts the page; an open pop-up is placed in what's actually
			// on screen, above the keyboard, so the box you're typing in stays visible
			const fitDialogs = () => {
				document.documentElement.style.setProperty('--vh', viewport.height + 'px');
				const keyboard = viewport.height < innerHeight - 80;
				document.querySelectorAll('dialog[open]').forEach(d => {
					if (keyboard) Object.assign(d.style, { top: viewport.offsetTop + 8 + 'px', bottom: 'auto', margin: '0 auto', maxHeight: viewport.height - 16 + 'px' });
					else Object.assign(d.style, { top: '', bottom: '', margin: '', maxHeight: '' });
					const f = d.querySelector(':focus');
					if (keyboard && f && f.matches('input, textarea, select')) { d.scrollTop = 0; f.scrollIntoView({ block: 'nearest' }); }
				});
			};
			viewport.addEventListener('resize', fitDialogs);
			viewport.addEventListener('scroll', fitDialogs);
			fitDialogs();
		}
		document.querySelectorAll('dialog').forEach(d => {
			d.addEventListener('scroll', () => { if (d.scrollTop) d.scrollTop = 0; });
			d.addEventListener('focusin', e => {
				const body = d.querySelector('.dialog-body');
				if (body && body.contains(e.target)) setTimeout(() => { d.scrollTop = 0; e.target.scrollIntoView({ block: 'nearest' }); }, 300);
			});
		});
	})();

	document.querySelectorAll('dialog').forEach(d => {
		d.querySelector('[data-close]').addEventListener('click', () => d.close());
		d.addEventListener('click', e => { if (e.target === d) d.close(); });  // tapping outside
	});
	$('open-guide').addEventListener('click', () => $('guide').showModal());

	function openSettings() {
		fillConnection();
		renderCategoryList();
		$('settings').showModal();
	}
	$('open-settings').addEventListener('click', openSettings);

	// ── The Sheet connection ─────────────────────
	// Once connected, the address and key are locked until you tap Edit.

	let editingSheet = false;
	function showConnection(message) {
		const connected = syncer.sheetOn(), locked = connected && !editingSheet;  // the Sheet itself, whichever place is chosen
		for (const id of ['sheet-url', 'sheet-key']) { $(id).readOnly = locked; $(id).classList.toggle('locked', locked); }
		$('connect').disabled = locked;
		$('edit-sheet').disabled = !connected;
		$('edit-sheet').textContent = editingSheet ? 'Cancel' : 'Edit';
		$('disconnect').hidden = !(connected && editingSheet);
		$('sheet-state').className = 'sheet-state' + (connected ? ' on' : '') + (connected && syncer.problem && syncer.problem !== 'offline' ? ' trouble' : '');
		$('sheet-state-text').textContent = !connected ? 'Not connected' : syncer.problem === 'key' ? 'Key not accepted' : syncer.problem && syncer.problem !== 'offline' ? 'Connected, but not syncing' : syncer.problem === 'offline' ? 'Connected, offline for now' : 'Sync is on';
		$('connect-status').textContent = message !== undefined ? message : connected ? $('sync-status').textContent : 'Paste in the address and key from setting up sync, then tap Save. The Guide shows how.';
	}
	function fillConnection() {
		const c = { url: data.settings.url, key: data.settings.key };
		$('sheet-url').value = c.url;
		$('sheet-key').value = c.key;
		editingSheet = false;
		showConnection();
	}
	// The Guide link in Settings opens the Guide at the Sheet setup
	document.querySelectorAll('[data-open-guide]').forEach(b => b.addEventListener('click', () => {
		$('settings').close();
		$('guide').showModal();
		const at = $(b.dataset.openGuide || 'guide-setup');
		if (at) at.scrollIntoView({ block: 'start' });
	}));
	$('edit-sheet').addEventListener('click', () => {
		if (editingSheet) return fillConnection();  // Cancel puts back what was there
		editingSheet = true;
		showConnection('Change the address or key, then tap Save.');
		$('sheet-url').focus();
	});
	$('connect').addEventListener('click', async () => {
		const url = $('sheet-url').value.trim(), key = $('sheet-key').value.trim();
		if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
			showConnection('That address doesn\u2019t look right. It starts with https://script.google.com/macros/s/ and ends with /exec.');
			return;
		}
		if (!key) { showConnection('Paste in the key too.'); return; }
		showConnection('Checking the Sheet…');
		if (!(await syncer.checkSheet(url, key))) return showConnection('Not connected. Nothing was changed in that Sheet.');  // another tracker's Sheet, and you said no
		Object.assign(data.settings, { url, key });
		keep();
		editingSheet = false;
		showConnection('Connecting…');
		await sync();
		showConnection(syncer.problem ? $('sync-status').textContent : 'Connected. Your spending is syncing.');
	});
	$('disconnect').addEventListener('click', () => {
		Object.assign(data.settings, { url: '', key: '' });
		keep();
		syncer.problem = '';
		fillConnection();
		showConnection('Sync is off on this device. Your spending stays here, and in what was already synced.');
		showSync();
	});

	// ── Categories ───────────────────────────────

	function renderCategoryList() {
		const count = {};
		for (const e of Object.values(data.entries)) count[e.category] = (count[e.category] || 0) + 1;
		$('category-list').replaceChildren(...data.categories.slice().sort((a, b) => Spending.alpha(a.name, b.name)).map(item => {
			const pencil = el('button', { type: 'button', className: 'icon-btn', innerHTML: PENCIL_ICON });
			pencil.setAttribute('aria-label', `Edit ${item.name}`);
			pencil.addEventListener('click', () => openCategory(false, item));
			const bin = el('button', { type: 'button', className: 'icon-btn', innerHTML: BIN_ICON });
			bin.setAttribute('aria-label', `Remove ${item.name}`);
			bin.addEventListener('click', () => {
				const index = data.categories.findIndex(x => x.name === item.name);  // by name: a sync may have brought a fresh copy
				if (index < 0) return;
				const [gone] = data.categories.splice(index, 1);
				queue({ type: 'categories' });
				renderCategoryList();
				renderCategories();
				sync();
				say(`Removed ${gone.name}. What's recorded under it stays.`, () => {
					if (!data.categories.some(x => x.name === gone.name)) data.categories.splice(Math.min(index, data.categories.length), 0, gone);
					queue({ type: 'categories' });
					renderCategoryList();
					renderCategories();
					sync();
					say(`${gone.name} is back.`);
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
	function showCategoryProblem(text, box) {
		$('category-status').textContent = text;
		$('category-status').classList.toggle('error', !!text);
		document.querySelectorAll('#category-form .bad').forEach(b => b.classList.remove('bad'));
		if (box) { box.classList.add('bad'); box.focus(); }
	}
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

	let pendingImport = [];
	$('import-pick').addEventListener('click', () => $('import-file').click());
	$('import-file').addEventListener('change', async () => {
		const file = $('import-file').files[0];
		$('import-file').value = '';
		if (!file) return;
		const got = Spending.fromCSV(await file.text());
		pendingImport = got.entries;
		if (got.problem || !pendingImport.length) {
			$('import-summary').textContent = got.problem || 'No purchases found in that file. The Guide shows the columns it reads.';
			$('import-go').hidden = true;
		} else {
			const dates = pendingImport.map(e => e.date).sort();
			$('import-summary').textContent = `Found ${pendingImport.length === 1 ? '1 purchase' : `${pendingImport.length} purchases`} from ${niceDate(dates[0])} to ${niceDate(dates[dates.length - 1])}, ${Spending.format(Spending.total(pendingImport))} in all.` + (got.skipped ? ` ${got.skipped} row${got.skipped === 1 ? ' was' : 's were'} skipped, with no date or amount.` : '');
			$('import-go').hidden = false;
		}
		$('settings').close();
		$('import-dialog').showModal();
	});
	$('import-go').addEventListener('click', () => {
		const now = new Date().toISOString();
		for (const p of pendingImport) {
			const category = p.category || 'Other';
			if (!data.categories.some(c => c.name.toLowerCase() === category.toLowerCase())) { data.categories.push({ emoji: '🏷️', name: category }); queue({ type: 'categories' }); }
			const name = data.categories.find(c => c.name.toLowerCase() === category.toLowerCase()).name;
			const e = { id: uuid(), date: p.date, amount: p.amount, item: p.item || name, store: p.store, category: name, about: p.about, location: p.location, lat: '', lng: '', logged: now };
			data.entries[e.id] = e;
			queue({ type: 'save', id: e.id });
		}
		const n = pendingImport.length;
		pendingImport = [];
		$('import-dialog').close();
		renderAll();
		say(`Imported ${n === 1 ? '1 purchase' : `${n} purchases`}.`);
		sync();
	});

	$('copy-script').addEventListener('click', async () => {
		const button = $('copy-script');
		try {
			const text = fetch('/assets/js/projects/2026-12b/sheet-script.gs').then(r => { if (!r.ok) throw new Error(); return r.text(); });
			// Safari needs the copy to start right at the tap, so it's given the download to wait for
			if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then(t => new Blob([t], { type: 'text/plain' })) })]);
			else await navigator.clipboard.writeText(await text);
			button.textContent = 'Copied';
		} catch (e) {
			button.textContent = 'Couldn\u2019t copy';
			open('/assets/js/projects/2026-12b/sheet-script.gs', '_blank', 'noopener');
		}
		setTimeout(() => { button.textContent = 'Copy the script'; }, 2000);
	});


	$('export').addEventListener('click', () => {
		const cell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
		const lines = [Spending.COLUMNS.map(c => c[0])].concat(Spending.sorted(data.entries).map(Spending.row));
		const link = el('a', { href: URL.createObjectURL(new Blob([lines.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' })), download: `spending-${today()}.csv` });
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 60000);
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
	addEventListener('online', sync);
	document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - data.lastSync > 60000) sync(); });
})();
