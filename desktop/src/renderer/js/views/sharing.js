// Sharing: consent-based contacts, alert rules built on zones, and quiet hours.
import { $, h, call, busy, ask, fmtCoord, fmtDist, ago, fillSelect } from '../dom.js';
import { app } from '../controller.js';

const root = () => $('#view-sharing');
let pairTimer = null;
// Form values survive re-renders of the view.
const form = { contactId: '*', type: 'enter', zoneId: '', radiusM: 1000 };

const RULE_TEXT = {
  enter: (who, zone) => `${who} arrives at ${zone.name}`,
  leave: (who, zone) => `${who} leaves ${zone.name}`,
  beyond: (who, zone, r) => `${who} goes farther than ${fmtDist(r.radiusM)} from ${zone.name}`,
  near: (who, zone, r) => `${who} comes within ${fmtDist(r.radiusM)} of ${zone.name}`,
};

export function init() {
  $('#pairClose').addEventListener('click', () => $('#pairDialog').close());
  $('#pairDialog').addEventListener('close', () => clearInterval(pairTimer));
  $('#pairUri').addEventListener('focus', (e) => e.target.select());
}

async function openPairing() {
  const p = await call('sync:pairing');
  $('#pairQr').src = p.qr;
  $('#pairUri').value = p.uri;
  const tick = () => {
    const left = Math.max(0, Math.round((p.expiresAt - Date.now()) / 1000));
    $('#pairMeta').textContent = left
      ? `This desktop: ${p.host}:${p.port} · expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
      : 'This code has expired. Close this and create a new one.';
  };
  tick();
  clearInterval(pairTimer);
  pairTimer = setInterval(tick, 1000);
  $('#pairDialog').showModal();
}

function contactsCell() {
  const { contacts, sync } = app.state;
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, `Contacts · ${contacts.length}`),
      h('button', { class: 'primary', disabled: !sync.running, title: sync.running ? '' : 'Turn on companion sync first', onclick: (e) => busy(e.currentTarget, openPairing) }, 'Pair a device')),
    h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: sync.running, onchange: async (e) => {
        const box = e.target;
        try { await call('sync:set', { enabled: box.checked }); } catch { box.checked = !box.checked; }
      } }), h('i'), 'Companion sync'),
    h('p', { class: 'hint' }, sync.running
      ? `Listening on ${sync.host}:${sync.port} for paired companions on this network. Desktop key ${sync.fingerprint}.`
      : 'Off. Nothing is listening on the network and no one can pair.'),
    contacts.length
      ? h('div', {}, contacts.map((c) => h('div', { class: 'contact' },
          h('div', { class: 'head' },
            h('i', { class: `lamp ${c.online ? 'ok' : ''}`, title: c.online ? 'Connected' : 'Not connected' }),
            h('input', { class: 'grow', value: c.name, maxlength: 40, 'aria-label': 'Contact name', onchange: (e) => call('contact:update', { id: c.id, name: e.target.value }).catch(() => {}) }),
            h('span', { class: `tag ${c.sharing ? 'ok' : ''}` }, c.sharing ? 'Sharing with you' : 'Not sharing')),
          h('dl', { class: 'facts' },
            h('dt', {}, 'Last seen'), h('dd', {}, c.last ? h('span', {}, h('span', { class: 'mono' }, fmtCoord(c.last)), ` · ${ago(c.last.ts)}${c.last.acc ? ` · ±${Math.round(c.last.acc)} m` : ''}`) : 'No location held'),
            h('dt', {}, 'Paired'), h('dd', {}, new Date(c.pairedAt).toLocaleDateString()),
            h('dt', {}, 'Device key'), h('dd', { class: 'mono' }, c.fingerprint)),
          h('div', { class: 'row center' },
            h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: c.notify, onchange: (e) => call('contact:update', { id: c.id, notify: e.target.checked }).catch(() => {}) }), h('i'), 'Notify me'),
            h('label', { class: 'switch', title: 'Mark this as your own phone: it is shown as “You” on the map and Overview' }, h('input', { type: 'checkbox', checked: c.self, onchange: (e) => call('contact:update', { id: c.id, self: e.target.checked }).catch(() => {}) }), h('i'), 'My own device'),
            h('span', { class: 'spacer' }),
            c.last && c.sharing ? h('button', { onclick: () => { app.show('map'); app.focusMap(c.last.lat, c.last.lon); } }, 'Show on map') : null,
            h('button', { class: 'quiet danger', onclick: async () => {
              if (await ask({ title: `Remove ${c.name}?`, body: 'Their device will be told, and their location and alerts are deleted here.', confirm: 'Remove contact', danger: true })) call('contact:remove', { id: c.id });
            } }, 'Remove')))))
      : h('p', { class: 'empty' }, 'No contacts. A contact appears only after they install the companion app and scan a one-time code from this screen.'),
    h('div', { class: 'prose' },
      h('p', {}, h('b', {}, 'Consent by design. '), 'Pairing alone shares nothing: the contact switches sharing on from their own device, sees which alerts exist about them, and can pause or withdraw at any time. Withdrawing deletes their data here.'),
      h('p', {}, h('b', {}, 'Private. '), 'Locations travel encrypted between the two devices on your local network. Nothing is uploaded.')));
}

function alertsCell() {
  const { rules, zones, contacts, settings } = app.state;
  const contactSel = h('select', { 'aria-label': 'Who', onchange: (e) => (form.contactId = e.target.value) });
  fillSelect(contactSel, [['*', 'Anyone'], ...contacts.map((c) => [c.id, c.name])]);
  contactSel.value = [...contactSel.options].some((o) => o.value === form.contactId) ? form.contactId : '*';

  const zoneSel = h('select', { 'aria-label': 'Zone', disabled: !zones.length, onchange: (e) => (form.zoneId = e.target.value) });
  fillSelect(zoneSel, zones.length ? zones.map((z) => [z.id, z.name]) : [['', 'No zones yet']]);
  if (zones.some((z) => z.id === form.zoneId)) zoneSel.value = form.zoneId;
  else form.zoneId = zoneSel.value;

  const radius = h('label', { class: 'full', hidden: !['beyond', 'near'].includes(form.type) }, 'Distance (m)',
    h('input', { class: 'mono', type: 'number', min: 10, max: 500000, step: 10, value: form.radiusM, onchange: (e) => (form.radiusM = Number(e.target.value)) }));
  const typeSel = h('select', { 'aria-label': 'Event', onchange: (e) => { form.type = e.target.value; radius.hidden = !['beyond', 'near'].includes(form.type); } },
    h('option', { value: 'enter' }, 'arrives at'), h('option', { value: 'leave' }, 'leaves'),
    h('option', { value: 'beyond' }, 'goes farther than a distance from'), h('option', { value: 'near' }, 'comes within a distance of'));
  typeSel.value = form.type;

  const q = settings.quietHours;
  const saveQuiet = (patch) => call('settings:save', { quietHours: { ...q, ...patch } }).catch(() => {});

  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, `Alerts · ${rules.length}`)),
    h('div', { class: 'rule-form' },
      h('label', {}, 'When', contactSel),
      h('label', {}, 'Does this', typeSel),
      radius,
      h('label', {}, 'Zone', zoneSel),
      h('div', { class: 'row' }, h('button', { class: 'grow', disabled: !zones.length, onclick: (e) => busy(e.currentTarget, () => call('entity:save', { collection: 'rules', item: { ...form, enabled: true } })) }, 'Add alert'))),
    zones.length ? null : h('p', { class: 'hint' }, 'Alerts need a zone. Create one on the Map under Zones.'),
    rules.length
      ? h('div', { class: 'rows' }, rules.map((r) => {
          const zone = zones.find((z) => z.id === r.zoneId);
          const contact = contacts.find((c) => c.id === r.contactId);
          const who = r.contactId === '*' ? 'Anyone' : contact ? contact.name : 'Removed contact';
          return h('div', { class: 'rowi' },
            h('label', { class: 'switch', title: 'Enable this alert' },
              h('input', { type: 'checkbox', checked: r.enabled, 'aria-label': 'Enable alert', onchange: (e) => call('entity:save', { collection: 'rules', item: { ...r, enabled: e.target.checked } }).catch(() => {}) }), h('i')),
            h('div', { class: 'meta' }, h('b', {}, zone ? RULE_TEXT[r.type](who, zone, r) : 'Zone removed')),
            h('div', { class: 'actions' }, h('button', { class: 'quiet danger', onclick: () => call('entity:delete', { collection: 'rules', id: r.id }) }, 'Delete')));
        }))
      : h('p', { class: 'empty' }, 'No alerts yet.'),
    h('header', {}, h('h2', {}, 'Quiet hours')),
    h('div', { class: 'row wrap' },
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: q.enabled, onchange: (e) => saveQuiet({ enabled: e.target.checked }) }), h('i'), 'Hold notifications'),
      h('label', {}, 'From', h('input', { type: 'time', value: q.start.padStart(5, '0'), onchange: (e) => saveQuiet({ start: e.target.value }) })),
      h('label', {}, 'Until', h('input', { type: 'time', value: q.end.padStart(5, '0'), onchange: (e) => saveQuiet({ end: e.target.value }) }))),
    h('p', { class: 'hint' }, 'During quiet hours alerts are still recorded in the activity log, just not shown.'));
}

export function render() {
  root().replaceChildren(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Sharing'), h('p', { class: 'sub' }, 'People who chose to share their location with you, and alerts about where they are.'))),
    h('div', { class: 'console sharing-grid' }, contactsCell(), alertsCell()));
}
