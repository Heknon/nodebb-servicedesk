'use strict';

/* global $, app, ajaxify, config, require */

// ACP: portals, request types and the form builder, with a live preview of the
// form and of what lands in the forum topic.

define('admin/plugins/servicedesk', [], function () {
	const Admin = {};

	const FIELD_TYPES = {
		text: 'Short text', textarea: 'Long text', number: 'Number', select: 'Dropdown', multiselect: 'Multiple choice',
		checkbox: 'Yes / no', date: 'Date', email: 'Email', url: 'Link',
	};
	const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
	const ICONS = ['fa-ticket', 'fa-laptop', 'fa-lock', 'fa-key', 'fa-wifi', 'fa-bug', 'fa-lightbulb', 'fa-circle-question', 'fa-credit-card',
		'fa-file-invoice', 'fa-user-plus', 'fa-building', 'fa-truck', 'fa-headset', 'fa-server', 'fa-shield-halved', 'fa-envelope', 'fa-calendar', 'fa-print', 'fa-mobile-screen'];

	let state;
	let Form;

	function esc(s) {
		return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
			.replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}

	function call(method, path, body) {
		return new Promise((resolve, reject) => {
			require(['api'], api => api[method](`/plugins/servicedesk${path}`, body).then(resolve, reject));
		});
	}

	function slug(s) {
		return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
	}
	function keyOf(label) {
		const k = String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
		return (/^[a-z]/.test(k) ? k : `f_${k}`).slice(0, 40);
	}

	Admin.init = function () {
		const d = ajaxify.data;
		state = {
			portals: d.portals || [],
			types: d.types || [],
			categories: d.categories || [],
			teams: [],
			sel: null, // { kind: 'portal'|'type', id, draft }
		};
		require(['servicedesk/form'], (F) => {
			Form = F;
			$.get(`${config.relative_path}/api/v3/plugins/shotef/teams`).then((r) => {
				state.teams = ((r && r.response && r.response.teams) || []).map(t => ({ id: t.id, name: t.name, categories: t.categories || [] }));
			}).catch(() => {}).always(() => {
				const first = state.types[0] ? { kind: 'type', id: state.types[0].id } : (state.portals[0] ? { kind: 'portal', id: state.portals[0].id } : null);
				if (first) select(first.kind, first.id); else render();
			});
		});
	};

	// --- Layout ----------------------------------------------------------------

	function render() {
		const $root = $('.sd-admin');
		$root.html(`
			<div class="sd-admin-head">
				<div><h4 class="mb-0"><i class="fa fa-life-ring"></i> Service Desk</h4><small class="text-muted">Portals people open requests from, and the form behind each request type.</small></div>
				<div class="d-flex gap-2">
					<a class="btn btn-sm btn-outline-secondary" href="${config.relative_path}/servicedesk" target="_blank"><i class="fa fa-up-right-from-square"></i> Open portal</a>
					<button class="btn btn-sm btn-outline-primary" data-action="new-portal"><i class="fa fa-plus"></i> Portal</button>
					<button class="btn btn-sm btn-primary" data-action="new-type" ${state.portals.length ? '' : 'disabled'}><i class="fa fa-plus"></i> Request type</button>
				</div>
			</div>
			<div class="sd-admin-cols">
				<nav class="sd-admin-nav">${navHtml()}</nav>
				<section class="sd-admin-editor">${editorHtml()}</section>
			</div>`);
		bindEditor($root);
		refreshPreview();
	}

	function navHtml() {
		if (!state.portals.length) {
			return '<div class="sd-admin-empty"><p>Start with a <strong>portal</strong>: a group of related requests, like “IT Help” or “HR”.</p><button class="btn btn-primary btn-sm" data-action="new-portal">Create a portal</button></div>';
		}
		return state.portals.map((p) => {
			const types = state.types.filter(t => t.portalId === p.id);
			const active = state.sel && state.sel.kind === 'portal' && state.sel.id === p.id;
			return `<div class="sd-nav-portal" style="--sd-accent:${esc(p.color)}">
				<a href="#" class="sd-nav-item sd-nav-portal-head ${active ? 'active' : ''}" data-select="portal" data-id="${esc(p.id)}">
					<span class="sd-nav-dot"><i class="fa ${esc(p.icon)}"></i></span><span>${esc(p.name)}</span><small>${esc(p.keyPrefix)}</small>
				</a>
				${types.map((t) => {
					const on = state.sel && state.sel.kind === 'type' && state.sel.id === t.id;
					return `<a href="#" class="sd-nav-item sd-nav-type ${on ? 'active' : ''} ${t.enabled ? '' : 'sd-off'}" data-select="type" data-id="${esc(t.id)}">
						<i class="fa ${esc(t.icon)}"></i><span>${esc(t.name)}</span>${t.visibility === 'private' ? '<i class="fa fa-lock text-muted" title="Private"></i>' : ''}
					</a>`;
				}).join('')}
				<a href="#" class="sd-nav-item sd-nav-add" data-action="new-type" data-portal="${esc(p.id)}"><i class="fa fa-plus"></i><span>Add request type</span></a>
			</div>`;
		}).join('');
	}

	function editorHtml() {
		if (!state.sel) return '<div class="sd-admin-empty"><i class="fa fa-arrow-left"></i> Pick a portal or a request type.</div>';
		return state.sel.kind === 'portal' ? portalEditor(state.sel.draft) : typeEditor(state.sel.draft);
	}

	function select(kind, id, draft) {
		const src = kind === 'portal' ? state.portals.find(p => p.id === id) : state.types.find(t => t.id === id);
		state.sel = { kind, id, isNew: !src, draft: draft || JSON.parse(JSON.stringify(src || {})), tab: (state.sel && state.sel.kind === kind && state.sel.tab) || 'fields', open: {} };
		render();
	}

	// --- Portal editor -----------------------------------------------------

	function portalEditor(p) {
		return `<div class="sd-editor-card">
			<div class="sd-editor-title"><h5>${state.sel.isNew ? 'New portal' : esc(p.name)}</h5>
				<div class="d-flex gap-2">${state.sel.isNew ? '' : '<button class="btn btn-sm btn-outline-danger" data-action="delete-portal"><i class="fa fa-trash"></i></button>'}
				<button class="btn btn-sm btn-primary" data-action="save-portal"><i class="fa fa-floppy-disk"></i> Save portal</button></div></div>
			<div class="row g-3">
				<div class="col-md-6"><label class="form-label">Name</label><input class="form-control" data-p="name" value="${esc(p.name)}" placeholder="IT Help"></div>
				<div class="col-md-3"><label class="form-label">Id</label><input class="form-control" data-p="id" value="${esc(p.id)}" ${state.sel.isNew ? '' : 'disabled'} placeholder="it"></div>
				<div class="col-md-3"><label class="form-label">Key prefix</label><input class="form-control text-uppercase" data-p="keyPrefix" value="${esc(p.keyPrefix)}" placeholder="IT"><div class="form-text">Requests are numbered ${esc(p.keyPrefix || 'IT')}-1, ${esc(p.keyPrefix || 'IT')}-2…</div></div>
				<div class="col-12"><label class="form-label">Description</label><input class="form-control" data-p="description" value="${esc(p.description)}" placeholder="Laptops, accounts, network and software."></div>
				<div class="col-md-4"><label class="form-label">Icon</label>${iconPicker('p', p.icon || 'fa-life-ring')}</div>
				<div class="col-md-2"><label class="form-label">Colour</label><input type="color" class="form-control form-control-color" data-p="color" value="${esc(p.color || '#3b6fd8')}"></div>
				<div class="col-md-6"><label class="form-label">Agent groups</label><input class="form-control" data-p="agentGroups" value="${esc((p.agentGroups || []).join(', '))}" placeholder="IT Support, Helpdesk"><div class="form-text">NodeBB groups whose members see this portal's <strong>private</strong> requests. Administrators, category moderators and the Shotef team working the category always do.</div></div>
			</div>
		</div>`;
	}

	function iconPicker(scope, current) {
		return `<div class="sd-icon-pick" data-scope="${scope}">${ICONS.concat(ICONS.includes(current) ? [] : [current]).map(i => `<button type="button" class="${i === current ? 'active' : ''}" data-icon="${esc(i)}" title="${esc(i)}"><i class="fa ${esc(i)}"></i></button>`).join('')}</div>`;
	}

	// --- Type editor -------------------------------------------------------

	function typeEditor(t) {
		const tab = state.sel.tab;
		return `<div class="sd-type-editor">
			<div class="sd-editor-card sd-builder">
				<div class="sd-editor-title">
					<h5><i class="fa ${esc(t.icon || 'fa-ticket')}"></i> ${state.sel.isNew ? 'New request type' : esc(t.name)}</h5>
					<div class="d-flex gap-2 align-items-center">
						<div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" id="sd-enabled" data-t="enabled" ${t.enabled !== false ? 'checked' : ''}><label class="form-check-label small" for="sd-enabled">Enabled</label></div>
						${state.sel.isNew ? '' : '<button class="btn btn-sm btn-outline-danger" data-action="delete-type" title="Delete"><i class="fa fa-trash"></i></button>'}
						<button class="btn btn-sm btn-primary" data-action="save-type"><i class="fa fa-floppy-disk"></i> Save</button>
					</div>
				</div>
				<ul class="nav nav-tabs sd-tabs-admin">
					<li class="nav-item"><a class="nav-link ${tab === 'fields' ? 'active' : ''}" href="#" data-tab="fields">Form fields <span class="badge text-bg-light">${(t.fields || []).length}</span></a></li>
					<li class="nav-item"><a class="nav-link ${tab === 'details' ? 'active' : ''}" href="#" data-tab="details">Details & routing</a></li>
				</ul>
				<div class="sd-tab-body">${tab === 'details' ? detailsTab(t) : fieldsTab(t)}</div>
			</div>
			<div class="sd-preview-col">
				<div class="sd-editor-card sd-preview">
					<div class="sd-preview-label"><i class="fa fa-eye"></i> What people fill in</div>
					<div class="sd-preview-head"><span class="sd-type-icon"><i class="fa ${esc(t.icon || 'fa-ticket')}"></i></span><div><strong>${esc(t.name || 'Untitled')}</strong><div class="small text-muted">${esc(t.description || '')}</div></div></div>
					<form class="sd-preview-form" novalidate></form>
				</div>
				<div class="sd-editor-card sd-topic-preview">
					<div class="sd-preview-label"><i class="fa fa-${t.visibility === 'private' ? 'lock' : 'globe'}"></i> What lands in the forum ${t.visibility === 'private' ? '<span class="badge text-bg-secondary ms-1">private topic</span>' : '<span class="badge text-bg-success ms-1">public topic</span>'}</div>
					<div class="sd-topic-preview-body"></div>
				</div>
			</div>
		</div>`;
	}

	function detailsTab(t) {
		const cats = state.categories.map(c => `<option value="${c.cid}" ${parseInt(t.cid, 10) === c.cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
		const portals = state.portals.map(p => `<option value="${esc(p.id)}" ${t.portalId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
		const owning = state.teams.filter(tm => (tm.categories || []).map(Number).includes(parseInt(t.cid, 10)));
		const teamSel = state.teams.length ? `<select class="form-select" data-t="teamId"><option value="">${owning.length ? 'The team that works the category' : 'No Shotef team works this category'}</option>${owning.map(tm => `<option value="${esc(tm.id)}" ${t.teamId === tm.id ? 'selected' : ''}>${esc(tm.name)}</option>`).join('')}</select>
			<div class="form-text">Requests show up on this team's Shotef board. Only teams that own the chosen category are listed; pick one when several share it.</div>` :
			'<input class="form-control" data-t="teamId" value="' + esc(t.teamId) + '" placeholder="(Shotef not detected)"><div class="form-text">Shotef team id, when Shotef is installed.</div>';
		const keys = (t.fields || []).map(f => `<button type="button" class="btn btn-xs btn-outline-secondary" data-insert="{{${esc(f.key)}}}">{{${esc(f.key)}}}</button>`).join(' ');
		return `<div class="row g-3">
			<div class="col-md-7"><label class="form-label">Name</label><input class="form-control" data-t="name" value="${esc(t.name)}" placeholder="VPN access"></div>
			<div class="col-md-5"><label class="form-label">Id</label><input class="form-control" data-t="id" value="${esc(t.id)}" ${state.sel.isNew ? '' : 'disabled'}></div>
			<div class="col-12"><label class="form-label">Description</label><input class="form-control" data-t="description" value="${esc(t.description)}" placeholder="Shown on the portal card and above the form"></div>
			<div class="col-12"><label class="form-label">Icon</label>${iconPicker('t', t.icon || 'fa-ticket')}</div>
			<div class="col-md-6"><label class="form-label">Portal</label><select class="form-select" data-t="portalId">${portals}</select></div>
			<div class="col-md-6"><label class="form-label">Opens a topic in</label><select class="form-select" data-t="cid"><option value="">Choose a category…</option>${cats}</select></div>
			<div class="col-12">
				<label class="form-label">Visibility</label>
				<div class="sd-vis">
					<label class="sd-vis-opt ${t.visibility !== 'private' ? 'active' : ''}"><input type="radio" name="sd-vis" value="public" data-t="visibility" ${t.visibility !== 'private' ? 'checked' : ''}>
						<i class="fa fa-globe"></i><strong>Public topic</strong><span>A normal forum topic built from the answers. Anyone who can read the category can find it in search.</span></label>
					<label class="sd-vis-opt ${t.visibility === 'private' ? 'active' : ''}"><input type="radio" name="sd-vis" value="private" data-t="visibility" ${t.visibility === 'private' ? 'checked' : ''}>
						<i class="fa fa-lock"></i><strong>Private request</strong><span>Only the reporter and the support team see it. Makes the whole category a private request category.</span></label>
				</div>
			</div>
			<div class="col-md-6"><label class="form-label">Shotef team</label>${teamSel}</div>
			<div class="col-md-3"><label class="form-label">Default priority</label><select class="form-select" data-t="priority">${PRIORITIES.map(p => `<option ${(t.priority || 'normal') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
			<div class="col-md-3"><label class="form-label">Tags</label><input class="form-control" data-t="tags" value="${esc((t.tags || []).join(', '))}" placeholder="vpn, access"></div>
			<div class="col-12"><label class="form-label">Topic title</label><input class="form-control font-monospace" data-t="titleTemplate" value="${esc(t.titleTemplate)}" placeholder="{{summary}}">
				<div class="form-text">Built from answers. ${keys} <button type="button" class="btn btn-xs btn-outline-secondary" data-insert="{{key}}">{{key}}</button> <button type="button" class="btn btn-xs btn-outline-secondary" data-insert="{{user}}">{{user}}</button> <button type="button" class="btn btn-xs btn-outline-secondary" data-insert="{{type}}">{{type}}</button></div></div>
			<div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" id="sd-deflect" data-t="deflect" ${t.deflect !== false ? 'checked' : ''}><label class="form-check-label" for="sd-deflect">Suggest existing answers while people type the first short-text field</label></div></div>
		</div>`;
	}

	function fieldsTab(t) {
		const fields = t.fields || [];
		return `<div class="sd-fb">${fields.map((f, i) => fieldRow(f, i, fields)).join('')}</div>
			<div class="sd-fb-add">
				<span class="text-muted small me-2">Add a field:</span>
				${Object.keys(FIELD_TYPES).map(k => `<button type="button" class="btn btn-sm btn-outline-secondary" data-add-field="${k}"><i class="fa ${fieldIcon(k)}"></i> ${FIELD_TYPES[k]}</button>`).join('')}
			</div>`;
	}

	function fieldIcon(type) {
		return {
			text: 'fa-font', textarea: 'fa-align-left', number: 'fa-hashtag', select: 'fa-caret-down', multiselect: 'fa-list-check',
			checkbox: 'fa-toggle-on', date: 'fa-calendar', email: 'fa-at', url: 'fa-link',
		}[type] || 'fa-font';
	}

	function fieldRow(f, i, fields) {
		const open = !!state.sel.open[i];
		const earlier = fields.slice(0, i);
		const parent = f.showIf && earlier.find(g => g.key === f.showIf.field);
		const condValue = parent && parent.options ?
			`<select class="form-select form-select-sm" data-f="showIf.equals">${parent.options.map(o => `<option ${f.showIf.equals === o.label ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>` :
			(parent && parent.type === 'checkbox' ? `<select class="form-select form-select-sm" data-f="showIf.equals"><option value="yes" ${f.showIf.equals === 'yes' ? 'selected' : ''}>yes</option><option value="false" ${f.showIf.equals === 'false' ? 'selected' : ''}>no</option></select>` :
				`<input class="form-control form-control-sm" data-f="showIf.equals" value="${esc(f.showIf ? f.showIf.equals : '')}">`);
		return `<div class="sd-fb-field ${open ? 'open' : ''} ${f.audience === 'agents' ? 'sd-fb-agents' : ''}" data-i="${i}">
			<div class="sd-fb-row">
				<div class="sd-fb-move">
					<button type="button" data-move="-1" ${i === 0 ? 'disabled' : ''} title="Move up"><i class="fa fa-chevron-up"></i></button>
					<button type="button" data-move="1" ${i === fields.length - 1 ? 'disabled' : ''} title="Move down"><i class="fa fa-chevron-down"></i></button>
				</div>
				<span class="sd-fb-icon" title="${esc(FIELD_TYPES[f.type])}"><i class="fa ${fieldIcon(f.type)}"></i></span>
				<input class="form-control form-control-sm sd-fb-label" data-f="label" value="${esc(f.label)}" placeholder="Question">
				<select class="form-select form-select-sm sd-fb-type" data-f="type">${Object.keys(FIELD_TYPES).map(k => `<option value="${k}" ${f.type === k ? 'selected' : ''}>${FIELD_TYPES[k]}</option>`).join('')}</select>
				<label class="sd-fb-flag" title="Required"><input type="checkbox" data-f="required" ${f.required ? 'checked' : ''} ${f.type === 'checkbox' ? 'disabled' : ''}> Required</label>
				<span class="sd-fb-tags">${f.audience === 'agents' ? '<span class="badge text-bg-warning" title="Kept out of the topic"><i class="fa fa-eye-slash"></i> support only</span>' : ''}${f.showIf ? '<span class="badge text-bg-info" title="Conditional"><i class="fa fa-code-branch"></i> if</span>' : ''}${f.onCard ? '<span class="badge text-bg-light" title="On the Shotef card"><i class="fa fa-table-columns"></i></span>' : ''}</span>
				<button type="button" class="btn btn-sm btn-link sd-fb-toggle" data-toggle-field title="More settings"><i class="fa fa-sliders"></i></button>
				<button type="button" class="btn btn-sm btn-link text-danger" data-remove-field title="Remove"><i class="fa fa-xmark"></i></button>
			</div>
			<div class="sd-fb-more" ${open ? '' : 'hidden'}>
				<div class="row g-2">
					<div class="col-md-4"><label class="form-label small">Key</label><input class="form-control form-control-sm font-monospace" data-f="key" value="${esc(f.key)}"></div>
					<div class="col-md-8"><label class="form-label small">Placeholder</label><input class="form-control form-control-sm" data-f="placeholder" value="${esc(f.placeholder)}"></div>
					<div class="col-12"><label class="form-label small">Help text</label><input class="form-control form-control-sm" data-f="help" value="${esc(f.help)}" placeholder="Shown under the field"></div>
					${f.type === 'select' || f.type === 'multiselect' ? `<div class="col-12"><label class="form-label small">Options <span class="text-muted">— an option can raise the request's priority</span></label>
						<div class="sd-fb-options">${(f.options || []).map((o, j) => `<div class="sd-fb-opt" data-j="${j}">
							<input class="form-control form-control-sm" data-o="label" value="${esc(o.label)}">
							<select class="form-select form-select-sm" data-o="priority"><option value="">no priority change</option>${PRIORITIES.map(p => `<option value="${p}" ${o.priority === p ? 'selected' : ''}>→ ${p}</option>`).join('')}</select>
							<button type="button" class="btn btn-sm btn-link text-danger" data-remove-opt><i class="fa fa-xmark"></i></button></div>`).join('')}
						<button type="button" class="btn btn-xs btn-outline-secondary" data-add-opt><i class="fa fa-plus"></i> Option</button></div></div>` : ''}
					${f.type === 'number' ? `<div class="col-md-3"><label class="form-label small">Min</label><input type="number" class="form-control form-control-sm" data-f="min" value="${esc(f.min)}"></div>
						<div class="col-md-3"><label class="form-label small">Max</label><input type="number" class="form-control form-control-sm" data-f="max" value="${esc(f.max)}"></div>` : ''}
					<div class="col-md-6"><label class="form-label small">Who sees the answer</label>
						<select class="form-select form-select-sm" data-f="audience"><option value="public" ${f.audience !== 'agents' ? 'selected' : ''}>Everyone who can read the topic</option><option value="agents" ${f.audience === 'agents' ? 'selected' : ''}>Only the reporter and support (kept out of the topic)</option></select></div>
					<div class="col-md-6 d-flex align-items-end"><label class="sd-fb-flag"><input type="checkbox" data-f="onCard" ${f.onCard ? 'checked' : ''}> Show on the Shotef board card</label></div>
					<div class="col-12"><label class="form-label small">Show only when</label>
						<div class="d-flex gap-2 align-items-center">
							<select class="form-select form-select-sm" data-f="showIf.field" ${earlier.length ? '' : 'disabled'}><option value="">always shown</option>${earlier.map(g => `<option value="${esc(g.key)}" ${f.showIf && f.showIf.field === g.key ? 'selected' : ''}>${esc(g.label || g.key)}</option>`).join('')}</select>
							${f.showIf ? `<span class="small text-muted">is</span>${condValue}` : ''}
						</div></div>
				</div>
			</div>
		</div>`;
	}

	// --- Editing -------------------------------------------------------------

	function draft() { return state.sel.draft; }

	function setPath(obj, path, value) {
		const parts = path.split('.');
		let o = obj;
		parts.slice(0, -1).forEach((p) => { o[p] = o[p] && typeof o[p] === 'object' ? o[p] : {}; o = o[p]; });
		o[parts[parts.length - 1]] = value;
	}

	function bindEditor($root) {
		$root.off('.sdadmin');
		$root.on('click.sdadmin', '[data-select]', function (e) {
			e.preventDefault();
			select(this.dataset.select, this.dataset.id);
		});
		$root.on('click.sdadmin', '[data-action="new-portal"]', (e) => {
			e.preventDefault();
			select('portal', '', { name: '', id: '', description: '', icon: 'fa-life-ring', color: '#3b6fd8', keyPrefix: '', agentGroups: [] });
		});
		$root.on('click.sdadmin', '[data-action="new-type"]', function (e) {
			e.preventDefault();
			const portalId = this.dataset.portal || (state.sel && (state.sel.kind === 'portal' ? state.sel.id : state.sel.draft.portalId)) || (state.portals[0] && state.portals[0].id);
			select('type', '', {
				name: '', id: '', portalId, description: '', icon: 'fa-ticket', cid: '', visibility: 'public', teamId: '', priority: 'normal', tags: [],
				titleTemplate: '{{summary}}', deflect: true, enabled: true,
				fields: [
					{ key: 'summary', type: 'text', label: 'Summary', required: true, placeholder: 'One line: what do you need?', audience: 'public' },
					{ key: 'details', type: 'textarea', label: 'Details', required: false, audience: 'public' },
				],
			});
			state.sel.tab = 'details';
			render();
		});
		$root.on('click.sdadmin', '[data-tab]', function (e) {
			e.preventDefault();
			state.sel.tab = this.dataset.tab;
			render();
		});

		// Portal fields
		$root.on('input.sdadmin change.sdadmin', '[data-p]', function () {
			const k = this.dataset.p;
			let v = this.value;
			if (k === 'agentGroups') v = v.split(',').map(s => s.trim()).filter(Boolean);
			if (k === 'keyPrefix') v = v.toUpperCase();
			draft()[k] = v;
			if (k === 'name' && state.sel.isNew) {
				draft().id = slug(v);
				$root.find('[data-p="id"]').val(draft().id);
			}
		});
		$root.on('click.sdadmin', '.sd-icon-pick button', function () {
			const scope = $(this).closest('.sd-icon-pick').data('scope');
			draft().icon = this.dataset.icon;
			$(this).addClass('active').siblings().removeClass('active');
			if (scope === 't') { $root.find('.sd-preview-head .sd-type-icon i, .sd-editor-title h5 i').attr('class', `fa ${this.dataset.icon}`); }
		});

		// Type fields
		$root.on('input.sdadmin change.sdadmin', '[data-t]', function (e) {
			const k = this.dataset.t;
			let v = this.type === 'checkbox' ? this.checked : this.value;
			if (this.type === 'radio' && !this.checked) return;
			if (k === 'tags') v = v.split(',').map(s => s.trim()).filter(Boolean);
			draft()[k] = v;
			if (k === 'name' && state.sel.isNew) { draft().id = slug(v); $root.find('[data-t="id"]').val(draft().id); }
			if ((k === 'visibility' || k === 'cid') && e.type === 'change') { render(); return; }
			refreshPreview();
		});
		$root.on('click.sdadmin', '[data-insert]', function () {
			const $in = $root.find('[data-t="titleTemplate"]');
			const el = $in.get(0);
			const at = el.selectionStart != null ? el.selectionStart : el.value.length;
			el.value = `${el.value.slice(0, at)}${this.dataset.insert}${el.value.slice(at)}`;
			$in.trigger('input').trigger('focus');
		});

		// Form builder
		$root.on('click.sdadmin', '[data-add-field]', function () {
			const type = this.dataset.addField;
			const fields = draft().fields = draft().fields || [];
			let key = keyOf(FIELD_TYPES[type]);
			let n = 2;
			while (fields.some(f => f.key === key)) { key = `${keyOf(FIELD_TYPES[type])}_${n}`; n += 1; }
			const f = { key, type, label: FIELD_TYPES[type], required: false, audience: 'public' };
			if (type === 'select' || type === 'multiselect') f.options = [{ label: 'Option 1' }, { label: 'Option 2' }];
			fields.push(f);
			state.sel.open = { [fields.length - 1]: true };
			render();
			$root.find(`.sd-fb-field[data-i="${fields.length - 1}"] .sd-fb-label`).trigger('focus').trigger('select');
		});
		$root.on('click.sdadmin', '[data-remove-field]', function () {
			const i = parseInt($(this).closest('.sd-fb-field').data('i'), 10);
			const removed = draft().fields.splice(i, 1)[0];
			draft().fields.forEach((f) => { if (f.showIf && f.showIf.field === removed.key) delete f.showIf; });
			state.sel.open = {};
			render();
		});
		$root.on('click.sdadmin', '[data-move]', function () {
			const i = parseInt($(this).closest('.sd-fb-field').data('i'), 10);
			const j = i + parseInt(this.dataset.move, 10);
			const fields = draft().fields;
			if (j < 0 || j >= fields.length) return;
			[fields[i], fields[j]] = [fields[j], fields[i]];
			// A condition must point at an earlier field.
			fields.forEach((f, idx) => {
				if (f.showIf && !fields.slice(0, idx).some(g => g.key === f.showIf.field)) delete f.showIf;
			});
			state.sel.open = state.sel.open[i] ? { [j]: true } : {};
			render();
		});
		$root.on('click.sdadmin', '[data-toggle-field]', function () {
			const i = parseInt($(this).closest('.sd-fb-field').data('i'), 10);
			state.sel.open[i] = !state.sel.open[i];
			$(this).closest('.sd-fb-field').toggleClass('open', !!state.sel.open[i]).find('.sd-fb-more').attr('hidden', !state.sel.open[i]);
		});
		$root.on('input.sdadmin change.sdadmin', '[data-f]', function (e) {
			const i = parseInt($(this).closest('.sd-fb-field').data('i'), 10);
			const f = draft().fields[i];
			const k = this.dataset.f;
			const v = this.type === 'checkbox' ? this.checked : this.value;
			if (k === 'showIf.field') {
				if (!v) delete f.showIf;
				else {
					const parent = draft().fields.find(g => g.key === v);
					f.showIf = { field: v, equals: parent && parent.options && parent.options[0] ? parent.options[0].label : (parent && parent.type === 'checkbox' ? 'yes' : '') };
				}
				render();
				return;
			}
			const oldKey = f.key;
			setPath(f, k, v);
			if (k === 'label' && (!f.key || f.key === keyOf(this.defaultValue))) {
				f.key = keyOf(v);
				$(this).closest('.sd-fb-field').find('[data-f="key"]').val(f.key);
				this.defaultValue = v;
			}
			if (f.key !== oldKey) {
				draft().fields.forEach((g) => { if (g.showIf && g.showIf.field === oldKey) g.showIf.field = f.key; });
				draft().titleTemplate = String(draft().titleTemplate || '').split(`{{${oldKey}}}`).join(`{{${f.key}}}`);
			}
			if (k === 'type') {
				if ((v === 'select' || v === 'multiselect') && !(f.options && f.options.length)) f.options = [{ label: 'Option 1' }, { label: 'Option 2' }];
				if (v === 'checkbox') f.required = false;
			}
			if (e.type === 'change' && ['type', 'audience', 'onCard', 'required'].includes(k)) { render(); return; }
			refreshPreview();
		});
		$root.on('input.sdadmin change.sdadmin', '[data-o]', function () {
			const i = parseInt($(this).closest('.sd-fb-field').data('i'), 10);
			const j = parseInt($(this).closest('.sd-fb-opt').data('j'), 10);
			const o = draft().fields[i].options[j];
			o[this.dataset.o] = this.value;
			if (!o.priority) delete o.priority;
			refreshPreview();
		});
		$root.on('click.sdadmin', '[data-add-opt]', function () {
			const i = parseInt($(this).closest('.sd-fb-field').data('i'), 10);
			const f = draft().fields[i];
			f.options = f.options || [];
			f.options.push({ label: `Option ${f.options.length + 1}` });
			render();
		});
		$root.on('click.sdadmin', '[data-remove-opt]', function () {
			const i = parseInt($(this).closest('.sd-fb-field').data('i'), 10);
			const j = parseInt($(this).closest('.sd-fb-opt').data('j'), 10);
			draft().fields[i].options.splice(j, 1);
			render();
		});

		// Save / delete
		$root.on('click.sdadmin', '[data-action="save-portal"]', () => {
			const p = draft();
			call('put', `/admin/portals/${encodeURIComponent(p.id || slug(p.name))}`, p).then((saved) => {
				const idx = state.portals.findIndex(x => x.id === saved.id);
				if (idx >= 0) state.portals[idx] = saved; else state.portals.push(saved);
				app.alertSuccess('Portal saved');
				select('portal', saved.id);
			}).catch(err => app.alertError(err.message));
		});
		$root.on('click.sdadmin', '[data-action="delete-portal"]', () => {
			require(['bootbox'], bootbox => bootbox.confirm(`Delete the portal “${esc(draft().name)}”?`, (ok) => {
				if (!ok) return;
				call('del', `/admin/portals/${encodeURIComponent(state.sel.id)}`).then(() => {
					state.portals = state.portals.filter(p => p.id !== state.sel.id);
					state.sel = null;
					render();
				}).catch(err => app.alertError(err.message));
			}));
		});
		$root.on('click.sdadmin', '[data-action="save-type"]', () => {
			const t = draft();
			call('put', `/admin/types/${encodeURIComponent(t.id || slug(t.name))}`, t).then((saved) => {
				const idx = state.types.findIndex(x => x.id === saved.id);
				if (idx >= 0) state.types[idx] = saved; else state.types.push(saved);
				app.alertSuccess(`Saved “${saved.name}” (form version ${saved.version})`);
				select('type', saved.id);
			}).catch(err => app.alertError(err.message));
		});
		$root.on('click.sdadmin', '[data-action="delete-type"]', () => {
			require(['bootbox'], bootbox => bootbox.confirm(`Delete the request type “${esc(draft().name)}”? Requests already opened keep their answers.`, (ok) => {
				if (!ok) return;
				call('del', `/admin/types/${encodeURIComponent(state.sel.id)}`).then(() => {
					state.types = state.types.filter(t => t.id !== state.sel.id);
					state.sel = null;
					render();
				}).catch(err => app.alertError(err.message));
			}));
		});
	}

	// --- Previews ---------------------------------------------------------

	let previewValues = {};

	function refreshPreview() {
		if (!state.sel || state.sel.kind !== 'type' || !Form) return;
		const t = draft();
		const $form = $('.sd-preview-form');
		if (!$form.length) return;
		const fields = (t.fields || []).filter(f => f.label);
		Form.render($form, fields, previewValues, {
			prefix: 'sd-pv',
			onChange(values) { previewValues = values; topicPreview(t, values); },
		});
		topicPreview(t, Form.collect($form));
	}

	function display(f, v) {
		if (v == null || v === '' || (Array.isArray(v) && !v.length)) return '';
		if (f.type === 'checkbox') return v ? 'Yes' : 'No';
		return Array.isArray(v) ? v.join(', ') : String(v);
	}

	function sample(f) {
		return { text: 'Can\'t reach the VPN from home', textarea: 'Since this morning the client says "authentication failed".', number: '3', select: f.options && f.options[0] ? f.options[0].label : '', multiselect: f.options && f.options[0] ? f.options[0].label : '', checkbox: 'Yes', date: '2026-12-01', email: 'me@example.com', url: 'https://example.com' }[f.type];
	}

	function topicPreview(t, values) {
		const fields = (t.fields || []).filter(f => f.label);
		const portal = state.portals.find(p => p.id === t.portalId) || {};
		const key = `${portal.keyPrefix || 'SD'}-42`;
		const val = f => display(f, values[f.key]) || sample(f) || '';
		const title = String(t.titleTemplate || `{{${fields[0] ? fields[0].key : ''}}}`).replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (m, k) => {
			if (k === 'type') return t.name || '';
			if (k === 'key') return key;
			if (k === 'user') return app.user.username;
			if (k === 'portal') return portal.name || '';
			const f = fields.find(x => x.key === k);
			return f && f.audience !== 'agents' ? val(f) : '';
		}).trim() || `${t.name} request`;
		const pub = fields.filter(f => f.audience !== 'agents');
		const agents = fields.filter(f => f.audience === 'agents');
		const short = pub.filter(f => f.type !== 'textarea');
		const long = pub.filter(f => f.type === 'textarea');
		$('.sd-topic-preview-body').html(`
			<div class="sd-tp-title">${esc(title)}</div>
			<table class="sd-tp-table"><tr><th>Request</th><th><strong>${esc(key)}</strong> · ${esc(t.name || '')}</th></tr>${short.map(f => `<tr><td class="text-muted">${esc(f.label)}</td><td>${esc(val(f)) || '<span class="text-muted">—</span>'}</td></tr>`).join('')}</table>
			${long.map(f => `<div class="sd-tp-long"><strong>${esc(f.label)}</strong><p>${esc(val(f))}</p></div>`).join('')}
			<div class="sd-tp-foot"><em>Submitted through the ${esc(portal.name ? `${portal.name} ` : '')}service desk.</em></div>
			${agents.length ? `<div class="sd-tp-agents"><i class="fa fa-eye-slash"></i> Kept out of the topic, shown only to the reporter and support: ${agents.map(f => `<strong>${esc(f.label)}</strong>`).join(', ')}</div>` : ''}`);
	}

	return Admin;
});
