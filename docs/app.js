(function () {
	const $ = id => document.getElementById(id);
	const STORE = 'spending-tracker';
	const today = () => new Date().toLocaleDateString('en-CA');  // 2026-12-21
	const niceDate = d => new Date(d + 'T12:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: d.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric' });
	const monthName = m => new Date(m + '-15T12:00').toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
	const uuid = () => crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
	const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
	const PENCIL = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
	const BIN = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5.5M14 11v5.5"/></svg>';

	// ── What's kept on this device ───────────────
	// entries: every purchase. categories: your list. queue: changes the Sheet hasn't got yet.

	let D;
	try { D = JSON.parse(localStorage.getItem(STORE)); } catch (e) {}
	D = Object.assign({ entries: {}, categories: S.STARTERS.slice(), queue: [], lastSync: 0, subs: {}, charges: {}, added: {}, subsAt: 0 }, D || {});
	// What's saved has a version. When its shape changes, raise DATA_VERSION and upgrade older
	// data here, one version at a time (if (D.v < 2) { …; D.v = 2; }), so nothing saved is lost.
	const DATA_VERSION = 1;
	if (!(D.v >= 1)) D.v = 1;  // saved before versions were added
	if (D.v > DATA_VERSION) console.warn('Saved by a newer version of this tool; it may not all show here.');
	D.added = D.added || {};
	D.settings = Object.assign({ url: '', key: '' }, D.settings || {});
	const SUBS = typeof SUB !== 'undefined';  // the Subscription Tracker's file loaded: renewals can be added
	const keep = () => { try { localStorage.setItem(STORE, JSON.stringify(D)); } catch (e) { say('This device is out of room, so this wasn\u2019t saved.'); } };

	function queue(op) {
		// A newer change to the same thing replaces the older one
		D.queue = D.queue.filter(o => !(!o.id && o.type === op.type) && !(o.id && o.id === op.id));
		D.queue.push(op);
		keep();
	}

	// ── Syncing with the Sheet ───────────────────

	let syncing = false, again = false, problem = '';
	const connected = () => !!(D.settings.url && D.settings.key);
	const headers = cols => cols.map(c => c[0]), formats = cols => cols.map(c => c[1]);

	function toSheet(op) {
		if (op.type === 'save') return D.entries[op.id] && { action: 'save', table: S.SPENDING, headers: headers(S.COLUMNS), formats: formats(S.COLUMNS), rows: [S.row(D.entries[op.id])] };
		if (op.type === 'delete') return { action: 'delete', table: S.SPENDING, id: 'Entry ID', ids: [op.id] };
		if (op.type === 'charge') return SUBS && { action: 'save', table: SUB.CHARGES, headers: headers(SUB.CHARGE_COLUMNS), formats: formats(SUB.CHARGE_COLUMNS), rows: [[op.sub, D.charges[op.sub], JSON.stringify(D.added[op.sub] || {})]] };
		if (op.type === 'categories') return { action: 'replace', table: S.CATEGORIES, headers: headers(S.CATEGORY_COLUMNS), formats: formats(S.CATEGORY_COLUMNS), rows: D.categories.map(c => [c.emoji, c.name]) };
	}

	// Tells apart being offline from the Sheet not answering (a wrong address, or not shared with Anyone)
	const reach = (url, options) => fetch(url, options).catch(() => { throw new Error(navigator.onLine ? 'unreachable' : 'offline'); });
	async function sync() {
		if (!connected()) return showSync();
		if (syncing) { again = true; return; }
		syncing = true;
		problem = '';
		showSync();
		const sent = D.queue.slice();
		try {
			const answer = await reach(D.settings.url, {
				method: 'POST',  // sent as plain text, which Google's servers accept from any site
				body: JSON.stringify({ key: D.settings.key, ops: sent.map(toSheet).filter(Boolean), pull: [S.SPENDING, S.CATEGORIES].concat(SUBS ? [SUB.TABLE, SUB.CHARGES] : []) }),
			}).then(r => r.json());
			if (!answer.ok) throw new Error(answer.error === 'key' ? 'key' : 'sheet: ' + answer.error);
			D.queue = D.queue.filter(op => !sent.includes(op));
			// What the Sheet has, with any changes made while this was happening on top
			const fresh = S.fromTable(answer.tables[S.SPENDING]);
			for (const op of D.queue) {
				if (op.type === 'save' && D.entries[op.id]) fresh[op.id] = D.entries[op.id];
				if (op.type === 'delete') delete fresh[op.id];
			}
			D.entries = fresh;
			const list = S.categoriesFrom(answer.tables[S.CATEGORIES]);
			if (list.length && !D.queue.some(op => op.type === 'categories')) D.categories = list;
			else if (!list.length) { queue({ type: 'categories' }); again = true; }
			// Subscriptions, and how far their renewals have been added (the later date wins)
			if (SUBS) {
				D.subs = SUB.fromTable(answer.tables[SUB.TABLE]);
				D.subsAt = Date.now();
				const done = SUB.chargesFrom(answer.tables[SUB.CHARGES]);
				for (const k in done.through) {
					if (D.queue.some(op => op.id === 'charge:' + k)) continue;  // this device's newer note goes up next
					if (!(D.charges[k] >= done.through[k])) D.charges[k] = done.through[k];
					D.added[k] = Object.assign({}, D.added[k] || {}, done.added[k] || {});
				}
			}
			D.lastSync = Date.now();
			keep();
			renderAll();
			setTimeout(addRenewals);
		} catch (err) {
			problem = err instanceof SyntaxError ? 'not data' : err.message || 'something went wrong';  // SyntaxError: a web page came back, not data
			if (!['key', 'offline', 'unreachable', 'not data'].includes(problem)) console.error(err);
		} finally {
			syncing = false;
			showSync();
			if (again) { again = false; sync(); }
		}
	}

	function showSync() {
		if (window.Safety) Safety.report({ connected: connected(), waiting: D.queue.length, problem, retry: sync });  // warns at the top if changes are stuck
		const waiting = D.queue.length, changes = waiting === 1 ? '1 change' : `${waiting} changes`;
		let text;
		if (!connected()) text = 'Saved on this device only. Turn on sync in Settings.';
		else if (syncing) text = 'Syncing…';
		else if (problem === 'key') text = 'Not syncing: the key is wrong. Check it in Settings.';
		else if (problem === 'not data') text = 'Not syncing: the address sent back a web page, not data. Check that it ends in /exec and the script is deployed with access for Anyone.';
		else if (problem === 'unreachable') text = 'Couldn\u2019t sync. Check the address in Settings, and that the script is deployed with access for Anyone.';
		else if (problem === 'offline') text = waiting ? `Offline. ${changes} will sync when you're back online.` : 'Offline. Showing what\u2019s on this device.';
		else if (problem) text = `Couldn't sync: ${problem}.`;
		else text = waiting ? `${changes} waiting to sync.` : 'Synced.';
		$('sync').textContent = text;
		showNudge();
	}

	// ── Views ────────────────────────────────────

	const view = () => document.querySelector('[name=view]:checked').value;
	function showView() {
		for (const v of ['log', 'history', 'totals']) $('view-' + v).hidden = view() !== v;
		if (view() === 'history') renderHistory();
		if (view() === 'totals') renderTotals();
	}
	document.querySelectorAll('[name=view]').forEach(r => r.addEventListener('change', showView));

	// A category's emoji; one that's been removed from the list gets a plain tag
	const emojiOf = name => (D.categories.find(c => c.name === name) || { emoji: '🏷️' }).emoji;
	const catLabel = name => `${emojiOf(name)} ${name || 'No category'}`;

	// ── Subscription renewals ────────────────────
	// Each renewal from the Subscription Tracker goes in on its date, once. The last one added
	// is noted in the Sheet, so one you delete isn't added again, on any device.

	function subscriptions() {
		const here = SUB.onDevice();  // the Subscription Tracker on this device, if it's newer than the last sync
		const list = here && here.subs && (!connected() || (here.queue || []).length || (here.lastSync || 0) > D.subsAt) ? here.subs : D.subs || {};
		return Object.values(list).map(s => SUB.tidy(Object.assign({}, s)));
	}
	let adding = false;
	async function addRenewals() {
		if (adding || !SUBS) return;
		adding = true;
		const added = [];
		let changed = 0;
		const entryFor = async (s, d) => {
			const p = SUB.payment(s, d), amount = await SUB.cadOn(s, d);
			const conv = s.currency !== 'CAD' && p.cad === '' ? `${SUB.money(p.amount, s.currency)} at ${(amount / p.amount).toFixed(4)}` : s.currency !== 'CAD' ? SUB.money(p.amount, s.currency) : '';
			return { amount, about: [p.note, conv].filter(Boolean).join(' · ') };
		};
		try {
			for (const s of subscriptions()) {
				if (!s.toSpending) continue;
				const seen = D.added[s.id] || (D.added[s.id] = {});
				let noted = false;
				// Payments already added that have changed since (a discount, or not charged)
				for (const d of Object.keys(seen)) {
					const p = SUB.payment(s, d), now = SUB.sig(p);
					if (now === seen[d]) continue;
					const id = `sub-${s.id}-${d}`, e = D.entries[id], wasSkipped = String(seen[d]).startsWith('skip');
					if (p.skip) {
						if (e) { delete D.entries[id]; queue({ type: 'delete', id }); changed++; }
					} else if (e || wasSkipped) {
						let got;
						try { got = await entryFor(s, d); } catch (err) { continue; }
						D.entries[id] = Object.assign(e || { id, date: d, item: s.service, store: s.company || '', category: s.category || 'Other', location: '', lat: '', lng: '', logged: new Date().toISOString() }, got);
						queue({ type: 'save', id });
						changed++;
					}
					seen[d] = now;
					noted = true;
				}
				// New renewals, up to today
				const from = D.charges[s.id] && D.charges[s.id] > (s.spendFrom || '') ? D.charges[s.id] : s.spendFrom;
				for (const p of SUB.renewals(s, from, today()).map(d => SUB.payment(s, d))) {
					const id = `sub-${s.id}-${p.date}`;
					if (!p.skip && !D.entries[id]) {
						let got;
						try { got = await entryFor(s, p.date); } catch (err) { break; }  // no exchange rate yet (offline): try again next time
						D.entries[id] = Object.assign({ id, date: p.date, item: s.service, store: s.company || '', category: s.category || 'Other', location: '', lat: '', lng: '', logged: new Date().toISOString() }, got);
						queue({ type: 'save', id });
						added.push(s.service);
					}
					seen[p.date] = SUB.sig(p);
					D.charges[s.id] = p.date;
					noted = true;
				}
				if (noted) queue({ type: 'charge', id: 'charge:' + s.id, sub: s.id });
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
	const fromSub = e => e.id.startsWith('sub-');

	// ── Messages ─────────────────────────────────

	// Messages pop up at the bottom for a few seconds, longer if there's more to read; a deletion offers Undo.
	let toastTimer;
	function say(text, undo) {
		if (!text) return;  // nothing to say: let any message finish on its own
		const t = $('toast');
		clearTimeout(toastTimer);
		$('toast-text').textContent = text;
		$('toast-undo').hidden = !undo;
		$('toast-undo').onclick = () => { hide(); undo(); };
		// An open pop-up blocks taps outside it, so the toast goes inside the top one (or back under the page)
		const host = [...document.querySelectorAll('dialog[open]')].pop() || $('toast-home');
		if (t.parentElement !== host) { t.classList.remove('show'); host.append(t); }
		requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('show')));
		const hide = () => t.classList.remove('show');
		toastTimer = setTimeout(hide, Math.min(8000, (undo ? 6000 : 3000) + text.length * 30));
	}

	// ── Log ──────────────────────────────────────

	let editing = null, cat = '', allCats = false, lat = '', lng = '';
	const MANY = 12, RECENT = 8;  // with 12 or more categories, show the 8 most recent until expanded

	// Your 8 most recently used categories, newest first (topped up A to Z if you've used fewer),
	// or all of them A to Z
	function recentCats() {
		const last = {};
		for (const e of Object.values(D.entries)) {
			const k = e.date + '|' + e.logged;
			if (e.category && !(last[e.category] >= k)) last[e.category] = k;
		}
		const all = D.categories.map(c => c.name);
		const used = all.filter(n => last[n]).sort((a, b) => last[b].localeCompare(last[a]));
		return used.concat(all.filter(n => !last[n]).sort(S.alpha)).slice(0, RECENT);
	}
	function renderCats() {
		const box = $('cats');
		const many = D.categories.length >= MANY;
		const names = many && !allCats ? recentCats() : D.categories.map(c => c.name).sort(S.alpha);
		if (cat && !names.includes(cat)) names.push(cat);  // one that's picked stays in view, even if it's been removed
		const newBtn = el('button', { type: 'button', className: 'new-cat', textContent: '+ New' });
		newBtn.setAttribute('aria-label', 'New category');
		newBtn.addEventListener('click', () => openCat(true));
		box.replaceChildren(newBtn, ...names.map(name => {
			const input = el('input', { type: 'radio', name: 'cat', value: name, checked: name === cat });
			// Tapping the picked one again un-picks it
			input.addEventListener('click', () => {
				if (cat === name) { input.checked = false; cat = ''; } else cat = name;
			});
			return el('label', {}, input, el('span', { textContent: `${emojiOf(name)}\u2002${name}` }));
		}), ...(many ? [(() => {
			const b = el('button', { type: 'button', className: 'all-cats', innerHTML: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="${allCats ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'}"/></svg>${allCats ? 'Collapse' : 'Expand'}` });
			b.setAttribute('aria-expanded', String(allCats));
			b.addEventListener('click', toggleCats);
			return b;
		})()] : []));
	}
	function toggleCats() {
		allCats = !allCats;
		renderCats();
	}
	function setCat(name) {
		cat = name || '';
		document.querySelectorAll('[name=cat]').forEach(r => { r.checked = r.value === cat; });
	}

	// What you've bought and where, most used first, for the boxes to suggest
	function renderSuggestions() {
		const count = key => {
			const n = {};
			for (const e of Object.values(D.entries)) if (e[key]) n[e[key]] = (n[e[key]] || 0) + 1;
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
		const last = S.sorted(D.entries).find(e => e.item.toLowerCase() === item);
		if (!last) return;
		if (!cat) setCat(last.category);
		if (!$('store').value.trim() && last.store) $('store').value = last.store;
	});

	function clearForm() {
		editing = null;
		for (const id of ['amount', 'item', 'store', 'about', 'location']) $(id).value = '';
		lat = lng = '';
		$('locate-status').textContent = '';
		allCats = false;
		setCat('');
		$('editing').hidden = true;
		$('delete').hidden = true;
		$('save').textContent = 'Add';
		renderCats();
	}

	function edit(id) {
		const e = D.entries[id];
		if (!e) return;
		editing = id;
		cat = e.category;
		renderCats();
		$('date').value = e.date;
		$('amount').value = e.amount.toFixed(2);
		$('item').value = e.item;
		$('store').value = e.store;
		$('about').value = e.about;
		$('location').value = e.location || '';
		lat = e.lat ?? ''; lng = e.lng ?? '';
		$('locate-status').textContent = '';
		$('editing-name').textContent = `${e.item || e.category}, ${niceDate(e.date)}`;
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
		const amount = S.num($('amount').value), item = $('item').value.trim().replace(/\s+/g, ' ');
		if (amount === '' || amount <= 0) { $('amount').focus(); return say('Fill in the amount first.'); }
		if (!item) { $('item').focus(); return say('Fill in what you bought.'); }
		if (!cat) return say('Pick a category.');
		const old = editing && D.entries[editing];
		const entry = {
			id: editing || uuid(), date: $('date').value || today(), amount: S.cents(amount), item,
			store: $('store').value.trim().replace(/\s+/g, ' '), category: cat, about: $('about').value.trim(),
			...(() => { const place = $('location').value.trim().replace(/\s+/g, ' '); return { location: place, lat: place ? lat : '', lng: place ? lng : '' }; })(),
			logged: old ? old.logged : new Date().toISOString(),
		};
		if (old && same(old, entry)) { clearForm(); renderDay(); return; }  // nothing changed: just close it
		D.entries[entry.id] = entry;
		queue({ type: 'save', id: entry.id });
		say(old ? 'Changes saved.' : `Added ${S.fmt(entry.amount)}, ${entry.item}.`);
		clearForm();
		renderAll();
		sync();
	});
	$('cancel-edit').addEventListener('click', () => { clearForm(); renderDay(); });
	$('delete').addEventListener('click', () => {
		const e = D.entries[editing];
		if (!e) return;
		delete D.entries[e.id];
		queue({ type: 'delete', id: e.id });
		clearForm();
		renderAll();
		sync();
		say(`Deleted ${e.item}, ${S.fmt(e.amount)}.`, () => {  // Undo puts it back as it was
			D.entries[e.id] = e;
			queue({ type: 'save', id: e.id });
			renderAll();
			sync();
			say(`${e.item} is back.`);
		});
	});
	$('date').addEventListener('change', renderDay);

	// One purchase in a list: emoji, what and where, the amount, and a pencil
	function entryRow(e, withDate) {
		const pencil = el('button', { type: 'button', className: 'icon-btn', innerHTML: PENCIL });
		pencil.setAttribute('aria-label', `Edit ${e.item}, ${niceDate(e.date)}`);
		pencil.addEventListener('click', () => edit(e.id));
		const where = [withDate ? niceDate(e.date) : '', e.store, e.category, fromSub(e) ? 'Subscription' : ''].filter(Boolean).join(' · ');
		return el('div', { className: 'spend' + (e.id === editing ? ' is-editing' : '') },
			el('span', { className: 'emo', textContent: emojiOf(e.category), title: e.category }),
			el('div', {}, el('b', { textContent: e.item || e.category }), el('span', { className: 'muted', textContent: where }),
				...placeLine(e), ...(e.about ? [el('span', { className: 'about', textContent: e.about })] : [])),
			el('span', { className: 'amt', textContent: S.fmt(e.amount) }),
			pencil);
	}

	// Beside the form: the day's spending, and the month so far
	function renderDay() {
		const d = $('date').value || today(), list = S.sorted(D.entries).filter(e => e.date === d);
		const month = S.summary(D.entries, d.slice(0, 7) + '-01', d.slice(0, 7) + '-31').total;
		$('day').replaceChildren(
			el('div', { className: 'day-head' }, el('h2', { textContent: d === today() ? 'Today' : niceDate(d) }), el('span', { className: 'amt', textContent: S.fmt(S.total(list)) })),
			...(list.length ? list.map(e => entryRow(e)) : [el('p', { className: 'muted', textContent: 'Nothing yet.' })]),
			el('p', { className: 'muted month-so-far', textContent: `${monthName(d.slice(0, 7)).split(' ')[0]} so far: ${S.fmt(month)}` }));
	}

	// ── History ──────────────────────────────────

	let shown = 60;
	function renderHistory() {
		const names = [...new Set(D.categories.map(c => c.name).concat(Object.values(D.entries).map(e => e.category).filter(Boolean)))].sort(S.alpha);
		const was = $('q-cat').value;
		$('q-cat').replaceChildren(el('option', { value: '', textContent: 'All categories' }), ...names.map(n => el('option', { value: n, textContent: catLabel(n) })));
		$('q-cat').value = names.includes(was) ? was : '';
		const words = $('q').value, only = $('q-cat').value, list = S.search(D.entries, words, only);
		$('found').textContent = words.trim() || only ? `${list.length === 1 ? '1 found' : `${list.length} found`} · ${S.fmt(S.total(list))}` : '';
		const out = [];
		let month = '';
		const monthTotals = {};
		for (const e of list) monthTotals[e.date.slice(0, 7)] = (monthTotals[e.date.slice(0, 7)] || 0) + e.amount;
		for (const e of list.slice(0, shown)) {
			if (e.date.slice(0, 7) !== month) {
				month = e.date.slice(0, 7);
				out.push(el('div', { className: 'month-head' }, el('h2', { textContent: monthName(month) }), el('span', { className: 'amt', textContent: S.fmt(monthTotals[month]) })));
			}
			out.push(entryRow(e, true));
		}
		$('history').replaceChildren(...(out.length ? out : [el('p', { className: 'muted', textContent: Object.keys(D.entries).length ? 'Nothing matches.' : 'Nothing recorded yet.' })]));
		$('more').hidden = list.length <= shown;
		const asCal = histMode() === 'calendar';
		$('hist-list').hidden = asCal;
		$('hist-cal').hidden = !asCal;
		if (asCal) renderCal(list);
	}
	// History as a calendar: a month at a time, of what the search and category show
	let calMonth = today().slice(0, 7), calPicked = '';
	const histMode = () => document.querySelector('[name=hist]:checked').value;
	const short = n => n >= 1000 ? `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `$${Math.round(n)}`;
	function renderCal(list) {
		const [y, m] = calMonth.split('-').map(Number), days = new Date(y, m, 0).getDate(), lead = new Date(y, m - 1, 1).getDay();
		const byDay = {};
		for (const e of list) if (e.date.startsWith(calMonth)) (byDay[e.date] = byDay[e.date] || []).push(e);
		const totals = Object.fromEntries(Object.entries(byDay).map(([d, l]) => [d, S.total(l)]));
		const top = Math.max(0, ...Object.values(totals)), monthTotal = S.total(Object.values(byDay).flat());
		const cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => el('span', { className: 'dow', textContent: d }));
		cells.push(el('span', { className: 'dow wk', textContent: 'Week' }));
		let week = 0;
		const endWeek = () => { cells.push(el('span', { className: 'wk', textContent: week ? S.fmt(week) : '' })); week = 0; };
		for (let i = 0; i < lead; i++) cells.push(el('span', { className: 'day out' }));
		for (let n = 1; n <= days; n++) {
			const d = `${calMonth}-${String(n).padStart(2, '0')}`, l = byDay[d] || [], t = totals[d] || 0;
			week += t;
			// Where it went that day, biggest first
			const cats = {};
			for (const e of l) cats[e.category] = (cats[e.category] || 0) + e.amount;
			const order = Object.keys(cats).sort((a, b) => cats[b] - cats[a]);
			const heat = t ? Math.round(12 + 58 * Math.sqrt(t / top)) : 0;  // square root, so small days still show
			const b = el('button', { type: 'button', className: 'day' + (d === today() ? ' today' : '') + (d === calPicked ? ' picked' : '') + (heat > 45 ? ' hot' : '') },
				el('span', { className: 'n', textContent: n }),
				el('span', { className: 'e' }, ...order.slice(0, 2).map(c => emojiOf(c)), ...(order.length > 2 ? [el('span', { className: 'wide', textContent: order.slice(2, 4).map(emojiOf).join('') })] : [])),
				el('span', { className: 't' }, ...(t ? [el('span', { className: 'wide', textContent: S.fmt(t) }), el('span', { className: 'narrow', textContent: short(t) })] : [])));
			b.style.setProperty('--heat', heat + '%');
			b.title = t ? `${niceDate(d)}: ${S.fmt(t)}\n` + order.map(c => `${emojiOf(c)} ${c}: ${S.fmt(cats[c])}`).join('\n') : niceDate(d);
			b.setAttribute('aria-label', t ? `${niceDate(d)}, ${S.fmt(t)}: ${order.join(', ')}` : `${niceDate(d)}, nothing`);
			b.addEventListener('click', () => { calPicked = calPicked === d ? '' : d; renderHistory(); });
			cells.push(b);
			if ((lead + n) % 7 === 0) endWeek();
		}
		if ((lead + days) % 7) { for (let i = (lead + days) % 7; i < 7; i++) cells.push(el('span', { className: 'day out' })); endWeek(); }
		$('cal').replaceChildren(...cells);
		$('cal-title').textContent = monthName(calMonth);
		$('cal-total').textContent = S.fmt(monthTotal);
		const l = calPicked.startsWith(calMonth) ? byDay[calPicked] || [] : null;
		$('cal-day').replaceChildren(...(l ? [el('div', { className: 'day-head' }, el('h2', { textContent: niceDate(calPicked) }), el('span', { className: 'amt', textContent: S.fmt(S.total(l)) })),
			...(l.length ? l.map(e => entryRow(e)) : [el('p', { className: 'muted', textContent: 'Nothing this day.' })])] : []));
	}
	const shiftMonth = k => { const [y, m] = calMonth.split('-').map(Number); calMonth = new Date(y, m - 1 + k, 15).toLocaleDateString('en-CA').slice(0, 7); renderHistory(); };
	$('cal-prev').addEventListener('click', () => shiftMonth(-1));
	$('cal-next').addEventListener('click', () => shiftMonth(1));
	document.querySelectorAll('[name=hist]').forEach(r => r.addEventListener('change', renderHistory));

	$('q').addEventListener('input', () => { shown = 60; renderHistory(); });
	$('q-cat').addEventListener('change', () => { shown = 60; renderHistory(); });
	$('more').addEventListener('click', () => { shown += 60; renderHistory(); });

	// ── Totals ───────────────────────────────────

	function renderTotals() {
		const t = today(), m = t.slice(0, 7), y = t.slice(0, 4);
		const stat = (label, value, note) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: value }), ...(note ? [el('span', { className: 'muted', textContent: note })] : []));
		$('glance').replaceChildren(
			stat('Today', S.fmt(S.summary(D.entries, t, t).total)),
			stat('This month', S.fmt(S.summary(D.entries, m + '-01', m + '-31').total)),
			stat('This year', S.fmt(S.summary(D.entries, y + '-01-01', y + '-12-31').total)));

		const span = document.querySelector('[name=span]:checked').value;
		const dates = Object.values(D.entries).map(e => e.date).concat([t]);
		const options = [...new Set(dates.map(d => span === 'month' ? d.slice(0, 7) : d.slice(0, 4)))].sort().reverse();
		const was = $('t-when').value;
		$('t-when').replaceChildren(...options.map(o => el('option', { value: o, textContent: span === 'month' ? monthName(o) : o })));
		$('t-when').value = options.includes(was) ? was : options[0];
		const when = $('t-when').value;
		const from = span === 'month' ? when + '-01' : when + '-01-01', to = span === 'month' ? when + '-31' : when + '-12-31';
		const s = S.summary(D.entries, from, to);

		// Days so far in that month or year, for the daily average
		const end = to < t ? new Date(span === 'month' ? new Date(when + '-01T12:00').getFullYear() : +when, span === 'month' ? new Date(when + '-01T12:00').getMonth() + 1 : 12, 0) : new Date(t + 'T12:00');
		const days = Math.max(1, Math.round((end - new Date(from + 'T12:00')) / 864e5) + 1);
		$('t-stats').replaceChildren(
			stat('Total', S.fmt(s.total), `${s.list.length === 1 ? '1 purchase' : `${s.list.length} purchases`}`),
			stat('Daily average', S.fmt(s.total / days), `over ${days === 1 ? '1 day' : `${days} days`}`),
			stat('Biggest day', s.biggest ? S.fmt(s.biggest[1]) : '—', s.biggest ? niceDate(s.biggest[0]) : ''));

		// A bar for each day of the month, or each month of the year
		let bars;
		if (span === 'month') {
			const n = new Date(new Date(when + '-01T12:00').getFullYear(), new Date(when + '-01T12:00').getMonth() + 1, 0).getDate();
			bars = Array.from({ length: n }, (_, i) => { const d = `${when}-${String(i + 1).padStart(2, '0')}`; return [String(i + 1), s.byDay[d] || 0, niceDate(d), (i + 1) % 5 === 1 || i + 1 === n]; });
			$('t-bars-title').textContent = 'Each day';
		} else {
			bars = Array.from({ length: 12 }, (_, i) => { const k = `${when}-${String(i + 1).padStart(2, '0')}`; const name = new Date(k + '-15T12:00').toLocaleDateString('en-CA', { month: 'short' }); return [name.slice(0, 1), s.byMonth[k] || 0, monthName(k), true]; });
			$('t-bars-title').textContent = 'Each month';
		}
		const top = Math.max(...bars.map(b => b[1]), 1);
		$('t-bars').className = 'columns' + (span === 'month' ? ' days' : '');
		$('t-bars').replaceChildren(...bars.map(([label, v, title, showLabel]) => {
			const col = el('div', { className: 'col', title: `${title}: ${S.fmt(v)}` },
				el('span', { className: 'fill', style: `height: ${Math.max(v ? 2 : 0, v / top * 100)}%` }),
				el('span', { className: 'lab', textContent: showLabel ? label : '' }));
			col.setAttribute('aria-label', `${title}: ${S.fmt(v)}`);
			return col;
		}));

		// Where it went
		const cats = Object.entries(s.byCat).sort((a, b) => b[1] - a[1]);
		$('t-cats').className = 'bars';
		$('t-cats').replaceChildren(...(cats.length ? cats.map(([name, v]) => el('div', { className: 'bar-row' },
			el('span', { className: 'emo', textContent: emojiOf(name) }),
			el('div', {}, el('div', { className: 'bar-top' }, el('span', { textContent: name }), el('span', { className: 'amt', textContent: `${S.fmt(v)} · ${Math.round(v / s.total * 100)}%` })),
				el('div', { className: 'meter' }, el('span', { style: `width: ${v / cats[0][1] * 100}%` }))))) : [el('p', { className: 'muted', textContent: 'Nothing recorded then.' })]));
	}
	document.querySelectorAll('[name=span]').forEach(r => r.addEventListener('change', () => { $('t-when').value = ''; renderTotals(); }));
	$('t-when').addEventListener('change', renderTotals);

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
		const vv = window.visualViewport;
		if (vv) {
			// With the keyboard up, Safari shifts the page; an open pop-up is placed in what's actually
			// on screen, above the keyboard, so the box you're typing in stays visible
			const fit = () => {
				document.documentElement.style.setProperty('--vh', vv.height + 'px');
				const keyboard = vv.height < innerHeight - 80;
				document.querySelectorAll('dialog[open]').forEach(d => {
					if (keyboard) Object.assign(d.style, { top: vv.offsetTop + 8 + 'px', bottom: 'auto', margin: '0 auto', maxHeight: vv.height - 16 + 'px' });
					else Object.assign(d.style, { top: '', bottom: '', margin: '', maxHeight: '' });
					const f = d.querySelector(':focus');
					if (keyboard && f && f.matches('input, textarea, select')) { d.scrollTop = 0; f.scrollIntoView({ block: 'nearest' }); }
				});
			};
			vv.addEventListener('resize', fit);
			vv.addEventListener('scroll', fit);
			fit();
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
		renderCatList();
		$('settings').showModal();
	}
	$('open-settings').addEventListener('click', openSettings);

	// ── The Sheet connection ─────────────────────
	// Once connected, the address and key are locked until you tap Edit.

	let editingSheet = false;
	function showConnection(message) {
		const on = connected(), locked = on && !editingSheet;
		for (const id of ['url', 'key']) { $(id).readOnly = locked; $(id).classList.toggle('locked', locked); }
		$('connect').disabled = locked;
		$('edit-sheet').disabled = !on;
		$('edit-sheet').textContent = editingSheet ? 'Cancel' : 'Edit';
		$('disconnect').hidden = !(on && editingSheet);
		$('sheet-state').className = 'sheet-state' + (on ? ' on' : '') + (on && problem && problem !== 'offline' ? ' trouble' : '');
		$('sheet-state-text').textContent = !on ? 'Not connected' : problem === 'key' ? 'Key not accepted' : problem && problem !== 'offline' ? 'Connected, but not syncing' : problem === 'offline' ? 'Connected, offline for now' : 'Sync is on';
		$('connect-status').textContent = message !== undefined ? message : on ? $('sync').textContent : 'Paste in the address and key from setting up sync, then tap Save. The Guide shows how.';
	}
	function fillConnection() {
		const c = { url: D.settings.url, key: D.settings.key };
		$('url').value = c.url;
		$('key').value = c.key;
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
		$('url').focus();
	});
	$('connect').addEventListener('click', async () => {
		const url = $('url').value.trim(), key = $('key').value.trim();
		if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
			showConnection('That address doesn\u2019t look right. It starts with https://script.google.com/macros/s/ and ends with /exec.');
			return;
		}
		if (!key) { showConnection('Paste in the key too.'); return; }
		Object.assign(D.settings, { url, key });
		keep();
		editingSheet = false;
		showConnection('Connecting…');
		await sync();
		showConnection(problem ? $('sync').textContent : 'Connected. Your spending is syncing.');
	});
	$('disconnect').addEventListener('click', () => {
		Object.assign(D.settings, { url: '', key: '' });
		keep();
		problem = '';
		fillConnection();
		showConnection('Sync is off on this device. Your spending stays here, and in what was already synced.');
		showSync();
	});

	// ── Categories ───────────────────────────────

	function renderCatList() {
		const count = {};
		for (const e of Object.values(D.entries)) count[e.category] = (count[e.category] || 0) + 1;
		$('cat-list').replaceChildren(...D.categories.slice().sort((a, b) => S.alpha(a.name, b.name)).map(c => {
			const pencil = el('button', { type: 'button', className: 'icon-btn', innerHTML: PENCIL });
			pencil.setAttribute('aria-label', `Edit ${c.name}`);
			pencil.addEventListener('click', () => openCat(false, c));
			const bin = el('button', { type: 'button', className: 'icon-btn', innerHTML: BIN });
			bin.setAttribute('aria-label', `Remove ${c.name}`);
			bin.addEventListener('click', () => {
				const at = D.categories.findIndex(x => x.name === c.name);  // by name: a sync may have brought a fresh copy
				if (at < 0) return;
				const [gone] = D.categories.splice(at, 1);
				queue({ type: 'categories' });
				renderCatList();
				renderCats();
				sync();
				say(`Removed ${gone.name}. What's recorded under it stays.`, () => {
					if (!D.categories.some(x => x.name === gone.name)) D.categories.splice(Math.min(at, D.categories.length), 0, gone);
					queue({ type: 'categories' });
					renderCatList();
					renderCats();
					sync();
					say(`${gone.name} is back.`);
				});
			});
			const n = count[c.name] || 0;
			return el('div', { className: 'list-item' },
				el('span', { className: 'cat-name' }, el('span', { className: 'emo', textContent: c.emoji }), el('span', {}, c.name, el('span', { className: 'muted cat-count', textContent: n ? (n === 1 ? '1 purchase' : `${n} purchases`) : '' }))),
				el('span', { className: 'item-buttons' }, pencil, bin));
		}));
	}

	// One pop-up for adding a category and for editing one. Renaming moves everything
	// recorded under the old name. It remembers the category by name, since a sync can
	// bring a fresh copy of the list while it's open.
	let catFromPicker = false, changing = null;
	function openCat(fromPicker, c) {
		catFromPicker = fromPicker;
		changing = c ? c.name : null;
		$('cat-title').textContent = c ? 'Edit category' : 'New category';
		$('cat-go').textContent = c ? 'Save' : 'Add';
		$('cat-emoji').value = c ? c.emoji : '';
		$('cat-name').value = c ? c.name : '';
		catProblem('');
		$('cat-dialog').showModal();
		if (!c) $('cat-emoji').focus();
	}
	function catProblem(text, box) {
		$('cat-status').textContent = text;
		$('cat-status').classList.toggle('error', !!text);
		document.querySelectorAll('#cat-form .bad').forEach(b => b.classList.remove('bad'));
		if (box) { box.classList.add('bad'); box.focus(); }
	}
	$('add-cat').addEventListener('click', () => openCat(false));
	$('cat-form').addEventListener('submit', e => {
		e.preventDefault();
		const emoji = $('cat-emoji').value.trim(), name = $('cat-name').value.trim().replace(/\s+/g, ' ');
		if (!S.oneEmoji(emoji)) return catProblem('Pick one emoji, like 🛒 or ☕. On a phone, the emoji key is on the keyboard.', $('cat-emoji'));
		if (!name) return catProblem('Give it a name.', $('cat-name'));
		if (D.categories.some(x => x.name.toLowerCase() === name.toLowerCase() && x.name !== changing)) return catProblem('There\u2019s already a category with that name.', $('cat-name'));
		let said;
		if (changing) {
			const c = D.categories.find(x => x.name === changing);
			if (!c) return catProblem('That category was removed on another device.');
			if (c.emoji === emoji && c.name === name) { $('cat-dialog').close(); return; }  // nothing changed
			if (name !== c.name) {
				// Rename: everything recorded under the old name moves to the new one
				for (const x of Object.values(D.entries)) if (x.category === c.name) { x.category = name; queue({ type: 'save', id: x.id }); }
				if (cat === c.name) cat = name;
				said = `Renamed ${c.name} to ${name}.`;
			} else said = `Saved ${name}.`;
			Object.assign(c, { emoji, name });
		} else {
			D.categories.push({ emoji, name });
			said = `Added ${emoji} ${name}.`;
			if (catFromPicker) cat = name;
		}
		queue({ type: 'categories' });
		$('cat-dialog').close();
		renderAll();
		renderCatList();
		say(said);
		sync();
	});
	$('cat-emoji').addEventListener('input', () => { if ($('cat-emoji').classList.contains('bad')) catProblem(''); });

	// ── Import ───────────────────────────────────

	let pending = [];
	$('import').addEventListener('click', () => $('import-file').click());
	$('import-file').addEventListener('change', async () => {
		const file = $('import-file').files[0];
		$('import-file').value = '';
		if (!file) return;
		const got = S.fromCSV(await file.text());
		pending = got.entries;
		if (got.problem || !pending.length) {
			$('import-summary').textContent = got.problem || 'No purchases found in that file. The Guide shows the columns it reads.';
			$('import-go').hidden = true;
		} else {
			const dates = pending.map(e => e.date).sort();
			$('import-summary').textContent = `Found ${pending.length === 1 ? '1 purchase' : `${pending.length} purchases`} from ${niceDate(dates[0])} to ${niceDate(dates[dates.length - 1])}, ${S.fmt(S.total(pending))} in all.` + (got.skipped ? ` ${got.skipped} row${got.skipped === 1 ? ' was' : 's were'} skipped, with no date or amount.` : '');
			$('import-go').hidden = false;
		}
		$('settings').close();
		$('importer').showModal();
	});
	$('import-go').addEventListener('click', () => {
		const now = new Date().toISOString();
		for (const p of pending) {
			const category = p.category || 'Other';
			if (!D.categories.some(c => c.name.toLowerCase() === category.toLowerCase())) { D.categories.push({ emoji: '🏷️', name: category }); queue({ type: 'categories' }); }
			const name = D.categories.find(c => c.name.toLowerCase() === category.toLowerCase()).name;
			const e = { id: uuid(), date: p.date, amount: p.amount, item: p.item || name, store: p.store, category: name, about: p.about, location: p.location, lat: '', lng: '', logged: now };
			D.entries[e.id] = e;
			queue({ type: 'save', id: e.id });
		}
		const n = pending.length;
		pending = [];
		$('importer').close();
		renderAll();
		say(`Imported ${n === 1 ? '1 purchase' : `${n} purchases`}.`);
		sync();
	});

	$('copy-script').addEventListener('click', async () => {
		const button = $('copy-script');
		try {
			const text = fetch('/assets/tools/2026-12/sheet-script.gs').then(r => { if (!r.ok) throw new Error(); return r.text(); });
			// Safari needs the copy to start right at the tap, so it's given the download to wait for
			if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then(t => new Blob([t], { type: 'text/plain' })) })]);
			else await navigator.clipboard.writeText(await text);
			button.textContent = 'Copied';
		} catch (e) {
			button.textContent = 'Couldn\u2019t copy';
			open('/assets/tools/2026-12/sheet-script.gs', '_blank', 'noopener');
		}
		setTimeout(() => { button.textContent = 'Copy the script'; }, 2000);
	});


	$('export').addEventListener('click', () => {
		const cell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
		const lines = [S.COLUMNS.map(c => c[0])].concat(S.sorted(D.entries).map(S.row));
		const link = el('a', { href: URL.createObjectURL(new Blob([lines.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' })), download: `spending-${today()}.csv` });
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 60000);
	});

	// ── Starting up ──────────────────────────────

	function renderAll() {
		renderCats();
		renderSuggestions();
		renderDay();
		if (view() === 'history') renderHistory();
		if (view() === 'totals') renderTotals();
	}
	// ── Adding from a link, like an iOS Shortcut ──
	// raiwet.ca/spending-tracker/?amount=4.75&item=Latte&store=Starbucks&category=Coffee&save=yes
	// fills in the form; with save=yes it's added straight away. The Guide lists everything it reads.

	function fromLink() {
		const q = new URLSearchParams(location.search);
		if (!['amount', 'item', 'store'].some(k => q.has(k))) return;
		const asked = location.search;
		history.replaceState(null, '', location.pathname + location.hash);  // so a reload doesn't add it twice
		try {  // the same link opened twice within two minutes is only used once
			const last = JSON.parse(sessionStorage.getItem('spending-link') || 'null');
			if (last && last.q === asked && Date.now() - last.at < 120000) return;
			sessionStorage.setItem('spending-link', JSON.stringify({ q: asked, at: Date.now() }));
		} catch (e) {}
		const get = k => (q.get(k) || '').trim().replace(/\s+/g, ' ');
		const amount = S.num(get('amount').replace(/[^\d.,-]/g, ''));  // "$4.75" or "CA$4.75" from Apple Pay
		const store = get('store') || get('merchant');
		const item = get('item') || store;
		const want = get('category');
		const c = want && D.categories.find(x => x.name.toLowerCase() === want.toLowerCase() || x.emoji === want);
		const date = /^\d{4}-\d{2}-\d{2}$/.test(get('date')) ? get('date') : today();
		clearForm();
		$('date').value = date;
		if (amount !== '') $('amount').value = Math.abs(amount).toFixed(2);
		$('item').value = item;
		$('store').value = store;
		$('about').value = get('description') || get('note');
		$('location').value = get('location');
		const la = S.num(get('lat')), lo = S.num(get('lng') || get('lon'));
		if (get('location') && la !== '' && lo !== '' && Math.abs(la) <= 90 && Math.abs(lo) <= 180) { lat = la; lng = lo; }
		if (c) setCat(c.name);
		else if (item) $('item').dispatchEvent(new Event('change'));  // something bought before: its last category
		renderCats();
		renderDay();
		document.querySelector('[name=view][value=log]').checked = true;
		showView();
		const save = /^(1|yes|true|y)$/i.test(get('save'));
		if (save && amount > 0 && item && cat) return $('save').click();
		const missing = !(amount > 0) ? 'the amount' : !item ? 'what you bought' : !cat ? (want ? `a category (there's none called ${want})` : 'a category') : '';
		say(missing ? `Filled in from your shortcut. Add ${missing}, then tap Add.` : 'Filled in from your shortcut. Check it, then tap Add.');
	}

	$('date').value = today();
	renderAll();
	fromLink();
	showSync();
	sync();
	if (!connected()) addRenewals();  // with a Sheet, this waits for it, so nothing deleted elsewhere comes back
	addEventListener('online', sync);
	document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - D.lastSync > 60000) sync(); });
})();
