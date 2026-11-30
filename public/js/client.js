'use strict';

/* global $, app, ajaxify, config, require */

(function () {
	const STAGES = {
		received: { label: 'Received', icon: 'fa-inbox', cls: 'received' },
		in_progress: { label: 'In progress', icon: 'fa-person-digging', cls: 'progress' },
		answered: { label: 'Waiting for you', icon: 'fa-reply', cls: 'answered' },
		closed: { label: 'Closed', icon: 'fa-circle-check', cls: 'closed' },
		open: { label: 'Open', icon: 'fa-circle-dot', cls: 'received' },
	};

	function esc(s) {
		return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
			.replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}
	const rel = p => `${config.relative_path}${p}`;

	function stagePill(status, asAgent) {
		let s = STAGES[(status && status.stage) || 'open'] || STAGES.open;
		if (asAgent && s === STAGES.answered) s = Object.assign({}, s, { label: 'Waiting for reporter' });
		return `<span class="sd-stage sd-stage-${s.cls}"><i class="fa ${s.icon}"></i> ${esc((status && status.label) || s.label)}</span>`;
	}

	function ago(ts) {
		if (!ts) return '';
		const d = Math.max(0, Date.now() - ts) / 1000;
		if (d < 60) return 'just now';
		if (d < 3600) return `${Math.floor(d / 60)} min ago`;
		if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
		const days = Math.floor(d / 86400);
		return days === 1 ? 'yesterday' : `${days} days ago`;
	}

	function apiCall(method, path, body) {
		return new Promise((resolve, reject) => {
			require(['api'], api => api[method](`/plugins/servicedesk${path}`, body).then(resolve, reject));
		});
	}

	function errText(err) {
		const m = (err && (err.message || err.status && err.status.message)) || String(err || 'Something went wrong');
		return m;
	}

	// --- Home: portals and request types -----------------------------------

	function typeCard(t) {
		return `<a class="sd-type-card" href="${rel(`/servicedesk/new/${encodeURIComponent(t.id)}`)}" data-name="${esc(`${t.name} ${t.description}`.toLowerCase())}">
			<span class="sd-type-icon"><i class="fa ${esc(t.icon)}"></i></span>
			<span class="sd-type-body">
				<span class="sd-type-name">${esc(t.name)}${t.visibility === 'private' ? ' <i class="fa fa-lock sd-lock" title="Private: only you and the support team see it"></i>' : ''}</span>
				<span class="sd-type-desc">${esc(t.description)}</span>
			</span>
			<i class="fa fa-chevron-right sd-type-go"></i>
		</a>`;
	}

	function renderHome() {
		const d = ajaxify.data;
		const $app = $('.sd-app[data-page="home"]');
		if (!$app.length) return;
		const focused = d.focused;
		const portals = d.portals || [];
		const hero = `<section class="sd-hero"${focused ? ` style="--sd-accent:${esc(focused.color)}"` : ''}>
			<div class="sd-hero-text">
				<h1>${focused ? `<i class="fa ${esc(focused.icon)}"></i> ${esc(focused.name)}` : 'How can we help?'}</h1>
				<p>${esc(focused ? focused.description : 'Pick what you need below. Each request gets a tracking number, and you can follow it from My requests.')}</p>
				<div class="sd-search">
					<i class="fa fa-search"></i>
					<input type="search" class="form-control" id="sd-search" placeholder="Search request types or existing answers…" autocomplete="off">
				</div>
				<div class="sd-search-results" hidden></div>
			</div>
			${d.loggedIn ? `<a class="btn sd-my-btn" href="${rel('/servicedesk/requests')}"><i class="fa fa-list-check"></i> My requests <span class="badge">${d.myCount || 0}</span></a>` :
		`<a class="btn sd-my-btn" href="${rel('/login')}"><i class="fa fa-right-to-bracket"></i> Sign in to open a request</a>`}
		</section>`;

		const sections = portals.map(p => `<section class="sd-portal" style="--sd-accent:${esc(p.color)}" data-portal="${esc(p.id)}">
			${focused ? '' : `<header class="sd-portal-head">
				<span class="sd-portal-icon"><i class="fa ${esc(p.icon)}"></i></span>
				<div><h2><a href="${rel(`/servicedesk/portal/${encodeURIComponent(p.id)}`)}">${esc(p.name)}</a></h2><p>${esc(p.description)}</p></div>
			</header>`}
			<div class="sd-type-grid">${p.types.length ? p.types.map(typeCard).join('') : '<div class="sd-empty">Nothing to request here yet.</div>'}</div>
		</section>`).join('');

		$app.html(hero + (sections || `<div class="sd-empty sd-empty-big"><i class="fa fa-life-ring"></i><p>No service desk portals yet.${app.user.isAdmin ? ` <a href="${rel('/admin/plugins/servicedesk')}">Set one up in the ACP</a>.` : ''}</p></div>`));

		let timer;
		$app.find('#sd-search').on('input', function () {
			const q = this.value.trim().toLowerCase();
			$app.find('.sd-type-card').each(function () {
				$(this).toggleClass('sd-dim', !!q && this.dataset.name.indexOf(q) === -1);
			});
			$app.find('.sd-portal').each(function () {
				$(this).toggleClass('sd-hidden', !!q && !$(this).find('.sd-type-card:not(.sd-dim)').length);
			});
			clearTimeout(timer);
			const $res = $app.find('.sd-search-results');
			if (q.length < 3) { $res.attr('hidden', true); return; }
			timer = setTimeout(() => {
				apiCall('get', `/suggest?q=${encodeURIComponent(q)}`).then((r) => {
					const list = (r && r.topics) || [];
					if (!list.length) { $res.attr('hidden', true); return; }
					$res.html(`<div class="sd-res-title">Existing answers</div>${list.map(suggestRow).join('')}`).attr('hidden', false);
				}).catch(() => $res.attr('hidden', true));
			}, 300);
		});
	}

	function suggestRow(t) {
		return `<a class="sd-suggest" href="${rel(`/topic/${t.slug || t.tid}`)}" target="_blank">
			<i class="fa ${t.solved ? 'fa-circle-check sd-solved' : 'fa-message'}"></i>
			<span>${esc(t.title)}${t.category ? `<small>${esc(t.category)}</small>` : ''}</span>
			${t.solved ? '<span class="sd-solved-tag">Solved</span>' : ''}
		</a>`;
	}

	// --- Form page ---------------------------------------------------------

	function renderFormPage() {
		const d = ajaxify.data;
		const $app = $('.sd-app[data-page="form"]');
		if (!$app.length || !d.type) return;
		const t = d.type;
		const p = d.portal || {};
		const cat = d.category || {};
		const isPrivate = t.visibility === 'private';
		const notice = isPrivate ?
			`<div class="sd-notice sd-notice-private"><i class="fa fa-lock"></i><div><strong>Private request.</strong> Only you and the ${esc(p.name || 'support')} team will see it. It won't show up in the forum or in search.</div></div>` :
			`<div class="sd-notice sd-notice-public"><i class="fa fa-globe"></i><div><strong>Posted publicly</strong> in <a href="${rel(`/category/${esc(cat.slug || cat.cid)}`)}">${esc(cat.name || 'the forum')}</a>, so others with the same question can find the answer. Fields marked <span class="sd-field-private"><i class="fa fa-eye-slash"></i> Only visible to support</span> are kept out of the post.</div></div>`;

		$app.css('--sd-accent', p.color || '').html(`
			<div class="sd-form-layout">
				<div class="sd-form-main">
					<header class="sd-form-head">
						<span class="sd-type-icon sd-type-icon-lg"><i class="fa ${esc(t.icon)}"></i></span>
						<div>
							<div class="sd-crumb"><a href="${rel(`/servicedesk/portal/${encodeURIComponent(p.id)}`)}"><i class="fa ${esc(p.icon)}"></i> ${esc(p.name)}</a></div>
							<h1>${esc(t.name)}</h1>
							<p>${esc(t.description)}</p>
						</div>
					</header>
					${notice}
					<form class="sd-form-body" novalidate></form>
					<div class="sd-submit-row">
						<button class="btn btn-primary btn-lg sd-submit" ${d.canSubmit ? '' : 'disabled'}><i class="fa fa-paper-plane"></i> Send request</button>
						<a class="btn btn-link" href="${rel(`/servicedesk/portal/${encodeURIComponent(p.id)}`)}">Cancel</a>
						${d.canSubmit ? '' : '<span class="text-danger small">You are not allowed to open this kind of request.</span>'}
					</div>
				</div>
				<aside class="sd-form-side">
					${t.deflect ? `<div class="sd-side-card sd-deflect" hidden>
						<h3><i class="fa fa-lightbulb"></i> Maybe already answered</h3>
						<div class="sd-deflect-list"></div>
					</div>` : ''}
					<div class="sd-side-card">
						<h3><i class="fa fa-route"></i> What happens next</h3>
						<ol class="sd-steps">
							<li><strong>Received</strong><span>You get a tracking number like <code>${esc(p.keyPrefix || 'SD')}-123</code> and a notification.</span></li>
							<li><strong>In progress</strong><span>Someone from the team picks it up.</span></li>
							<li><strong>Answered</strong><span>Reply on the request if you need more help.</span></li>
							<li><strong>Closed</strong><span>Reply again any time to reopen it.</span></li>
						</ol>
					</div>
				</aside>
			</div>`);

		require(['servicedesk/form'], (Form) => {
			const $form = $app.find('.sd-form-body');
			const firstText = (t.fields || []).find(f => f.type === 'text');
			let timer;
			Form.render($form, t.fields, {}, {
				onChange(values) {
					if (!t.deflect || !firstText) return;
					clearTimeout(timer);
					const q = String(values[firstText.key] || '').trim();
					timer = setTimeout(() => deflect(q), 350);
				},
			});
			let last = '';
			function deflect(q) {
				if (q === last) return;
				last = q;
				const $box = $app.find('.sd-deflect');
				if (q.length < 4) { $box.attr('hidden', true); return; }
				apiCall('get', `/suggest?q=${encodeURIComponent(q)}`).then((r) => {
					const list = (r && r.topics) || [];
					$box.find('.sd-deflect-list').html(list.map(suggestRow).join(''));
					$box.attr('hidden', !list.length);
				}).catch(() => {});
			}
			$form.on('submit', e => e.preventDefault());
			$app.find('.sd-submit').on('click', function () {
				if (!Form.check($form)) return;
				const $btn = $(this).prop('disabled', true);
				apiCall('post', '/requests', { typeId: t.id, values: Form.collect($form) }).then((res) => {
					showSubmitted($app, res, d);
				}).catch((err) => {
					$btn.prop('disabled', false);
					const m = errText(err);
					if (!Form.showError($form, m)) app.alertError(m);
				});
			});
		});
	}

	function showSubmitted($app, res, d) {
		const isPrivate = res.private;
		$app.html(`<div class="sd-done">
			<div class="sd-done-icon"><i class="fa fa-circle-check"></i></div>
			<h1>Request sent</h1>
			<p class="sd-done-key"><span class="sd-key">${esc(res.key)}</span></p>
			<p class="sd-done-title">${esc(res.title)}</p>
			<p class="text-muted">${isPrivate ? 'Only you and the team can see it.' : 'It is posted in the forum, so others can find the answer too.'} We'll notify you when it moves along.</p>
			<div class="sd-done-actions">
				<a class="btn btn-primary" href="${rel(`/topic/${res.slug || res.tid}`)}"><i class="fa fa-arrow-right"></i> View request</a>
				<a class="btn btn-outline-secondary" href="${rel('/servicedesk/requests')}">My requests</a>
				<a class="btn btn-link" href="${rel(`/servicedesk/portal/${encodeURIComponent((d.portal || {}).id || '')}`)}">Open another</a>
			</div>
		</div>`);
		window.scrollTo(0, 0);
	}

	// --- My requests -------------------------------------------------------

	function renderMine() {
		const d = ajaxify.data;
		const $app = $('.sd-app[data-page="requests"]');
		if (!$app.length) return;
		const list = d.requests || [];
		const isOpen = r => !(r.status && r.status.stage === 'closed');
		const counts = { open: list.filter(isOpen).length, closed: list.filter(r => !isOpen(r)).length, all: list.length };
		$app.html(`
			<div class="sd-mine-head">
				<h1>My requests</h1>
				<a class="btn btn-primary" href="${rel('/servicedesk')}"><i class="fa fa-plus"></i> New request</a>
			</div>
			<ul class="nav nav-pills sd-tabs">
				<li class="nav-item"><a class="nav-link active" href="#" data-tab="open">Open <span class="badge">${counts.open}</span></a></li>
				<li class="nav-item"><a class="nav-link" href="#" data-tab="closed">Closed <span class="badge">${counts.closed}</span></a></li>
				<li class="nav-item"><a class="nav-link" href="#" data-tab="all">All <span class="badge">${counts.all}</span></a></li>
			</ul>
			${list.length ? `<div class="sd-table">
				<div class="sd-row sd-row-head"><span>Request</span><span>Type</span><span>Status</span><span>Updated</span></div>
				${list.map(r => `<a class="sd-row" data-open="${isOpen(r) ? 1 : 0}" href="${rel(`/topic/${r.slug || r.tid}`)}" style="--sd-accent:${esc((r.portal && r.portal.color) || '')}">
					<span class="sd-row-main"><span class="sd-key">${esc(r.key)}</span> <span class="sd-row-title">${esc(r.title)}</span>${r.private ? ' <i class="fa fa-lock sd-lock" title="Private"></i>' : ''}${r.replies ? ` <span class="sd-replies"><i class="fa fa-comment"></i> ${r.replies}</span>` : ''}</span>
					<span class="sd-row-type"><i class="fa ${esc(r.type.icon)}"></i> ${esc(r.type.name)}</span>
					<span>${stagePill(r.status)}</span>
					<span class="sd-row-when" title="${esc(new Date(r.lastActivity).toLocaleString())}">${esc(ago(r.lastActivity))}</span>
				</a>`).join('')}
			</div>` : `<div class="sd-empty sd-empty-big"><i class="fa fa-inbox"></i><p>You haven't opened any requests yet.</p><a class="btn btn-primary" href="${rel('/servicedesk')}">Open your first request</a></div>`}`);
		function show(tab) {
			$app.find('.sd-tabs .nav-link').removeClass('active').filter(`[data-tab="${tab}"]`).addClass('active');
			$app.find('.sd-row[data-open]').each(function () {
				const open = this.dataset.open === '1';
				$(this).toggleClass('sd-hidden', (tab === 'open' && !open) || (tab === 'closed' && open));
			});
		}
		$app.find('.sd-tabs').on('click', '.nav-link', function (e) { e.preventDefault(); show(this.dataset.tab); });
		show(counts.open || !counts.all ? 'open' : 'all');
	}

	// --- Request panel on the topic page -----------------------------------

	function renderTopicPanel() {
		const d = ajaxify.data;
		if (!d || !d.tid || !d.sdKey) return;
		$('.sd-request-panel').remove();
		apiCall('get', `/requests/${d.tid}`).then((r) => {
			if (!r || String(ajaxify.data.tid) !== String(r.tid)) return;
			// Public answers are already in the first post; the panel adds what the
			// post leaves out: the support-only answers (for those allowed to see them).
			const fields = (r.fields || []).filter(f => f.audience === 'agents');
			const $panel = $(`<section class="sd-request-panel" style="--sd-accent:${esc((r.portal && r.portal.color) || '')}">
				<header>
					<span class="sd-key">${esc(r.key)}</span>
					<span class="sd-panel-type"><i class="fa ${esc(r.type.icon)}"></i> ${esc(r.type.name)}</span>
					${r.portal ? `<a class="sd-panel-portal" href="${rel(`/servicedesk/portal/${encodeURIComponent(r.portal.id)}`)}">${esc(r.portal.name)}</a>` : ''}
					${r.private ? '<span class="sd-private-badge" title="Only the reporter and the support team can see this request"><i class="fa fa-lock"></i> Private</span>' : ''}
					<span class="ms-auto">${stagePill(r.status, r.viewer.isAgent && !r.viewer.isReporter)}</span>
					${r.canEdit ? '<button class="btn btn-sm btn-outline-secondary sd-edit"><i class="fa fa-pen"></i> Edit fields</button>' : ''}
				</header>
				${fields.length ? `<div class="sd-panel-private">
					<div class="sd-panel-private-title"><i class="fa fa-eye-slash"></i> Not in the post: only ${r.viewer.isAgent ? 'the reporter and support' : 'you and support'} can see these</div>
					<dl class="sd-panel-fields">${fields.filter(f => f.type !== 'textarea').map(f => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.display)}</dd></div>`).join('')}</dl>
					${fields.filter(f => f.type === 'textarea').map(f => `<div class="sd-panel-long"><div class="sd-panel-long-label">${esc(f.label)}</div><div class="sd-panel-long-body">${esc(f.display)}</div></div>`).join('')}
				</div>` : ''}
			</section>`);
			const $anchor = $('[component="topic"]').first();
			if ($anchor.length) $anchor.before($panel); else $('[component="topic/title"]').closest('div').after($panel);
			$panel.on('click', '.sd-edit', () => editFields(r));
		}).catch(() => {});
	}

	function editFields(r) {
		require(['servicedesk/form', 'bootbox'], (Form, bootbox) => {
			const $body = $('<form class="sd-edit-form" novalidate></form>');
			const dialog = bootbox.dialog({
				title: `Edit ${Form.esc(r.key)}`,
				message: $body,
				size: 'large',
				buttons: {
					cancel: { label: 'Cancel', className: 'btn-link' },
					save: {
						label: 'Save',
						className: 'btn-primary',
						callback() {
							if (!Form.check($body)) return false;
							// Send every field so cleared answers are cleared.
							const values = {};
							(r.form || []).forEach((f) => { values[f.key] = null; });
							Object.assign(values, Form.collect($body));
							apiCall('put', `/requests/${r.tid}/fields`, { values }).then(() => {
								dialog.modal('hide');
								ajaxify.refresh();
							}).catch((err) => {
								const m = errText(err);
								if (!Form.showError($body, m)) app.alertError(m);
							});
							return false;
						},
					},
				},
			});
			Form.render($body, r.form || [], r.values || {}, { prefix: 'sd-edit' });
		});
	}

	// Request keys next to titles in topic lists.
	function decorateLists() {
		const list = (ajaxify.data && ajaxify.data.topics) || [];
		list.forEach((t) => {
			if (!t || !t.sdKey) return;
			const $row = $(`[component="category/topic"][data-tid="${t.tid}"]`);
			if (!$row.length || $row.find('.sd-key-inline').length) return;
			$row.find('[component="topic/header"] a, h3 a').first().before(`<span class="sd-key sd-key-inline">${esc(t.sdKey)}</span> `);
		});
	}

	function onPage() {
		const name = ajaxify.data && ajaxify.data.template && ajaxify.data.template.name;
		if (name === 'servicedesk/home') renderHome();
		else if (name === 'servicedesk/form') renderFormPage();
		else if (name === 'servicedesk/requests') renderMine();
		else if (name === 'topic') renderTopicPanel();
		decorateLists();
	}

	$(window).on('action:ajaxify.end', onPage);
	$(window).on('action:topics.loaded', decorateLists);
}());
