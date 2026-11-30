'use strict';

// Renders a request type's fields as a form, live-applies "show only when"
// conditions, and collects answers. Shared by the portal, the edit dialog on a
// request topic, and the ACP form-builder preview. The server re-validates
// everything (lib/schema.js); this is only for a pleasant form.

define('servicedesk/form', [], function () {
	const Form = {};

	function esc(s) {
		return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
			.replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}
	Form.esc = esc;

	function inputId(prefix, key) { return `${prefix}-${key}`; }

	function control(f, value, prefix) {
		const id = inputId(prefix, f.key);
		const req = f.required ? ' required' : '';
		const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '';
		const v = value == null ? '' : value;
		switch (f.type) {
			case 'textarea':
				return `<textarea class="form-control" id="${id}" name="${esc(f.key)}" rows="5"${ph}${req}>${esc(v)}</textarea>`;
			case 'number':
				return `<input type="number" class="form-control" id="${id}" name="${esc(f.key)}" value="${esc(v)}"${f.min != null ? ` min="${f.min}"` : ''}${f.max != null ? ` max="${f.max}"` : ''}${ph}${req}>`;
			case 'date':
				return `<input type="date" class="form-control" id="${id}" name="${esc(f.key)}" value="${esc(v)}"${req}>`;
			case 'email':
			case 'url':
				return `<input type="${f.type}" class="form-control" id="${id}" name="${esc(f.key)}" value="${esc(v)}"${ph}${req}>`;
			case 'checkbox':
				return `<div class="form-check form-switch"><input type="checkbox" class="form-check-input" role="switch" id="${id}" name="${esc(f.key)}"${v === true || v === 'true' ? ' checked' : ''}><label class="form-check-label" for="${id}">${esc(f.placeholder || 'Yes')}</label></div>`;
			case 'select': {
				const opts = (f.options || []).map(o => `<option value="${esc(o.label)}"${o.label === v ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
				return `<select class="form-select" id="${id}" name="${esc(f.key)}"${req}><option value="">${esc(f.placeholder || 'Choose…')}</option>${opts}</select>`;
			}
			case 'multiselect': {
				const chosen = Array.isArray(v) ? v : [];
				return `<div class="sd-chips" id="${id}" data-multi="${esc(f.key)}">${(f.options || []).map((o, i) => `
					<input type="checkbox" class="btn-check" id="${id}-${i}" value="${esc(o.label)}" autocomplete="off"${chosen.includes(o.label) ? ' checked' : ''}>
					<label class="sd-chip" for="${id}-${i}">${esc(o.label)}</label>`).join('')}</div>`;
			}
			default:
				return `<input type="text" class="form-control" id="${id}" name="${esc(f.key)}" value="${esc(v)}"${ph}${req} maxlength="300">`;
		}
	}

	function fieldHtml(f, value, prefix, opts) {
		const agents = f.audience === 'agents';
		const badge = agents ? `<span class="sd-field-private" title="${esc(opts.agentsNote || 'Only you and the support team will see this answer')}"><i class="fa fa-eye-slash"></i> ${esc(opts.agentsLabel || 'Only visible to support')}</span>` : '';
		const label = f.type === 'checkbox' ?
			`<div class="sd-label">${esc(f.label)}${f.required ? ' <span class="sd-req">*</span>' : ''} ${badge}</div>` :
			`<label class="sd-label" for="${inputId(prefix, f.key)}">${esc(f.label)}${f.required ? ' <span class="sd-req">*</span>' : ''} ${badge}</label>`;
		return `<div class="sd-field sd-type-${esc(f.type)}" data-key="${esc(f.key)}">
			${label}
			${control(f, value, prefix)}
			${f.help ? `<div class="sd-help">${esc(f.help)}</div>` : ''}
			<div class="sd-error" hidden></div>
		</div>`;
	}

	// container: element or jQuery; fields: type.fields; values: answers to prefill.
	Form.render = function (container, fields, values, opts) {
		opts = opts || {};
		const $c = $(container);
		const prefix = opts.prefix || 'sd';
		$c.addClass('sd-form').html(fields.map(f => fieldHtml(f, (values || {})[f.key], prefix, opts)).join(''));
		$c.data('sd-fields', fields);
		$c.off('.sdform').on('input.sdform change.sdform', () => {
			Form.applyConditions($c);
			if (opts.onChange) opts.onChange(Form.collect($c));
		});
		Form.applyConditions($c);
		return $c;
	};

	function rawValues($c) {
		const out = {};
		($c.data('sd-fields') || []).forEach((f) => {
			const $f = $c.find(`.sd-field[data-key="${f.key}"]`);
			if (f.type === 'checkbox') out[f.key] = $f.find('input[type=checkbox]').is(':checked');
			else if (f.type === 'multiselect') out[f.key] = $f.find('input.btn-check:checked').map((i, el) => el.value).get();
			else out[f.key] = $f.find('input,select,textarea').first().val();
		});
		return out;
	}

	function visible(f, values, byKey) {
		if (!f.showIf) return true;
		const parent = byKey[f.showIf.field];
		if (parent && !visible(parent, values, byKey)) return false;
		const v = values[f.showIf.field];
		if (Array.isArray(v)) return v.includes(f.showIf.equals);
		if (typeof v === 'boolean') return (v && (f.showIf.equals === 'yes' || f.showIf.equals === 'true')) || String(v) === f.showIf.equals;
		return String(v == null ? '' : v) === f.showIf.equals;
	}

	Form.applyConditions = function ($c) {
		const fields = $c.data('sd-fields') || [];
		const byKey = {};
		fields.forEach((f) => { byKey[f.key] = f; });
		const values = rawValues($c);
		fields.forEach((f) => {
			const show = visible(f, values, byKey);
			const $f = $c.find(`.sd-field[data-key="${f.key}"]`);
			$f.toggleClass('sd-hidden', !show);
			$f.find('[required]').prop('disabled', !show);
		});
	};

	// Only visible fields' answers, empty ones dropped.
	Form.collect = function (container) {
		const $c = $(container);
		const fields = $c.data('sd-fields') || [];
		const byKey = {};
		fields.forEach((f) => { byKey[f.key] = f; });
		const values = rawValues($c);
		const out = {};
		fields.forEach((f) => {
			if (!visible(f, values, byKey)) return;
			const v = values[f.key];
			if (v === '' || v == null || (Array.isArray(v) && !v.length)) return;
			out[f.key] = v;
		});
		return out;
	};

	// Client-side required check; returns true when OK and marks the first gap.
	Form.check = function (container) {
		const $c = $(container);
		const fields = $c.data('sd-fields') || [];
		const values = Form.collect($c);
		let ok = true;
		$c.find('.sd-error').attr('hidden', true).text('');
		$c.find('.is-invalid').removeClass('is-invalid');
		fields.forEach((f) => {
			const $f = $c.find(`.sd-field[data-key="${f.key}"]`);
			if ($f.hasClass('sd-hidden') || !f.required) return;
			const v = values[f.key];
			if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length)) {
				$f.find('.sd-error').text(`${f.label} is required.`).attr('hidden', false);
				$f.find('input,select,textarea').first().addClass('is-invalid');
				if (ok) $f.find('input,select,textarea').first().trigger('focus');
				ok = false;
			}
		});
		return ok;
	};

	Form.showError = function (container, message) {
		const $c = $(container);
		// Server errors name the field label: put it under that field when we can.
		const fields = $c.data('sd-fields') || [];
		const hit = fields.find(f => message && message.indexOf(f.label) === 0);
		if (hit) {
			const $f = $c.find(`.sd-field[data-key="${hit.key}"]`);
			$f.find('.sd-error').text(message).attr('hidden', false);
			$f.find('input,select,textarea').first().addClass('is-invalid').trigger('focus');
			return true;
		}
		return false;
	};

	return Form;
});
