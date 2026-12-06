import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const staticRoot = process.env.ADMIN_STATIC_DIR || fileURLToPath(new URL('../admin/', import.meta.url));
const source = await readFile(resolve(staticRoot, 'admin.js'), 'utf8');
assert.match(source, /\nboot\(\);\s*$/);

// Exercise the actual navigation, table actions and form submit handlers without
// browser dependencies or network access. Only this isolated DOM fixture is fake.
class Element {
  constructor(tag, text = '') { this.tagName = tag.toUpperCase(); this.className = ''; this.children = []; this.dataset = {}; this.attributes = {}; this.listeners = new Map(); this.value = ''; this.checked = false; this.disabled = false; this.ownText = text; }
  get parentElement() { return this.parent ?? null; }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.ownText = String(text); this.children = []; }
  append(...nodes) { for (const value of nodes) { const node = typeof value === 'string' ? new Element('#text', value) : value; node.parent = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.ownText = ''; this.append(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); if (name === 'class') this.className = String(value); }
  setAttributeNS(_namespace, name, value) { this.setAttribute(name, value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; delete this[name]; }
  get classList() {
    const node = this;
    return {
      contains(name) { return node.className.split(/\s+/).includes(name); },
      add(name) { const names = new Set(node.className.split(/\s+/).filter(Boolean)); names.add(name); node.className = [...names].join(' '); },
      remove(name) { node.className = node.className.split(/\s+/).filter(value => value && value !== name).join(' '); },
      toggle(name, enabled) { const names = new Set(node.className.split(/\s+/).filter(Boolean)); const next = enabled ?? !names.has(name); if (next) names.add(name); else names.delete(name); node.className = [...names].join(' '); return next; },
    };
  }
  matches(selector) {
    const parts = selector.trim().split(/\s+/);
    const simple = (node, value) => value.startsWith('.') ? node.classList.contains(value.slice(1)) : value.startsWith('#') ? node.id === value.slice(1) : node.tagName === value.toUpperCase();
    if (!simple(this, parts.pop())) return false;
    let ancestor = this.parent;
    while (parts.length) { const value = parts.pop(); while (ancestor && !simple(ancestor, value)) ancestor = ancestor.parent; if (!ancestor) return false; ancestor = ancestor.parent; }
    return true;
  }
  querySelectorAll(selector) { const selectors = selector.split(',').map(value => value.trim()); const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll('*')]); return selector === '*' ? descendants : descendants.filter(node => selectors.some(value => node.matches(value))); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type, handler, options = {}) { this.listeners.set(type, [...(this.listeners.get(type) || []), { handler, once: !!options.once }]); }
  async emit(type) { for (const listener of [...(this.listeners.get(type) || [])]) { if (listener.once) this.listeners.set(type, this.listeners.get(type).filter(value => value !== listener)); await listener.handler({ preventDefault() {}, currentTarget: this }); } }
  showModal() { this.open = true; }
  close() { this.open = false; return this.emit('close'); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
}

function fixture(role = 'root') {
  const body = new Element('body'), app = new Element('div'); app.id = 'app'; body.append(app);
  const document = { body, createElement: tag => {
    const element = new Element(tag);
    if (tag === 'canvas') element.getContext = () => ({ measureText: value => ({ width: [...value].length * 40 }) });
    return element;
  }, createElementNS: (namespaceURI, tag) => Object.assign(new Element(tag), { namespaceURI }), createTextNode: text => new Element('#text', text), querySelector: selector => body.querySelector(selector), querySelectorAll: selector => body.querySelectorAll(selector), title: '' };
  const calls = [], fetches = [], replies = [], windowEvents = new Map();
  const location = new URL('https://admin.example.test/admin/#overview');
  const history = { state: null, replaceState(state, _title, href) { this.state = state; location.href = href; } };
  const window = { addEventListener: (type, handler) => windowEvents.set(type, handler), printCalls: 0, print() { this.printCalls++; } };
  const context = vm.createContext({ document, window, location, history, URL, URLSearchParams, setTimeout: () => 0, clearTimeout() {}, fetch: async (path, options = {}) => { fetches.push({ path, ...options }); if (path.endsWith('/rental/capabilities')) return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) }; if (path.endsWith('/auth/wiki-projects')) return { ok: true, json: async () => ({ items: [] }) }; calls.push({ path, ...options }); return { ok: true, json: async () => replies.length ? replies.shift() : path.startsWith('/api/v2/rental/admin/venues') ? { items: [{ id: 11, name: 'Synthetic venue', status: 'active', useFeeCents: 2000, depositCents: 10000, version: 3 }] } : ({ id: 11, role: JSON.parse(options.body || '{}').role }) }; }, pageLoads: 0 });
  vm.runInContext(source.replace(/\nboot\(\);\s*$/, '') + '\nconst originalLoadPage = loadPage; loadPage = () => { pageLoads++; }; globalThis.spec = { loadPage: originalLoadPage, useRealPages: () => { loadPage = originalLoadPage; }, heading, renderMerchants, renderMerchantContext, selectManagementMerchant, openMerchantVenues, refreshMerchants, managementMerchantId, managementMerchant, renderBranding, checkedBranding, venueAppearanceDialog, canManageBranding, canOpenPage, setPage: page => { state.page = page; }, api, merchantDialog, transferDialog, createDeviceDialog, configureDialog, venueDialog, renderVenues, renderToolbar, canManageVenues, canUseAdmin, canManageUsers, assignableRoles, roleLabel, completeLogin, boot, shell, deviceRow, deviceQrDialog, userRow, roleDialog, setContext: (merchant, merchants = []) => { state.merchantGeneration++; state.merchant = merchant; state.merchantId = merchant?.id || null; state.merchants = merchants; }, setUser: value => { state.user = value; }, advanceLogin: () => { state.loginGeneration++; }, getUser: () => state.user, getPage: () => state.page, getUserScope: () => state.filters.users.scope };', context);
  context.spec.setUser({ id: 10, role });
  return { context, spec: context.spec, document, app, calls, fetches, replies, windowEvents };
}
function controls(fixture) {
  const dialog = fixture.document.querySelector('dialog'), form = dialog.querySelector('form');
  return { dialog, form, select: form.querySelector('select'), reason: form.querySelector('textarea'), checked: form.querySelector('input'), submit: form.querySelectorAll('button').find(button => button.type === 'submit') };
}
function roleMerchantContext(fixture) {
  const first = { id: 1, code: 'first', name: 'First', status: 'active' }, second = { id: 2, code: 'second', name: 'Second', status: 'active' };
  fixture.spec.setContext(first, [first, second]); return { first, second };
}
function merchantField(form, label) {
  return form.querySelectorAll('label').find(node => node.children[0]?.textContent === label)?.querySelector('input,select,textarea') || null;
}
function assertNoEntryControls(form) {
  for (const label of ['小程序入口', '入口域名', '小程序 AppID', '入口名称', '新用户注册', '小程序 AppSecret']) assert.equal(merchantField(form, label), null, 'Unexpected platform control: ' + label);
  assert.equal(form.querySelectorAll('input').some(input => input.type === 'url'), false);
  assert.deepEqual(form.querySelectorAll('input,select,textarea').filter(input => input.required).map(input => input.parent.children[0].textContent), ['商户名称', '商户编号']);
}
async function selectRole(controls, role) { controls.select.value = role; await controls.select.emit('change'); controls.checked.checked = true; await controls.checked.emit('change'); controls.reason.value = 'Synthetic role-change test'; }
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function expiredSessionReply() { return { ok: false, status: 401, json: async () => ({ message: 'Synthetic expired session' }) }; }
// These are deliberately synthetic PEM-shaped strings, never usable payment keys.
const syntheticPem = (kind, body = 'U1lOVEhFVElDLU9OTFk=') => `-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----`;
async function credentialFixture() {
  const f = fixture('root'), first = { id: 2, code: 'merchant_2', name: 'First' }, second = { id: 3, code: 'merchant_3', name: 'Second' };
  f.spec.setContext(first, [first, second]);
  f.replies.push({ merchant: { ...first, miniappOwnerId: 1, mchId: '2000000002', status: 'draft', payEnabled: false, configuration: {} } });
  await f.spec.merchantDialog(2);
  const dialog = f.document.querySelector('dialog'), form = dialog.querySelector('form'), uploads = form.querySelectorAll('input').filter(input => input.type === 'file');
  assert.equal(uploads.length, 2);
  return { ...f, first, second, dialog, form, privateFile: uploads[0], platformFile: uploads[1], privateKey: merchantField(form, '商户私钥（PEM）'), platformPublicKey: merchantField(form, '微信支付公钥 / 平台证书（PEM）') };
}
function chooseCredentialFile(input, text, options = {}) {
  input.files = [{ size: text.length, text: async () => text, ...options }]; input.value = 'C:\\fakepath\\synthetic.pem';
  return input.emit('change');
}

// All operational roles can establish a session; only adminer/root see users.
for (const role of ['manager', 'adminer', 'root']) {
  const f = fixture(role); f.context.location.hash = '#users'; f.spec.shell();
  const navigation = f.app.querySelector('nav').querySelectorAll('a').map(link => link.dataset.page);
  assert.equal(navigation.includes('users'), role !== 'manager');
  assert.equal(navigation.includes('rental-events'), true);
  assert.equal(navigation.includes('renters'), role !== 'manager');
  assert.equal(navigation.includes('merchants'), true);
  const group = f.app.querySelector('.nav-group'); assert.ok(group);
  assert.equal(group.querySelector('.nav-parent').textContent, role === 'root' ? '商户管理' : '我的商户');
  assert.equal(group.querySelector('.subnav').querySelector('a').dataset.page, 'venues');
  assert.equal(f.app.querySelector('nav').children.some(node => node.tagName === 'A' && node.dataset.page === 'venues'), false);
  assert.equal(navigation.includes('venues'), true);
  assert.equal(f.spec.getPage(), role === 'manager' ? 'overview' : 'users');
  assert.equal(f.spec.canUseAdmin(role), true);
  assert.equal(f.spec.canManageUsers(role), role !== 'manager');
  assert.ok(f.app.textContent.includes(f.spec.roleLabel(role)));
}

const historyTime = '2026-01-02T00:00:00.000Z';
{
  const f = fixture('manager');
  const { first } = roleMerchantContext(f);
  f.spec.setUser({ id: 10, role: 'manager', merchantId: first.id });
  f.context.location.hash = '#rental-events'; f.spec.shell(); f.spec.useRealPages();
  f.replies.push({ items: [{ id: 51, rentalId: 21, deviceName: 'Synthetic headset', uuid: null, sn: '0000123456789012', event: 'RENTAL_ENDED',
    createdAt: historyTime, actorUserId: 10, details: { reason: 'Synthetic return' } }], page: 1, pageSize: 20, total: 1 });
  await f.spec.loadPage();
  assert.equal(f.calls[0].headers['X-Merchant-Id'], String(first.id));
  assert.match(f.app.querySelector('tbody').textContent, /确认归还.*订单 #21.*SN：0000123456789012.*Synthetic return/);
  const event = f.app.querySelector('.toolbar select'); event.value = 'REFUND_SUCCESS';
  f.replies.push({ items: [], page: 1, pageSize: 20, total: 0 });
  await event.emit('change');
  await new Promise(setImmediate);
  assert.equal(new URL(f.calls.at(-1).path, f.context.location.origin).searchParams.get('event'), 'REFUND_SUCCESS');
  assert.match(f.app.textContent, /没有找到匹配的记录/);
}
{
  const f = fixture('adminer');
  const { first } = roleMerchantContext(f);
  f.spec.setUser({ id: 10, role: 'adminer', merchantId: first.id });
  f.context.location.hash = '#renters'; f.spec.shell(); f.spec.useRealPages();
  const item = { id: 24, nickname: 'Synthetic guest', phone: '+12025550101', rentalCount: 2, firstRentalAt: historyTime, lastRentalAt: historyTime };
  f.replies.push({ items: [item], page: 1, pageSize: 20, total: 1 });
  await f.spec.loadPage();
  assert.match(f.app.querySelector('tbody').textContent, /Synthetic guest.*\+12025550101/);
  for (const [key, value] of [['deviceUuid', 'c5b7412b-383d-40ea-b40b-54404ad12f3b'], ['deviceSn', '0000123456789012']]) {
    const search = f.app.querySelector('.toolbar form'), inputs = search.querySelectorAll('input');
    const kind = search.querySelector('select'); kind.value = key; await kind.emit('change');
    inputs[0].value = 'guest'; inputs[1].value = value;
    f.replies.push({ items: [item], page: 1, pageSize: 20, total: 1 });
    await search.emit('submit');
    const query = new URL(f.calls.at(-1).path, f.context.location.origin).searchParams;
    assert.equal(query.get('search'), 'guest'); assert.equal(query.get(key), value);
    assert.equal(query.get(key === 'deviceUuid' ? 'deviceSn' : 'deviceUuid'), null);
    assert.doesNotMatch(f.calls.at(-1).path, /12025550101/);
  }
}
{
  const f = fixture('root'), { first, second } = roleMerchantContext(f), old = deferred();
  f.replies.push({ items: [first, second] });
  f.context.location.hash = '#renters'; f.spec.shell(); f.spec.useRealPages();
  await new Promise(setImmediate);
  f.context.fetch = async (_path, options) => options.headers['X-Merchant-Id'] === String(first.id) ? old.promise :
    { ok: true, json: async () => ({ items: [{ id: 25, nickname: 'Selected merchant guest', rentalCount: 1 }], page: 1, pageSize: 20, total: 1 }) };
  const pending = f.spec.loadPage();
  assert.equal(f.spec.selectManagementMerchant(second), true);
  await f.spec.loadPage();
  old.resolve({ ok: true, json: async () => ({ items: [{ id: 24, nickname: 'Prior merchant guest', phone: '+12025550101', rentalCount: 1 }], page: 1, pageSize: 20, total: 1 }) });
  await pending;
  assert.match(f.app.querySelector('tbody').textContent, /Selected merchant guest/);
  assert.doesNotMatch(f.app.textContent, /Prior merchant guest|12025550101/);
}
{
  const f = fixture('user');
  assert.equal(f.spec.canUseAdmin('user'), false);
  assert.equal(f.spec.canOpenPage('rental-events'), false);
  assert.throws(() => f.spec.completeLogin({ user: { id: 11, role: 'user' } }, () => true), /没有管理权限/);
  f.spec.completeLogin({ user: { id: 12, role: 'adminer' } }, () => true);
  assert.equal(f.spec.getUser().role, 'adminer');
  assert.equal(f.spec.roleLabel('root'), 'ROOT · 超级管理员');
  assert.equal(f.spec.roleLabel('adminer'), '商户管理员');
  assert.equal(f.spec.roleLabel('manager'), '设备管理员');
  assert.equal(f.spec.roleLabel('user'), '普通用户');
}

// The retired spelling cannot log in, gain capabilities or appear as a grant.
{
  const f = fixture('admin');
  assert.equal(f.spec.canUseAdmin('admin'), false);
  assert.equal(f.spec.canManageUsers('admin'), false);
  assert.throws(() => f.spec.completeLogin({ user: { id: 10, role: 'admin' } }, () => true), /没有管理权限/);
  assert.deepEqual(Array.from(f.spec.assignableRoles({ id: 10, role: 'admin' }, { id: 11, role: 'user' })), []);
  assert.deepEqual(Array.from(f.spec.assignableRoles({ id: 10, role: 'root' }, { id: 11, role: 'admin' })), []);
  const root = fixture('root'); roleMerchantContext(root); root.spec.roleDialog({ id: 11, role: 'manager', merchantId: 1, allowedRoles: ['user', 'manager', 'admin', 'adminer'] }); const c = controls(root);
  assert.deepEqual(c.select.querySelectorAll('option').map(option => option.value), ['user', 'manager', 'adminer']);
  await selectRole(c, 'adminer'); c.select.value = 'admin'; await c.form.emit('submit');
  assert.equal(root.calls.length, 0); assert.match(c.form.textContent, /重新核对/);
}

// Protected and same-level rows never render a role-action button.
{
  const f = fixture('adminer');
  for (const user of [{ id: 10, role: 'adminer' }, { id: 11, role: 'adminer' }, { id: 12, role: 'root' }, { id: 13, role: 'user', allowedRoles: [] }]) assert.equal(f.spec.userRow(user).querySelectorAll('button').length, 0);
  assert.equal(f.spec.userRow({ id: 11, role: 'manager' }).querySelectorAll('button').length, 1);
  assert.equal(f.spec.userRow({ id: 11, role: 'user', allowedRoles: ['manager', 'adminer'] }).querySelectorAll('button').length, 0);
  const root = fixture('root');
  assert.equal(root.spec.userRow({ id: 11, role: 'adminer' }).querySelectorAll('button').length, 1);
  for (const user of [{ id: 10, role: 'root' }, { id: 11, role: 'root' }]) assert.equal(root.spec.userRow(user).querySelectorAll('button').length, 0);
  f.spec.roleDialog({ id: 11, role: 'adminer' }); assert.equal(f.document.querySelector('dialog'), null);
}

// The server's allowedRoles can narrow the local policy, never widen it.
{
  const f = fixture('adminer');
  assert.deepEqual(Array.from(f.spec.assignableRoles({ id: 10, role: 'adminer' }, { id: 11, role: 'user', allowedRoles: ['manager', 'adminer', 'user', 'root'] })), ['manager', 'adminer']);
  assert.deepEqual(Array.from(f.spec.assignableRoles({ id: 10, role: 'adminer' }, { id: 11, role: 'manager', allowedRoles: ['user', 'manager', 'adminer'] })), ['user', 'manager']);
  assert.deepEqual(Array.from(f.spec.assignableRoles({ id: 10, role: 'root' }, { id: 11, role: 'adminer', allowedRoles: ['user', 'manager'] })), ['user', 'manager']);
}

// User rows show complete verified phones; legacy tel and unverified fields never imply ownership.
{
  const f = fixture('root'), phoneNumber = '+8613800138000';
  const verified = { id: 11, role: 'user', phoneVerified: true, phoneNumber, tel: '+86 138****8000' };
  const row = f.spec.userRow(verified), cells = row.querySelectorAll('td');
  assert.equal(cells[0].querySelector('.cell-main').textContent, phoneNumber);
  assert.equal(cells[1].querySelector('.cell-main').textContent, phoneNumber);
  assert.match(cells[1].textContent, /微信已验证/); assert.doesNotMatch(row.textContent, /\*\*\*\*/);
  const named = f.spec.userRow({ ...verified, nickname: 'Synthetic renter' });
  assert.equal(named.querySelector('.cell-main').textContent, 'Synthetic renter'); assert.match(named.querySelectorAll('td')[1].textContent, /\+8613800138000/);
  for (const phone of [{ phoneVerified: false, phoneNumber: null }, { tel: phoneNumber }, { phoneVerified: false, phoneNumber }, { phoneVerified: true, tel: phoneNumber }, { phoneVerified: true, phoneNumber: '138****8000' }]) {
    const unverified = f.spec.userRow({ id: 12, role: 'user', ...phone });
    assert.equal(unverified.querySelector('.cell-main').textContent, '用户 #12');
    assert.match(unverified.textContent, /未授权手机号/); assert.match(unverified.textContent, /需本人在小程序授权/);
    assert.doesNotMatch(unverified.textContent, /138|微信已验证/);
  }
}

// Saved profile photos are decorative; names remain text and a failed photo keeps its fallback.
{
  const f = fixture('adminer'), nickname = '<img src=x onerror=alert(1)>', avatar = '/api/v2/rental/profile/avatars/synthetic-profile-token';
  const user = { id: 11, role: 'user', nickname, avatar };
  const row = f.spec.userRow(user), photo = row.querySelector('.user-avatar-image');
  assert.equal(row.querySelector('.cell-main').textContent, nickname); assert.equal(row.querySelector('.cell-main').title, nickname);
  assert.equal(photo.getAttribute('src'), avatar); assert.equal(photo.referrerPolicy, 'no-referrer'); assert.equal(photo.alt, '');
  assert.equal(row.querySelector('.user-avatar').getAttribute('aria-hidden'), 'true'); assert.equal(row.querySelectorAll('img').length, 2); assert.equal(row.querySelector('script'), null);
  await photo.emit('error'); assert.equal(row.querySelector('.user-avatar-image'), null); assert.ok(row.querySelector('.user-avatar').querySelector('.icon'));
  const https = f.spec.userRow({ ...user, avatar: 'https://images.example.test/profile.webp' });
  assert.equal(https.querySelector('.user-avatar-image').getAttribute('src'), 'https://images.example.test/profile.webp');
  for (const source of [null, '', 'javascript:alert(1)', 'data:image/svg+xml,test', 'http://images.example.test/avatar.png', '//images.example.test/avatar.png', '/admin/admin.js', '/api/v2/rental/profile/avatars/../secret', 'https://name:password@images.example.test/avatar.png', 'https://images.example.test/avatar.png#fragment', 'https://images.example.test/white space.png']) {
    const rejected = f.spec.userRow({ ...user, avatar: source });
    assert.equal(rejected.querySelector('.user-avatar-image'), null); assert.ok(rejected.querySelector('.user-avatar').querySelector('.icon'));
  }
  f.spec.setUser({ ...user, id: 10, role: 'adminer' }); f.spec.shell();
  assert.equal(f.app.querySelector('.account-name').children[0].textContent, nickname);
  assert.equal(f.app.querySelector('.account-avatar').querySelector('.user-avatar-image').getAttribute('src'), avatar);
}
console.log('User profile names, safe avatar URLs, broken-image fallbacks and account display verified.');

// Root assigns the merchant and role together after identifying the target by the verified phone.
for (const verified of [true, false]) {
  const user = { id: 11, role: 'user', nickname: 'Synthetic renter', tel: '+8613900139000', phoneVerified: verified, phoneNumber: verified ? '+8613800138000' : null };
  const checkIdentity = node => {
    assert.match(node.textContent, /Synthetic renter（ID 11）/); assert.doesNotMatch(node.textContent, /13900139000/);
    if (verified) { assert.match(node.textContent, /手机号：\+8613800138000（微信已验证）/); assert.doesNotMatch(node.textContent, /未授权手机号/); }
    else { assert.match(node.textContent, /未授权手机号，请由用户本人在小程序授权/); assert.doesNotMatch(node.textContent, /微信已验证/); }
  };
  const role = fixture('root'); const { second } = roleMerchantContext(role); role.spec.roleDialog(user); const c = controls(role); checkIdentity(c.form);
  const merchant = merchantField(c.form, '所属商户'); assert.equal(merchant.value, '1');
  merchant.value = '2'; await merchant.emit('change'); await selectRole(c, 'manager'); c.reason.value = 'Synthetic assignment';
  role.replies.push({ user: { ...user, role: 'manager', merchantId: 2 }, merchant: second });
  await c.form.emit('submit'); assert.equal(role.document.querySelector('dialog'), null); assert.equal(role.context.pageLoads, 1);
  assert.match(role.document.querySelector('.toast').textContent, /所属商户与身份已更新/);
  const written = role.calls.find(call => call.method === 'POST');
  assert.equal(written.path, '/api/v2/rental/admin/users/11/merchant');
  assert.deepEqual(JSON.parse(written.body), { merchantId: 2, reason: 'Synthetic assignment', role: 'manager' });
}

// Actual phone lookup and form submission grant only the selected, acknowledged role.
async function phoneLookupFixture() {
  const f = fixture('adminer'); roleMerchantContext(f);
  f.spec.setUser({ id: 10, role: 'adminer', merchantId: 1 });
  f.context.location.hash = '#users'; f.spec.shell(); f.spec.useRealPages();
  f.replies.push({ items: [], total: 0 }); await f.spec.loadPage();
  const scope = f.app.querySelector('.toolbar').querySelector('select');
  assert.equal(scope.value, 'employees');
  assert.deepEqual(scope.querySelectorAll('option').map(option => option.value), ['employees', 'phone']);
  scope.value = 'phone'; await scope.emit('change');
  assert.equal(f.calls.length, 1);
  assert.match(f.app.textContent, /请使用用户在本小程序已授权的完整手机号/);
  return f;
}
const syntheticLookupPhone = '13800138000';
async function lookUpByPhone(f, items) {
  const form = f.app.querySelector('.search-form');
  const phone = form.querySelector('input'); assert.equal(phone.type, 'tel');
  phone.value = syntheticLookupPhone; f.replies.push({ items }); await form.emit('submit');
  const lookup = f.calls.at(-1);
  assert.equal(lookup.path, '/api/v2/rental/admin/users/lookup-phone');
  assert.equal(lookup.method, 'POST');
  assert.equal(lookup.headers['X-Merchant-Id'], '1');
  assert.deepEqual(JSON.parse(lookup.body), { phone: syntheticLookupPhone });
}
const lookedUpUser = { id: 11, role: 'user', nickname: 'Synthetic renter', merchantId: null, allowedRoles: ['manager', 'adminer'] };
for (const role of ['manager', 'adminer']) {
  const f = await phoneLookupFixture();
  await lookUpByPhone(f, [lookedUpUser]);
  const row = f.app.querySelector('tbody').querySelector('tr');
  assert.match(row.textContent, /Synthetic renter.*ID 11.*普通用户/);
  assert.equal(f.app.querySelector('tbody').querySelectorAll('tr').length, 1);
  assert.doesNotMatch(row.textContent, /未授权手机号/);
  await row.querySelector('button').emit('click');
  const c = controls(f);
  assert.equal(merchantField(c.form, '所属商户'), null);
  assert.match(c.form.textContent, /所属商户：First/);
  assert.deepEqual(c.select.querySelectorAll('option').map(option => option.value), ['', 'manager', 'adminer']);
  assert.equal(c.submit.disabled, true);
  await selectRole(c, role); assert.match(c.submit.textContent, /提升权限/);
  await c.form.emit('submit');
  const written = f.calls.at(-1);
  assert.equal(written.path, '/api/v2/rental/admin/users/11/role');
  assert.equal(written.method, 'PUT');
  assert.equal(written.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(written.body), { role, reason: 'Synthetic role-change test', phone: syntheticLookupPhone });
  assert.equal(f.app.querySelector('.search-form').querySelector('input').value, '');
  assert.equal(f.app.querySelector('tbody'), null);
}
{
  const f = await phoneLookupFixture(); await lookUpByPhone(f, []);
  assert.match(f.app.textContent, /没有找到可授权的普通用户/);
  assert.equal(f.app.querySelector('tbody'), null);
  await lookUpByPhone(f, [lookedUpUser, { ...lookedUpUser, id: 12 }]);
  assert.match(f.app.textContent, /查询未完成/);
  assert.equal(f.app.querySelector('tbody'), null);
}
{
  const f = fixture('root'); roleMerchantContext(f); f.spec.roleDialog({ id: 11, role: 'manager', merchantId: 1, allowedRoles: ['user', 'manager', 'adminer'] }); const c = controls(f);
  assert.deepEqual(c.select.querySelectorAll('option').map(option => option.value), ['user', 'manager', 'adminer']);
  await selectRole(c, 'adminer'); await c.form.emit('submit');
  assert.equal(f.calls[0].path, '/api/v2/rental/admin/users/11/merchant'); assert.equal(f.calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(f.calls[0].body), { role: 'adminer', merchantId: 1, reason: 'Synthetic role-change test' });
}

// Changing only the merchant preserves the role, defaults to the employee's current merchant and requires fresh acknowledgement.
{
  const f = fixture('root'); roleMerchantContext(f); f.spec.roleDialog({ id: 11, role: 'manager', merchantId: 2 }); const c = controls(f);
  const merchant = merchantField(c.form, '所属商户'); assert.equal(merchant.value, '2');
  c.checked.checked = true; await c.checked.emit('change'); assert.equal(c.submit.disabled, true);
  merchant.value = '1'; await merchant.emit('change'); assert.equal(c.checked.checked, false);
  c.checked.checked = true; await c.checked.emit('change'); c.reason.value = 'Synthetic merchant reassignment';
  assert.equal(c.submit.disabled, false); await c.form.emit('submit');
  assert.deepEqual(JSON.parse(f.calls[0].body), { merchantId: 1, role: 'manager', reason: 'Synthetic merchant reassignment' });
}

// Removing staff access does not require an active destination merchant or transfer the employee's old scope.
{
  const f = fixture('root'); f.spec.setContext({ id: 2, code: 'paused', name: 'Paused', status: 'paused' }, [{ id: 2, code: 'paused', name: 'Paused', status: 'paused' }]);
  f.spec.roleDialog({ id: 11, role: 'adminer', merchantId: 2 }); const c = controls(f), merchant = merchantField(c.form, '所属商户');
  assert.equal(merchant.value, ''); await selectRole(c, 'user'); assert.equal(merchant.disabled, true); assert.equal(c.submit.disabled, false);
  await c.form.emit('submit'); assert.deepEqual(JSON.parse(f.calls[0].body), { role: 'user', merchantId: 2, reason: 'Synthetic role-change test' });
}

// Scope, actor and session changes during capability checks cannot send an old identity assignment.
for (const invalidation of ['merchant', 'actor', 'login', 'close']) {
  const f = fixture('root'), { second } = roleMerchantContext(f), check = deferred(), started = deferred();
  f.spec.roleDialog({ id: 11, role: 'user' }); const c = controls(f); await selectRole(c, 'manager');
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) { started.resolve(); await check.promise; return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) }; }
    f.calls.push({ path, ...options }); return { ok: true, json: async () => ({}) };
  };
  const pending = c.form.emit('submit'); await started.promise;
  if (invalidation === 'merchant') f.spec.selectManagementMerchant(second);
  if (invalidation === 'actor') f.spec.setUser({ id: 12, role: 'root' });
  if (invalidation === 'login') f.spec.advanceLogin();
  if (invalidation === 'close') await c.dialog.close();
  check.resolve(); await pending; assert.equal(f.calls.some(call => call.method), false); assert.equal(f.context.pageLoads, 0);
}

// Demotion has distinct confirmation; switching choices clears acknowledgement.
{
  const f = fixture('adminer'); f.spec.roleDialog({ id: 11, role: 'manager' }); const c = controls(f);
  await selectRole(c, 'user'); assert.match(c.submit.textContent, /降低权限/); assert.equal(c.submit.classList.contains('danger-button'), true);
  c.select.value = 'manager'; await c.select.emit('change'); assert.equal(c.checked.checked, false); assert.equal(c.submit.disabled, true);
  await c.form.emit('submit'); assert.equal(f.calls.length, 0);
  await selectRole(c, 'user'); await c.form.emit('submit'); assert.equal(JSON.parse(f.calls[0].body).role, 'user');
}

// Injecting a higher role for an existing employee cannot submit it.
{
  const f = fixture('adminer'); f.spec.roleDialog({ id: 11, role: 'manager' }); const c = controls(f);
  await selectRole(c, 'user'); c.select.value = 'adminer'; await c.form.emit('submit'); assert.equal(f.calls.length, 0); assert.match(c.form.textContent, /重新核对/);
  c.select.value = 'root'; await c.form.emit('submit'); assert.equal(f.calls.length, 0);
}

console.log('Four-role sessions, navigation, protected rows and role-change forms verified with isolated fixtures.');

// A bare URL uses the session's default merchant. A selected merchant survives a reload.
for (const entryPoint of ['login', 'session']) {
  const f = fixture('root'), first = { id: 1, code: 'default', name: '默认商户', status: 'active' }, second = { id: 2, code: 'second', name: 'Second', status: 'active' };
  const session = { user: { id: 10, role: 'root', merchantId: null }, managementMerchant: null, merchant: first };
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    if (path.endsWith('/admin/merchants')) await delayed;
    return { ok: true, json: async () => path.endsWith('/auth/session') ? session : path.endsWith('/admin/merchants') ? { items: [second, first], currentMerchantId: 1 } : path.endsWith('/admin/overview') ? { merchant: options.headers['X-Merchant-Id'] === '2' ? second : first, devices: {}, orders: {} } : { currentClientProtocol: 2, minClientProtocol: 2 } };
  };
  f.spec.useRealPages();
  if (entryPoint === 'login') f.spec.completeLogin(session, () => true);
  else await f.spec.boot();
  assert.equal(f.spec.managementMerchantId(), 1);
  assert.equal(f.calls.find(call => call.path.endsWith('/admin/overview')).headers['X-Merchant-Id'], '1');
  assert.doesNotMatch(f.app.textContent, /请先选择所属商户/);
  release(); await new Promise(resolve => setImmediate(resolve));
  const select = f.app.querySelector('#merchant-context').querySelector('select');
  assert.equal(select.value, '1');
  assert.equal(f.app.querySelector('.nav-merchant-scope').textContent, '默认商户 · default');
  select.value = '2'; await select.emit('change');
  await f.spec.refreshMerchants();
  assert.equal(f.spec.managementMerchantId(), 2);
  assert.equal(f.context.location.searchParams.get('merchantId'), '2');
  assert.equal(f.context.location.hash, '#overview');
  assert.equal(f.app.querySelector('#merchant-context').querySelector('select').value, '2');
  assert.equal(f.calls.filter(call => call.path.endsWith('/admin/overview')).at(-1).headers['X-Merchant-Id'], '2');
  await f.spec.boot(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.spec.managementMerchantId(), 2);
  assert.equal(f.app.querySelector('#merchant-context').querySelector('select').value, '2');
  assert.equal(f.calls.filter(call => call.path.endsWith('/admin/overview')).at(-1).headers['X-Merchant-Id'], '2');
}

// A fresh tab or QR login resolves the linked merchant before loading a scoped page.
for (const entryPoint of ['login', 'session']) {
  const f = fixture('root'), list = deferred(), requested = deferred();
  const first = { id: 1, name: 'Entry merchant' }, second = { id: 2, name: 'Linked merchant' };
  const session = { user: { id: 10, role: 'root' }, merchant: first };
  f.context.location.search = '?view=compact&merchantId=2';
  f.context.location.hash = '#venues';
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    if (path.endsWith('/admin/merchants')) { requested.resolve(); await list.promise; return { ok: true, json: async () => ({ items: [first, second] }) }; }
    const response = path.endsWith('/auth/session') ? session : path.endsWith('/admin/venues') ? { items: [] } : path.endsWith('/admin/overview') ? { merchant: first } : { currentClientProtocol: 2, minClientProtocol: 2 };
    return { ok: true, json: async () => response };
  };
  f.spec.useRealPages();
  const opening = entryPoint === 'login' ? f.spec.completeLogin(session, () => true) : f.spec.boot();
  await requested.promise;
  assert.equal(f.calls.some(call => call.path.endsWith('/admin/venues')), false);
  list.resolve(); await opening;
  assert.equal(f.app.querySelector('h1').textContent, 'Linked merchant / 场地');
  assert.equal(f.calls.find(call => call.path.endsWith('/admin/venues')).headers['X-Merchant-Id'], '2');
  assert.equal(f.context.location.searchParams.get('view'), 'compact');

  f.context.location.searchParams.set('merchantId', '1');
  await f.windowEvents.get('popstate')();
  assert.equal(f.app.querySelector('h1').textContent, 'Entry merchant / 场地');
  assert.equal(f.calls.filter(call => call.path.endsWith('/admin/venues')).at(-1).headers['X-Merchant-Id'], '1');

  f.context.location.hash = '';
  await f.windowEvents.get('popstate')();
  await f.windowEvents.get('hashchange')();
  assert.equal(f.app.querySelector('h1').textContent, '运营总览');
  assert.equal(f.calls.filter(call => call.path.endsWith('/admin/overview')).length, 1);
}

// An unavailable link opens without a scope. A temporary lookup failure leaves the link available for retry.
for (const query of ['merchantId=99', 'merchantId=1&merchantId=2', 'merchantId=2']) {
  const f = fixture('root'), merchant = { id: 1, name: 'Entry merchant' };
  const session = { user: { id: 10, role: 'root' }, merchant };
  let failList = query === 'merchantId=2';
  f.context.location.search = query;
  f.context.location.hash = '#venues';
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    if (path.endsWith('/admin/merchants')) {
      if (failList) throw new Error('Synthetic network failure');
      return { ok: true, json: async () => ({ items: [merchant, { id: 2, name: 'Linked merchant' }] }) };
    }
    const response = path.endsWith('/auth/session') ? session : path.endsWith('/admin/venues') ? { items: [] } : { currentClientProtocol: 2, minClientProtocol: 2 };
    return { ok: true, json: async () => response };
  };
  f.spec.useRealPages();
  await f.spec.completeLogin(session, () => true);
  assert.equal(f.calls.some(call => call.path.endsWith('/admin/venues')), false);
  if (query === 'merchantId=2') {
    assert.equal(f.context.location.search, '?merchantId=2');
    failList = false;
    await f.app.querySelectorAll('button').find(node => node.textContent === '重新连接').emit('click');
    assert.equal(f.app.querySelector('h1').textContent, 'Linked merchant / 场地');
    assert.equal(f.calls.find(call => call.path.endsWith('/admin/venues')).headers['X-Merchant-Id'], '2');
  } else {
    assert.equal(f.context.location.search, '');
    assert.equal(f.spec.managementMerchantId(), null);
    assert.match(f.app.textContent, /请先选择所属商户/);
  }
}
{
  const f = fixture('adminer');
  f.spec.completeLogin({ user: { id: 10, role: 'adminer', merchantId: null }, managementMerchant: null, merchant: { id: 1, name: '默认商户' } }, () => true);
  await f.spec.loadPage();
  assert.equal(f.spec.managementMerchantId(), null);
  assert.equal(f.calls.some(call => call.path.endsWith('/admin/overview')), false);
  assert.match(f.app.textContent, /请先选择所属商户/);
}

// Root selection and staff membership scope business requests; authentication remains entry-scoped.
{
  const root = fixture('root'); root.spec.setContext({ id: 2, name: 'Synthetic merchant' });
  await root.spec.api('/rental/admin/devices');
  await root.spec.api('/rental/admin/auth/session');
  await root.spec.api('/rental/admin/merchants');
  assert.equal(root.calls[0].headers['X-Merchant-Id'], '2');
  assert.equal(root.calls[1].headers['X-Merchant-Id'], undefined);
  assert.equal(root.calls[2].headers['X-Merchant-Id'], undefined);
  const manager = fixture('manager'); manager.spec.setContext({ id: 2 }); await manager.spec.api('/rental/admin/devices');
  assert.equal(manager.calls[0].headers['X-Merchant-Id'], undefined);
  manager.spec.setUser({ id: 10, role: 'manager', merchantId: 2 });
  manager.spec.setContext({ id: 9 });
  await manager.spec.api('/rental/admin/devices');
  await manager.spec.api('/rental/admin/auth/session');
  assert.equal(manager.calls[1].headers['X-Merchant-Id'], '2');
  assert.equal(manager.calls[2].headers['X-Merchant-Id'], undefined);
  await manager.spec.merchantDialog(); assert.equal(manager.document.querySelector('dialog'), null);
}

// Managers choose a venue inside their fixed merchant before querying devices.
const registeredUuid = 'C5B7412B-383D-40EA-B40B-54404AD12F3B';
const deviceSn = '0000123456789012';
const deviceVenueFixtures = [
  { id: 21, merchantId: 2, name: 'North scenic venue', status: 'active' },
  { id: 22, merchantId: 2, name: 'South scenic venue', status: 'paused' },
];
const venueDevice = (venueId, label = 'Venue device') => ({ device: { id: venueId, uuid: label, venueId, venueName: 'Venue ' + venueId, type: 'Rokid Studio2' }, venue: { id: venueId }, state: 'DISABLED', pricing: { enabled: false, useFeeCents: 100, depositCents: 500 } });
async function managerDevicesFixture(role = 'manager') {
  const f = fixture(role), own = { id: 2, name: 'Own merchant', code: 'own' };
  await f.spec.completeLogin({ user: { id: 10, role, merchantId: 2, authVersion: 1 }, managementMerchant: own, merchant: own }, () => true);
  f.spec.setPage('devices'); f.spec.useRealPages();
  return f;
}
const currentVenueSelect = f => f.app.querySelectorAll('select').find(select => select.getAttribute('aria-label') === '选择当前景点');
async function until(condition) {
  for (let step = 0; step < 60 && !condition(); step++) await Promise.resolve();
  assert.ok(condition(), 'Expected asynchronous page state was not reached.');
}
{
  const f = await managerDevicesFixture();
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    const query = new URL(path, f.context.location.origin).searchParams;
    return { ok: true, json: async () => path.endsWith('/venues') ? { items: deviceVenueFixtures } : { items: [venueDevice(Number(query.get('venueId')))], page: Number(query.get('page')), pageSize: 20, total: 41 } };
  };
  await f.spec.loadPage();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/api/v2/rental/admin/venues'); assert.equal(f.calls[0].headers['X-Merchant-Id'], '2');
  assert.match(f.app.textContent, /请选择当前景点/); assert.equal(f.app.querySelector('.devices-table'), null);
  const select = currentVenueSelect(f); assert.equal(select.value, '');
  assert.deepEqual(select.querySelectorAll('option').map(option => option.value), ['', '21', '22']); assert.match(select.textContent, /South scenic venue（已暂停）/);
  select.value = '21'; await select.emit('change');
  const requested = f.calls.find(call => call.path.includes('/devices?')); assert.equal(new URL(requested.path, f.context.location.origin).searchParams.get('venueId'), '21'); assert.equal(requested.headers['X-Merchant-Id'], '2');
  assert.match(f.app.textContent, /当前景点：North scenic venue/); assert.equal(f.app.querySelector('.device-summary'), null); assert.equal(f.calls.some(call => call.path.endsWith('/overview')), false);
  assert.deepEqual(f.app.querySelector('.devices-table thead').querySelectorAll('th').slice(0, 4).map(node => node.textContent), ['设备', 'UUID', 'SN', '设备型号']);
  const searchForm = f.app.querySelector('.search-form'), search = searchForm.querySelector('input');
  assert.equal(search.getAttribute('aria-label'), '搜索设备名称、UUID 或 SN');
  search.value = ' ' + deviceSn + ' '; await searchForm.emit('submit');
  await until(() => !!f.app.querySelector('.devices-table'));
  let query = new URL(f.calls.filter(call => call.path.includes('/devices?')).at(-1).path, f.context.location.origin).searchParams;
  assert.equal(query.get('venueId'), '21'); assert.equal(query.get('search'), deviceSn); assert.equal(query.get('page'), '1');
  await f.app.querySelector('.pagination-actions').querySelectorAll('button').find(button => button.textContent === '下一页').emit('click');
  await until(() => !!f.app.querySelector('.devices-table'));
  query = new URL(f.calls.filter(call => call.path.includes('/devices?')).at(-1).path, f.context.location.origin).searchParams;
  assert.equal(query.get('venueId'), '21'); assert.equal(query.get('page'), '2');
  const paused = currentVenueSelect(f); paused.value = '22'; await paused.emit('change');
  query = new URL(f.calls.filter(call => call.path.includes('/devices?')).at(-1).path, f.context.location.origin).searchParams;
  assert.equal(query.get('venueId'), '22'); assert.equal(query.get('page'), '1'); assert.match(f.app.textContent, /当前景点：South scenic venue/);
  const injected = currentVenueSelect(f), before = f.calls.filter(call => call.path.includes('/devices?')).length;
  injected.value = '999'; await injected.emit('change');
  assert.equal(f.calls.filter(call => call.path.includes('/devices?')).length, before); assert.equal(f.app.querySelector('.devices-table'), null);
}

// A newer venue selection clears old rows immediately and cannot be overwritten by a late response.
{
  const f = await managerDevicesFixture(), delayed = deferred(), started = deferred();
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    if (path.endsWith('/venues')) return { ok: true, json: async () => ({ items: deviceVenueFixtures }) };
    const venueId = Number(new URL(path, f.context.location.origin).searchParams.get('venueId'));
    if (venueId === 21) { started.resolve(); await delayed.promise; }
    return { ok: true, json: async () => ({ items: [venueDevice(venueId, venueId === 21 ? 'Old venue device' : 'Current venue device')], page: 1, total: 1 }) };
  };
  await f.spec.loadPage(); const select = currentVenueSelect(f);
  select.value = '21'; const first = select.emit('change'); await started.promise; assert.equal(f.app.querySelector('.devices-table'), null);
  select.value = '22'; await select.emit('change'); assert.match(f.app.textContent, /Current venue device/);
  delayed.resolve(); await first; assert.match(f.app.textContent, /Current venue device/); assert.doesNotMatch(f.app.textContent, /Old venue device/);
}

// Device list, venue and summary requests cannot expire a newer session.
for (const [role, expiredPath] of [['manager', '/venues'], ['manager', '/devices?'], ['adminer', '/devices?'], ['adminer', '/overview']]) {
  const f = await managerDevicesFixture(role), response = deferred(), started = deferred();
  f.context.fetch = async path => {
    if (path.includes(expiredPath)) { started.resolve(); return response.promise; }
    return { ok: true, json: async () => ({ items: path.endsWith('/venues') ? [deviceVenueFixtures[0]] : [] }) };
  };
  const pending = f.spec.loadPage(); await started.promise;
  const newUser = { id: 11, role, merchantId: 2, authVersion: 1 };
  f.spec.advanceLogin(); f.spec.setUser(newUser);
  response.resolve(expiredSessionReply()); await pending;
  assert.equal(f.spec.getUser(), newUser);
  assert.doesNotMatch(f.app.textContent, /Synthetic expired session/);
}

// Selection is revalidated on every query; empty, failed or foreign venue lists never fall back to all devices.
for (const mode of ['empty', 'foreign', 'failed']) {
  const f = await managerDevicesFixture();
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    if (mode === 'failed') throw Error('Synthetic venue network failure');
    return { ok: true, json: async () => ({ items: mode === 'empty' ? [] : [{ ...deviceVenueFixtures[0], merchantId: 3 }] }) };
  };
  await f.spec.loadPage(); assert.equal(f.calls.length, 1); assert.equal(f.app.querySelector('.devices-table'), null);
  assert.match(f.app.textContent, mode === 'empty' ? /当前商户暂无景点/ : /数据暂时无法加载/);
}
{
  const f = await managerDevicesFixture(); let venues = deviceVenueFixtures;
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options }); return { ok: true, json: async () => path.endsWith('/venues') ? { items: venues } : { items: [venueDevice(21)], page: 1, total: 1 } };
  };
  await f.spec.loadPage(); const select = currentVenueSelect(f); select.value = '21'; await select.emit('change');
  const before = f.calls.filter(call => call.path.includes('/devices?')).length;
  venues = [{ ...deviceVenueFixtures[1] }, { ...deviceVenueFixtures[1], id: 23 }]; await f.spec.loadPage();
  assert.equal(f.calls.filter(call => call.path.includes('/devices?')).length, before); assert.equal(currentVenueSelect(f).value, ''); assert.equal(f.app.querySelector('.devices-table'), null);
}

// Account, role, authorization, merchant and login changes reject a device response from the old context.
for (const invalidation of ['account', 'role', 'authorization', 'merchant', 'login']) {
  const f = await managerDevicesFixture(), delayed = deferred(), started = deferred();
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    if (path.endsWith('/venues')) return { ok: true, json: async () => ({ items: [deviceVenueFixtures[0]] }) };
    started.resolve(); await delayed.promise; return { ok: true, json: async () => ({ items: [venueDevice(21, 'Old scoped device')], page: 1, total: 1 }) };
  };
  const pending = f.spec.loadPage(); await started.promise;
  if (invalidation === 'account') f.spec.setUser({ id: 11, role: 'manager', merchantId: 2, authVersion: 1 });
  if (invalidation === 'role') f.spec.setUser({ id: 10, role: 'adminer', merchantId: 2, authVersion: 1 });
  if (invalidation === 'authorization') f.spec.setUser({ id: 10, role: 'manager', merchantId: 2, authVersion: 2 });
  if (invalidation === 'merchant') f.spec.setContext({ id: 3, name: 'Other merchant' });
  if (invalidation === 'login') f.spec.advanceLogin();
  delayed.resolve(); await pending; assert.doesNotMatch(f.app.textContent, /Old scoped device/); assert.equal(f.app.querySelector('.devices-table'), null);
}

// An unfiltered merchant response cannot be displayed as one selected venue.
{
  const f = await managerDevicesFixture();
  f.context.fetch = async (path, options = {}) => { f.calls.push({ path, ...options }); return { ok: true, json: async () => path.endsWith('/venues') ? { items: [deviceVenueFixtures[0]] } : { items: [venueDevice(22, 'Out-of-venue device')], page: 1, total: 1 } }; };
  await f.spec.loadPage(); assert.equal(f.app.querySelector('.devices-table'), null); assert.doesNotMatch(f.app.textContent, /Out-of-venue device/); assert.match(f.app.textContent, /设备景点范围已变化/);
}

// Adminer keeps the whole merchant device view and does not need a venue picker.
{
  const f = await managerDevicesFixture('adminer');
  f.context.fetch = async (path, options = {}) => { f.calls.push({ path, ...options }); return { ok: true, json: async () => path.endsWith('/overview') ? { devices: { total: 2 } } : { items: [venueDevice(21), venueDevice(22)], page: 1, total: 2 } }; };
  await f.spec.loadPage(); assert.equal(currentVenueSelect(f), undefined); assert.equal(f.calls.some(call => call.path.endsWith('/venues')), false);
  const query = new URL(f.calls.find(call => call.path.includes('/devices?')).path, f.context.location.origin).searchParams;
  assert.equal(query.has('venueId'), false); assert.equal(f.app.querySelector('tbody').querySelectorAll('tr').length, 2); assert.ok(f.app.querySelector('.device-summary'));
  assert.equal(f.app.querySelector('thead').querySelector('th').textContent, '设备');
}
console.log('Manager venue selection, fixed merchant scope, filtered devices and delayed-response isolation verified.');

// Creation never renders platform controls; only business details are required to save.
for (const merchants of [[], [{ id: 1, name: 'Platform', miniappOwnerId: null, appId: 'wx03dbf50c15cac06f', origin: 'https://d.4mr.cn' }, { id: 3, name: 'Historical entry', miniappOwnerId: null, origin: 'https://d3.4mr.cn', appId: 'wx3333333333333333' }]]) {
  const f = fixture('root'); f.spec.setContext({ id: 1, name: 'Platform' }, merchants);
  await f.spec.merchantDialog();
  const form = f.document.querySelector('dialog').querySelector('form');
  assertNoEntryControls(form); assert.equal(form.querySelector('select'), null);
  assert.match(form.textContent, /共用平台小程序及 d\.4mr\.cn，无需配置域名、AppID、AppSecret/);
  assert.match(form.textContent, /商户自己的收款账户/); assert.doesNotMatch(form.textContent, /独立小程序及域名/);
  merchantField(form, '商户名称').value = 'Shared merchant'; merchantField(form, '商户编号').value = 'shared2'; merchantField(form, '微信支付商户号').value = '2000000002';
  f.replies.push({ merchant: { id: 2 } }, { items: [], currentMerchantId: 1 }); await form.emit('submit');
  const saved = JSON.parse(f.calls.find(call => call.method === 'POST').body);
  assert.deepEqual(saved, { name: 'Shared merchant', code: 'shared2', miniappOwnerId: 1, mchId: '2000000002', payEnabled: false });
}

// Editing uses only configuration flags; secret values from a response are never copied into the form.
{
  const f = fixture('root');
  f.replies.push({ merchant: { id: 2, code: 'merchant2', name: 'Synthetic merchant', origin: 'https://d1.4mr.cn', appId: 'wx1111111111111111', mchId: '1234567890', status: 'draft', payEnabled: false, configuration: { hasAppSecret: true, hasPrivateKey: true, hasApiV3Key: true, hasPlatformKeys: true }, credentials: { appSecret: 'must-never-be-rendered' } } });
  await f.spec.merchantDialog(2);
  const form = f.document.querySelector('dialog').querySelector('form');
  assert.ok(!form.textContent.includes('must-never-be-rendered'));
  assert.equal(form.querySelector('select').disabled, false);
  assert.ok(form.querySelector('select').querySelectorAll('option').some(option => option.value === ''));
  const secretInputs = form.querySelectorAll('input').filter(input => input.type === 'password');
  assert.ok(secretInputs.length >= 4); assert.ok(secretInputs.every(input => input.value === ''));
  f.replies.push({ merchant: { id: 2 } }, { items: [], currentMerchantId: 1 });
  await form.emit('submit');
  const saved = JSON.parse(f.calls.find(call => call.method === 'PATCH').body);
  assert.equal(saved.credentials, undefined); assert.equal(saved.payEnabled, false);
  assert.equal(saved.appId, 'wx1111111111111111'); assert.equal(saved.origin, 'https://d1.4mr.cn');
  assert.equal(saved.entryName, 'Synthetic merchant'); assert.equal(saved.entryStatus, 'active');
}

// Existing shared merchants have no platform controls and retain their own receiving-account fields.
for (const ownerId of [1, 3]) {
  const f = fixture('root');
  f.replies.push({ merchant: { id: 2, code: 'shared2', name: 'Shared merchant', miniappOwnerId: ownerId, origin: 'https://d.4mr.cn', appId: 'wx03dbf50c15cac06f', mchId: '2000000002', status: 'active', payEnabled: false, entry: { name: 'Public entry', status: 'paused' }, configuration: { hasAppSecret: true } } });
  await f.spec.merchantDialog(2);
  const form = f.document.querySelector('dialog').querySelector('form');
  assertNoEntryControls(form); assert.equal(form.querySelectorAll('select').length, 1);
  for (const label of ['微信支付商户号', '商户私钥（PEM）', 'API v3 密钥', '商户证书序列号', '微信支付公钥 ID / 平台证书序列号', '微信支付公钥 / 平台证书（PEM）']) assert.ok(merchantField(form, label), 'Missing receiving-account field: ' + label);
  merchantField(form, 'API v3 密钥').value = 'synthetic-own-account-key';
  f.replies.push({ merchant: { id: 2 } }, { items: [], currentMerchantId: 1 }); await form.emit('submit');
  const saved = JSON.parse(f.calls.find(call => call.method === 'PATCH').body);
  assert.equal(saved.miniappOwnerId, ownerId); assert.equal(saved.status, 'active'); assert.deepEqual(saved.credentials, { apiV3Key: 'synthetic-own-account-key' });
  for (const key of ['origin', 'appId', 'entryName', 'entryStatus']) assert.equal(saved[key], undefined);
}

// Platform owners retain entry settings and AppSecret independently of business status.
{
  const f = fixture('root');
  f.replies.push({ merchant: { id: 1, code: 'platform', name: 'Business name', origin: 'https://d.4mr.cn', appId: 'wx03dbf50c15cac06f', status: 'paused', entry: { id: 1, name: 'Public entry name', status: 'active' }, configuration: {} } });
  await f.spec.merchantDialog(1);
  const form = f.document.querySelector('dialog').querySelector('form');
  const input = label => form.querySelectorAll('label').find(node => node.children[0]?.textContent === label).querySelector('input,select');
  assert.equal(input('入口名称').value, 'Public entry name'); assert.equal(input('新用户注册').value, 'active');
  assert.equal(input('商户经营状态').value, 'paused'); assert.match(form.textContent, /已有身份仍可登录并查看历史/);
  input('入口名称').value = 'Renamed entry'; input('新用户注册').value = 'paused';
  assert.ok(input('入口域名')); assert.ok(input('小程序 AppID'));
  input('小程序 AppSecret').value = 'synthetic-owner-app-secret';
  f.replies.push({ merchant: { id: 1 } }, { items: [], currentMerchantId: 1 }); await form.emit('submit');
  const saved = JSON.parse(f.calls.find(call => call.method === 'PATCH').body);
  assert.equal(saved.entryName, 'Renamed entry'); assert.equal(saved.entryStatus, 'paused'); assert.equal(saved.status, 'paused');
  assert.equal(saved.credentials.appSecret, 'synthetic-owner-app-secret'); assert.equal(saved.miniappOwnerId, null);
}

// PEM imports stay local, support both allowed formats and leave scalar credentials manual.
for (const [privateKind, platformKind] of [['PRIVATE KEY', 'PUBLIC KEY'], ['RSA PRIVATE KEY', 'CERTIFICATE'], ['PRIVATE KEY', 'RSA PUBLIC KEY']]) {
  const f = await credentialFixture(), before = f.fetches.length;
  const privatePem = syntheticPem(privateKind), platformPem = syntheticPem(platformKind);
  await chooseCredentialFile(f.privateFile, '\uFEFF' + privatePem.replace(/\n/g, '\r\n') + '\r\n');
  await chooseCredentialFile(f.platformFile, platformPem);
  assert.equal(f.privateKey.value, privatePem); assert.equal(f.platformPublicKey.value, platformPem);
  assert.equal(f.privateFile.value, ''); assert.equal(f.platformFile.value, ''); assert.equal(f.fetches.length, before);
  for (const label of ['API v3 密钥', '商户证书序列号', '微信支付公钥 ID / 平台证书序列号']) assert.equal(merchantField(f.form, label).type, 'password');
}

// Reject wrong blocks, malformed/multiple blocks, oversized files and unreadable files without erasing a draft.
{
  const f = await credentialFixture(), before = f.fetches.length;
  f.privateKey.value = syntheticPem('PRIVATE KEY'); f.platformPublicKey.value = syntheticPem('PUBLIC KEY');
  for (const [file, field, value] of [
    [f.privateFile, f.privateKey, syntheticPem('PUBLIC KEY')],
    [f.platformFile, f.platformPublicKey, syntheticPem('PRIVATE KEY')],
    [f.privateFile, f.privateKey, syntheticPem('PRIVATE KEY').replace('END PRIVATE KEY', 'END RSA PRIVATE KEY')],
    [f.privateFile, f.privateKey, syntheticPem('PRIVATE KEY') + '\n' + syntheticPem('PRIVATE KEY')],
    [f.platformFile, f.platformPublicKey, syntheticPem('CERTIFICATE') + '\n' + syntheticPem('CERTIFICATE')],
    [f.privateFile, f.privateKey, syntheticPem('PRIVATE KEY', 'invalid body!')],
  ]) {
    const previous = field.value; await chooseCredentialFile(file, value);
    assert.equal(field.value, previous); assert.match(file.parent.textContent, /请选择/);
  }
  let reads = 0;
  await chooseCredentialFile(f.privateFile, syntheticPem('PRIVATE KEY'), { size: 16001, text: async () => { reads++; return syntheticPem('PRIVATE KEY'); } });
  assert.equal(reads, 0); assert.equal(f.privateKey.value, syntheticPem('PRIVATE KEY')); assert.match(f.privateFile.parent.textContent, /16 KB/);
  await chooseCredentialFile(f.privateFile, syntheticPem('PRIVATE KEY', 'A'.repeat(16000)), { size: 1 });
  assert.equal(f.privateKey.value, syntheticPem('PRIVATE KEY'));
  await chooseCredentialFile(f.platformFile, syntheticPem('PUBLIC KEY'), { text: async () => { throw new Error('Synthetic file-read failure'); } });
  assert.equal(f.platformPublicKey.value, syntheticPem('PUBLIC KEY')); assert.match(f.platformFile.parent.textContent, /无法读取/);
  assert.equal(f.fetches.length, before);
}

// Reads have independent field revisions; a later file or manual edit wins over a delayed earlier file.
{
  const f = await credentialFixture(), privateRead = deferred(), platformRead = deferred(), before = f.fetches.length;
  const privatePending = chooseCredentialFile(f.privateFile, '', { size: 100, text: () => privateRead.promise });
  const platformPending = chooseCredentialFile(f.platformFile, '', { size: 100, text: () => platformRead.promise });
  platformRead.resolve(syntheticPem('CERTIFICATE')); await platformPending;
  assert.equal(f.platformPublicKey.value, syntheticPem('CERTIFICATE')); assert.equal(f.privateKey.value, '');
  privateRead.resolve(syntheticPem('RSA PRIVATE KEY')); await privatePending;
  assert.equal(f.privateKey.value, syntheticPem('RSA PRIVATE KEY')); assert.equal(f.fetches.length, before);
  for (const [file, field, kind] of [[f.privateFile, f.privateKey, 'PRIVATE KEY'], [f.platformFile, f.platformPublicKey, 'PUBLIC KEY']]) {
    const earlier = deferred(), pending = chooseCredentialFile(file, '', { size: 100, text: () => earlier.promise });
    const newer = syntheticPem(kind, 'TkVXRVItU1lOVEhFVElD'); await chooseCredentialFile(file, newer);
    earlier.resolve(syntheticPem(kind, 'T0xERVItU1lOVEhFVElD')); await pending; assert.equal(field.value, newer);
    const delayed = deferred(), reading = chooseCredentialFile(file, '', { size: 100, text: () => delayed.promise });
    field.value = 'Manually pasted synthetic draft'; await field.emit('input');
    delayed.resolve(syntheticPem(kind)); await reading; assert.equal(field.value, 'Manually pasted synthetic draft');
  }
  assert.equal(f.fetches.length, before);
}

// Closing, changing actor/session, or switching away and back prevents delayed imports from filling an obsolete draft.
for (const invalidation of ['close', 'merchant', 'actor', 'login']) {
  const f = await credentialFixture(), read = deferred(), before = f.fetches.length;
  f.privateKey.value = 'Previous synthetic draft'; f.platformPublicKey.value = 'Other synthetic draft';
  const pending = chooseCredentialFile(f.privateFile, '', { size: 100, text: () => read.promise });
  if (invalidation === 'close') {
    f.platformFile.value = 'C:\\fakepath\\synthetic-platform.pem'; await f.dialog.close();
    assert.equal(f.privateKey.value, ''); assert.equal(f.platformPublicKey.value, '');
    assert.equal(f.privateFile.value, ''); assert.equal(f.platformFile.value, '');
  }
  if (invalidation === 'merchant') { f.spec.setContext(f.second, [f.first, f.second]); f.spec.setContext(f.first, [f.first, f.second]); }
  if (invalidation === 'actor') f.spec.setUser({ id: 11, role: 'root' });
  if (invalidation === 'login') f.spec.advanceLogin();
  read.resolve(syntheticPem('PRIVATE KEY')); await pending;
  assert.equal(f.privateKey.value, invalidation === 'close' ? '' : 'Previous synthetic draft'); assert.equal(f.fetches.length, before);
  if (invalidation === 'close') { assert.equal(f.platformPublicKey.value, ''); assert.equal(f.privateFile.value, ''); assert.equal(f.platformFile.value, ''); assert.equal(f.document.querySelector('dialog'), null); }
}

// A pending read blocks save; after it completes the ordinary JSON request carries the original credential fields.
{
  const f = await credentialFixture(), read = deferred(), before = f.fetches.length;
  const privatePem = syntheticPem('PRIVATE KEY'), platformPem = syntheticPem('PUBLIC KEY');
  await chooseCredentialFile(f.platformFile, platformPem);
  const pending = chooseCredentialFile(f.privateFile, '', { size: 100, text: () => read.promise });
  await f.form.emit('submit'); assert.equal(f.fetches.length, before); assert.match(f.form.textContent, /文件正在读取/);
  read.resolve(privatePem); await pending;
  const manual = { apiV3Key: 'synthetic-manually-entered-key', serialNo: 'AABBCCDDEEFF', platformKeyId: 'PUB_KEY_ID_SYNTHETIC' };
  for (const [label, value] of [['API v3 密钥', manual.apiV3Key], ['商户证书序列号', manual.serialNo], ['微信支付公钥 ID / 平台证书序列号', manual.platformKeyId]]) merchantField(f.form, label).value = value;
  f.replies.push({ merchant: f.first }, { items: [f.first, f.second], currentMerchantId: 2 }); await f.form.emit('submit');
  const writes = f.calls.filter(call => call.method); assert.equal(writes.length, 1);
  assert.equal(writes[0].method, 'PATCH'); assert.equal(writes[0].path, '/api/v2/rental/admin/merchants/2');
  assert.deepEqual(JSON.parse(writes[0].body).credentials, { privateKey: privatePem, ...manual, platformPublicKey: platformPem });
  assert.equal(writes[0].headers['Content-Type'], 'application/json'); assert.equal(writes[0].beforeDispatch, undefined);
  assert.equal(f.fetches.length, before + 3); assert.equal(f.privateKey.value, ''); assert.equal(f.platformPublicKey.value, '');
}

// Protocol checks must not dispatch a merchant save after the draft's scope, actor, session or open state changes.
for (const invalidation of ['merchant', 'actor', 'login', 'close']) {
  const f = await credentialFixture(), check = deferred(), started = deferred();
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) { started.resolve(); await check.promise; return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) }; }
    f.calls.push({ path, ...options }); return { ok: true, json: async () => ({}) };
  };
  const pending = f.form.emit('submit'); await started.promise;
  if (invalidation === 'merchant') f.spec.selectManagementMerchant(f.second);
  if (invalidation === 'actor') f.spec.setUser({ id: 11, role: 'root' });
  if (invalidation === 'login') f.spec.advanceLogin();
  if (invalidation === 'close') await f.dialog.close();
  check.resolve(); await pending; assert.equal(f.calls.some(call => call.method), false);
  assert.equal(f.context.pageLoads, 0); assert.equal(f.document.querySelector('.toast'), null);
}

// A dispatched save cannot duplicate or refresh/navigate a newly selected merchant when its response arrives late.
{
  const f = await credentialFixture(), response = deferred(), started = deferred(), before = f.calls.length;
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) };
    f.calls.push({ path, ...options }); started.resolve(); await response.promise; return { ok: true, json: async () => ({ merchant: f.first }) };
  };
  const pending = f.form.emit('submit'); await started.promise; await f.form.emit('submit');
  f.spec.selectManagementMerchant(f.second); f.spec.setPage('venues'); f.context.location.hash = '#venues';
  response.resolve(); await pending;
  assert.equal(f.calls.length, before + 1); assert.equal(f.calls[before].method, 'PATCH');
  assert.equal(f.spec.managementMerchantId(), 3); assert.equal(f.spec.getPage(), 'venues'); assert.equal(f.context.location.hash, '#venues');
  assert.equal(f.context.pageLoads, 0); assert.equal(f.document.querySelector('.toast'), null);
}
console.log('Local PEM imports, credential-read races and merchant-save context guards verified.');

// Device registration must not bind to a different root selection after the form opens.
{
  const f = fixture('root'); f.spec.setContext({ id: 2, name: 'Second merchant' }); await f.spec.createDeviceDialog();
  const form = f.document.querySelector('dialog').querySelector('form');
  merchantField(form, '设备名称').value = 'Synthetic device';
  merchantField(form, '设备 UUID').value = registeredUuid;
  assert.match(form.textContent, /所属商户：Second merchant/); assert.match(form.textContent, /商户归属由所选场地继承/);
  f.spec.setContext({ id: 3, name: 'Third merchant' }); await form.emit('submit');
  assert.equal(f.calls.filter(call => call.method).length, 0); assert.match(form.textContent, /绑定商户已变化/);
}

// A registration request made before reauthentication cannot expire the new session.
for (const phase of ['venues', 'submit']) {
  const f = fixture('root'), response = deferred(), started = deferred();
  roleMerchantContext(f);
  const fetch = f.context.fetch;
  f.context.fetch = async (path, options) => {
    if (phase === 'venues' ? path.endsWith('/venues') : options?.method === 'POST') { started.resolve(); return response.promise; }
    return fetch(path, options);
  };
  let pending = f.spec.createDeviceDialog();
  if (phase === 'submit') {
    await pending;
    const { form } = controls(f);
    merchantField(form, '设备名称').value = 'Synthetic device';
    merchantField(form, '设备 SN').value = deviceSn;
    pending = form.emit('submit');
  }
  await started.promise;
  const newUser = { id: 11, role: 'root' };
  f.spec.advanceLogin(); f.spec.setUser(newUser);
  response.resolve(expiredSessionReply()); await pending;
  assert.equal(f.spec.getUser(), newUser);
  assert.equal(f.document.querySelector('.toast'), null);
}

// Each staff role can register within its scope. Either identifier or both may be supplied.
for (const [role, identifiers] of [
  ['manager', { uuid: registeredUuid }],
  ['adminer', { sn: deviceSn }],
  ['root', { uuid: registeredUuid, sn: deviceSn }],
]) {
  const f = fixture(role); f.spec.setUser({ id: 10, role, merchantId: 2 }); f.spec.setContext({ id: 2, name: 'Second merchant' }); await f.spec.createDeviceDialog();
  const form = f.document.querySelector('dialog').querySelector('form');
  const uuid = merchantField(form, '设备 UUID'), sn = merchantField(form, '设备 SN');
  assert.ok(uuid && sn);
  assert.equal(!!uuid.required, false); assert.equal(!!sn.required, false);
  assert.equal(sn.inputMode, 'numeric'); assert.match(form.textContent, /8-4-4-4-12.*16 位数字/);
  const name = merchantField(form, '设备名称');
  assert.equal(name.required, true);
  assert.match(form.textContent, /用于租赁页面、新订单和新生成的二维码标签/);
  name.value = '  Synthetic device  ';
  uuid.value = identifiers.uuid ? ' ' + identifiers.uuid + ' ' : '';
  sn.value = identifiers.sn ? ' ' + identifiers.sn + ' ' : '';
  f.replies.push({ created: true }); await form.emit('submit');
  const created = f.calls.find(call => call.method === 'POST');
  assert.equal(created?.path, '/api/v2/rental/devices'); assert.equal(created.headers['X-Merchant-Id'], '2');
  assert.deepEqual(JSON.parse(created.body), { name: 'Synthetic device', ...identifiers, type: 'Rokid Studio2', venueId: 11 });
}

// Whitespace is empty and a mistyped UUID must be corrected even when SN is present.
{
  const f = fixture('root'); roleMerchantContext(f); await f.spec.createDeviceDialog();
  const { dialog, form, submit } = controls(f), before = f.fetches.length;
  merchantField(form, '设备名称').value = 'Synthetic device';
  const uuid = merchantField(form, '设备 UUID'), sn = merchantField(form, '设备 SN');
  uuid.value = ' '; sn.value = '   ';
  await form.emit('submit');
  assert.equal(f.fetches.length, before); assert.match(dialog.querySelector('.error').textContent, /至少填写一项/);
  uuid.value = 'not-a-uuid'; sn.value = deviceSn;
  await form.emit('submit');
  assert.equal(f.fetches.length, before); assert.match(dialog.querySelector('.error').textContent, /UUID.*格式/);
  uuid.value = registeredUuid;
  for (const invalidSn of [deviceSn.slice(1), deviceSn + '3', '０' + deviceSn.slice(1), 'A' + deviceSn.slice(1)]) {
    sn.value = invalidSn;
    await form.emit('submit');
    assert.equal(f.fetches.length, before); assert.match(dialog.querySelector('.error').textContent, /SN.*16 位数字/);
  }
  assert.equal(dialog.open, true); assert.equal(submit.disabled, false);
}

const removableDevice = { device: { id: 7, uuid: 'delete-test', merchantId: 1, venueName: '测试场地', name: '一楼 01 号机' }, actions: { canDelete: true } };
function deleteDeviceButton(f, item = removableDevice) {
  return f.spec.deviceRow(item).querySelectorAll('button').find(button => button.textContent === '删除');
}

// Each supported identifier combination can be confirmed and deleted by numeric device ID.
for (const [role, identifiers] of [
  ['manager', { uuid: registeredUuid }],
  ['adminer', { uuid: null, sn: deviceSn }],
  ['root', { uuid: registeredUuid, sn: deviceSn }],
  ['user', {}],
]) {
  const f = fixture(role), { first } = roleMerchantContext(f);
  f.spec.setUser({ id: 10, role, merchantId: first.id }); f.spec.setPage('devices');
  const item = { ...removableDevice, device: { ...removableDevice.device, ...identifiers } };
  const remove = deleteDeviceButton(f, item);
  assert.equal(!!remove, role !== 'user');
  assert.equal(deleteDeviceButton(f, { ...item, actions: { canDelete: false }, state: 'SETTLING' }), undefined);
  if (!remove) continue;
  await remove.emit('click');
  let { dialog, form, submit } = controls(f);
  assert.match(dialog.textContent, /一楼 01 号机.*First.*测试场地/);
  const details = dialog.querySelector('.details').children;
  for (const [label, expected] of [['设备 UUID', identifiers.uuid], ['设备 SN', identifiers.sn]]) {
    const key = details.findIndex(node => node.textContent === label);
    assert.equal(key < 0 ? null : details[key + 1].textContent, expected ?? null);
  }
  assert.match(dialog.textContent, /历史租赁订单仍可查询/);
  assert.equal(submit.classList.contains('danger-button'), true);
  assert.equal(f.calls.length, 0);
  await form.querySelectorAll('button').find(button => button.textContent === '取消').emit('click');
  assert.equal(f.calls.length, 0);
  assert.equal(f.document.querySelector('dialog'), null);
  await remove.emit('click');
  ({ form } = controls(f));
  f.replies.push({ deleted: true }); await form.emit('submit');
  assert.equal(f.calls[0].path, '/api/v2/rental/devices/7');
  assert.equal(f.calls[0].method, 'DELETE');
  assert.equal(f.calls[0].headers['X-Merchant-Id'], '1');
  assert.equal(f.context.pageLoads, 1);
  assert.equal(f.document.querySelector('dialog'), null);
}

// A device can become occupied after rendering its row. Preserve the form and show the server response.
{
  const f = fixture('root'); roleMerchantContext(f); f.spec.setPage('devices');
  f.context.fetch = async path => ({ ok: path.endsWith('/rental/capabilities'), status: 409, json: async () => path.endsWith('/rental/capabilities')
    ? { currentClientProtocol: 2, minClientProtocol: 2 } : { message: '设备有未完成的租赁或退款' } });
  await deleteDeviceButton(f).emit('click');
  const { dialog, form, submit } = controls(f); await form.emit('submit');
  assert.equal(dialog.open, true);
  assert.equal(submit.disabled, false);
  assert.match(dialog.querySelector('.error').textContent, /设备有未完成的租赁或退款/);
  assert.equal(f.context.pageLoads, 0);
}

// Protocol checks may wait while the current merchant changes.
{
  const f = fixture('root'), { second } = roleMerchantContext(f); f.spec.setPage('devices');
  await deleteDeviceButton(f).emit('click');
  const { form } = controls(f), check = deferred(), started = deferred();
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) { started.resolve(); return check.promise; }
    f.calls.push({ path, ...options }); return { ok: true, json: async () => ({ deleted: true }) };
  };
  const submission = form.emit('submit'); await started.promise;
  f.spec.selectManagementMerchant(second);
  check.resolve({ ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) });
  await submission;
  assert.equal(f.calls.length, 0);
  assert.equal(f.document.querySelector('.toast'), null);
}

console.log('Device deletion role, confirmation, refusal and merchant scope verified.');

// Registration prepared in one scope cannot dispatch after the merchant changes during the protocol check.
{
  const f = fixture('root'), { second } = roleMerchantContext(f);
  await f.spec.createDeviceDialog();
  const { form } = controls(f);
  merchantField(form, '设备名称').value = 'Synthetic device';
  merchantField(form, '设备 SN').value = deviceSn;
  const check = deferred(), started = deferred();
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) { started.resolve(); return check.promise; }
    f.calls.push({ path, ...options }); return { ok: true, json: async () => ({ created: true }) };
  };
  const submission = form.emit('submit'); await started.promise;
  f.spec.selectManagementMerchant(second);
  check.resolve({ ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) });
  await submission;
  assert.equal(f.calls.some(call => call.method), false);
  assert.equal(f.document.querySelector('.toast'), null);
}

const editableDevice = { id: 7, uuid: registeredUuid, merchantId: 1, venueId: 21, venueName: '测试场地', name: '公开名称', type: 'Rokid Studio2' };
const editDeviceButton = (f, device = editableDevice) => f.spec.deviceRow({ device }).querySelectorAll('button').find(button => button.textContent === '编辑');

// All staff roles can edit the device name and other metadata in scope.
for (const [role, device, changes, payload] of [
  ['manager', { ...editableDevice, uuid: null, sn: deviceSn, type: 'Legacy headset' }, { uuid: registeredUuid, sn: '', name: '  01 号机  ' }, { uuid: registeredUuid, sn: null, name: '01 号机' }],
  ['adminer', editableDevice, { sn: deviceSn }, { sn: deviceSn }],
  ['root', { ...editableDevice, sn: deviceSn }, { uuid: '', type: 'Rokid Studio3', name: '02 号机' }, { uuid: null, type: 'Rokid Studio3', name: '02 号机' }],
]) {
  const f = fixture(role), { first } = roleMerchantContext(f);
  f.spec.setUser({ id: 10, role, merchantId: first.id });
  if (role === 'manager') f.spec.shell();
  f.spec.setPage('devices');
  if (role === 'manager') {
    f.replies.push({ items: [{ id: device.venueId, merchantId: first.id, name: device.venueName, status: 'active' }] }, { items: [{ device }], total: 1 });
    await f.spec.loadPage();
  }
  const before = f.context.pageLoads;
  await editDeviceButton(f, device).emit('click');
  const { dialog, form } = controls(f);
  assert.match(dialog.textContent, /编辑设备 #7.*First.*测试场地/);
  const fields = { uuid: merchantField(form, '设备 UUID'), sn: merchantField(form, '设备 SN'), type: merchantField(form, '设备类型'), name: merchantField(form, '设备名称') };
  assert.equal(fields.uuid.value, device.uuid ?? ''); assert.equal(fields.sn.value, device.sn ?? '');
  assert.equal(fields.name.value, device.name);
  assert.equal(fields.type.value, device.type);
  assert.ok(fields.type.querySelectorAll('option').some(option => option.value === device.type));
  for (const [key, value] of Object.entries(changes)) fields[key].value = value;
  f.replies.push({ device }); await form.emit('submit');
  const saved = f.calls.find(call => call.method === 'PATCH');
  assert.equal(saved?.path, '/api/v2/rental/devices/7');
  assert.equal(saved.headers['X-Merchant-Id'], '1');
  assert.deepEqual(JSON.parse(saved.body), payload);
  assert.equal(f.context.pageLoads, before + 1);
}

// Unrelated edits preserve unchanged legacy identifiers and no-op edits send no request.
for (const [label, device, invalid, errorPattern] of [
  ['设备 UUID', editableDevice, 'wrong-uuid', /UUID.*格式/],
  ['设备 SN', { ...editableDevice, uuid: null, sn: 'legacy-sn' }, deviceSn.slice(1), /SN.*16 位数字/],
]) {
  const f = fixture('root'); roleMerchantContext(f); f.spec.setPage('devices');
  await editDeviceButton(f, device).emit('click');
  const before = f.fetches.length;
  await controls(f).form.emit('submit'); assert.equal(f.fetches.length, before);
  await editDeviceButton(f, device).emit('click');
  const { dialog, form } = controls(f);
  const identifier = merchantField(form, label), original = identifier.value;
  identifier.value = ' '; await form.emit('submit');
  assert.equal(f.fetches.length, before); assert.match(dialog.querySelector('.error').textContent, /至少填写一项/);
  identifier.value = invalid; await form.emit('submit');
  assert.equal(f.fetches.length, before); assert.match(dialog.querySelector('.error').textContent, errorPattern);
  identifier.value = original; merchantField(form, '设备名称').value = ' 新名称 ';
  f.replies.push({ device }); await form.emit('submit');
  assert.deepEqual(JSON.parse(f.calls.find(call => call.method === 'PATCH').body), { name: '新名称' });
}

// Access checks apply to the row before opening a device draft.
{
  const f = fixture('user'); roleMerchantContext(f); f.spec.setPage('devices');
  assert.equal(editDeviceButton(f), undefined);
  const root = fixture('root'); roleMerchantContext(root); root.spec.setPage('devices');
  await editDeviceButton(root, { ...editableDevice, merchantId: 2 }).emit('click');
  assert.equal(root.document.querySelector('dialog'), null); assert.equal(root.calls.length, 0);
}

// The device name, UUID and SN occupy independent columns for every identifier pair.
for (const [uuid, sn] of [[registeredUuid, null], [null, deviceSn], [registeredUuid, deviceSn]]) {
  const f = fixture('root');
  const row = f.spec.deviceRow({ device: { uuid, sn, name: '02 号机' } });
  assert.equal(row.children[0].textContent, '02 号机');
  assert.equal(row.children[1].textContent, uuid ?? '—');
  assert.equal(row.children[2].textContent, sn ?? '—');
  assert.ok(row.children[1].classList.contains('device-uuid'));
  assert.ok(row.children[2].classList.contains('device-sn'));
}

// Transitional list responses can put the SN in the old UUID field.
for (const uuid of [null, registeredUuid]) {
  const f = fixture('root'); roleMerchantContext(f); f.spec.setPage('devices');
  const device = { ...editableDevice, uuid: uuid ?? deviceSn, registeredUuid: uuid, sn: deviceSn };
  const row = f.spec.deviceRow({ device });
  assert.equal(row.querySelector('.device-uuid').textContent, uuid ?? '—');
  assert.equal(row.querySelector('.device-sn').textContent, deviceSn);

  await editDeviceButton(f, device).emit('click');
  const { form } = controls(f);
  assert.equal(merchantField(form, '设备 UUID').value, uuid ?? '');
  assert.equal(merchantField(form, '设备 SN').value, deviceSn);
  merchantField(form, '设备名称').value = '修改后设备名';
  f.replies.push({ device }); await form.emit('submit');
  assert.deepEqual(JSON.parse(f.calls.find(call => call.method === 'PATCH').body), { name: '修改后设备名' });
}

// A delayed edit cannot refresh the list or expire a newer session after the scope changes.
for (const expired of [false, true]) {
  const f = fixture('root'), { first, second } = roleMerchantContext(f);
  f.spec.setPage('devices');
  await editDeviceButton(f).emit('click');
  const { form } = controls(f), response = deferred(), started = deferred();
  merchantField(form, '设备名称').value = '02 号机';
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) };
    f.calls.push({ path, ...options }); started.resolve(); return response.promise;
  };
  const submission = form.emit('submit'); await started.promise;
  f.spec.selectManagementMerchant(second);
  const newUser = { id: 11, role: 'root' };
  f.spec.advanceLogin(); f.spec.setUser(newUser);
  response.resolve(expired ? expiredSessionReply() : { ok: true, json: async () => ({ device: { id: 7, name: '02 号机' } }) });
  await submission;
  assert.equal(f.spec.getUser(), newUser);
  assert.equal(f.calls.find(call => call.method === 'PATCH').headers['X-Merchant-Id'], String(first.id));
  assert.equal(f.context.pageLoads, 0);
  assert.equal(f.document.querySelector('.toast'), null);
}
console.log('Device name and UUID/SN validation and display, partial editing and delayed-response isolation verified.');

// A transfer cannot accidentally be submitted after the operation context changes.
{
  const f = fixture('root'); const sourceMerchant = { id: 1, name: 'First' }, targetMerchant = { id: 2, name: 'Second' };
  f.spec.setContext(sourceMerchant); f.replies.push({ items: [sourceMerchant, targetMerchant], currentMerchantId: 1 });
  await f.spec.transferDialog('devices', { id: 3 });
  const form = f.document.querySelector('dialog').querySelector('form');
  form.querySelector('select').value = '2'; form.querySelector('textarea').value = 'Synthetic transfer';
  f.spec.setContext(targetMerchant); await form.emit('submit');
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 0);
  assert.match(form.textContent, /当前商户已变化/);
}
console.log('Root merchant navigation, scoped headers, secret-free edits and transfer context verified.');

// Device-transfer instructions follow the server's entry comparison rather than requiring every device to change QR.
for (const requiresNewQr of [false, true]) {
  const f = fixture('root'); const first = { id: 1, name: 'First' }, second = { id: 2, name: 'Second' };
  f.spec.setContext(first); f.replies.push({ items: [first, second], currentMerchantId: 1 });
  await f.spec.transferDialog('devices', { id: 3 });
  const form = f.document.querySelector('dialog').querySelector('form');
  assert.match(form.textContent, /共用同一小程序入口可保留二维码/);
  form.querySelector('select').value = '2'; form.querySelector('textarea').value = 'Synthetic transfer';
  f.replies.push({ device: { id: 3, merchantId: 2 }, requiresNewQr }); await form.emit('submit');
  const notice = f.document.querySelector('.toast').textContent;
  assert.match(notice, requiresNewQr ? /更换目标入口二维码/ : /原二维码可继续使用/);
  if (!requiresNewQr) assert.doesNotMatch(notice, /请换码|请更换/);
  const transferred = f.calls.find(call => call.method === 'POST');
  assert.equal(JSON.parse(transferred.body).venueId, 11);
}

const syntheticVenue = { id: 11, merchantId: 2, name: 'Synthetic venue', address: 'Synthetic address', contactName: 'Synthetic contact', contactPhone: '00000000000', description: 'Synthetic venue description', status: 'active', useFeeCents: 2005, depositCents: 10010, version: 3 };

// Device managers read venue information while only merchant administrators/root edit it.
{
  const f = fixture('manager'); f.spec.setUser({ id: 10, role: 'manager', merchantId: 2 }); f.spec.setContext({ id: 2, name: 'Second' });
  assert.equal(f.spec.canManageVenues('manager'), false); assert.equal(f.spec.canManageVenues('adminer'), true); assert.equal(f.spec.canManageVenues('root'), true);
  f.spec.venueDialog(); assert.equal(f.document.querySelector('dialog'), null);
  const content = f.document.createElement('section'); f.spec.renderVenues(content, { items: [syntheticVenue] });
  assert.match(content.textContent, /Synthetic venue/); assert.match(content.textContent, /20.05/); assert.match(content.textContent, /100.10/);
  assert.equal(content.querySelectorAll('button').length, 0);
}

// Venue prices are entered in yuan and submitted as exact integer cents in the authenticated merchant scope.
{
  const f = fixture('adminer'); f.spec.setUser({ id: 10, role: 'adminer', merchantId: 2 }); f.spec.setContext({ id: 2, name: 'Second' });
  f.spec.venueDialog(); const form = f.document.querySelector('dialog').querySelector('form'), inputs = form.querySelectorAll('input');
  inputs[0].value = '  Venue two  '; inputs[1].value = 'Synthetic address'; inputs[2].value = 'Synthetic contact'; inputs[3].value = '00000000000'; inputs[4].value = '20.05'; inputs[5].value = '100.10';
  form.querySelector('textarea').value = 'Venue description';
  f.replies.push({ venue: syntheticVenue }); await form.emit('submit');
  const written = f.calls.find(call => call.method === 'POST'), payload = JSON.parse(written.body);
  assert.equal(written.path, '/api/v2/rental/admin/venues'); assert.equal(written.headers['X-Merchant-Id'], '2');
  assert.equal(payload.name, 'Venue two'); assert.equal(payload.useFeeCents, 2005); assert.equal(payload.depositCents, 10010);
  assert.equal(payload.merchantId, undefined); assert.equal(payload.version, undefined);
}

// Invalid precision never gets sent, and edits keep the server's version.
{
  const f = fixture('root'); f.spec.setContext({ id: 2, name: 'Second' }); f.spec.venueDialog(syntheticVenue);
  const form = f.document.querySelector('dialog').querySelector('form'), inputs = form.querySelectorAll('input');
  inputs[4].value = '20.005'; await form.emit('submit'); assert.equal(f.calls.length, 0); assert.match(form.textContent, /两位小数/);
  inputs[4].value = '20.05'; f.replies.push({ venue: syntheticVenue }); await form.emit('submit');
  const written = f.calls.find(call => call.method === 'PATCH'); assert.equal(JSON.parse(written.body).version, 3);
}

// Root changing merchant while editing cannot save the venue into a different merchant.
{
  const f = fixture('root'); f.spec.setContext({ id: 2, name: 'Second' }); f.spec.venueDialog(syntheticVenue);
  const form = f.document.querySelector('dialog').querySelector('form'); f.spec.setContext({ id: 3, name: 'Third' }); await form.emit('submit');
  assert.equal(f.calls.length, 0); assert.match(form.textContent, /当前商户已变化/);
}

// A merchant card locks the header, venue route, breadcrumb and new-venue draft to the same merchant.
{
  const f = fixture('root'), first = { id: 1, code: 'first', name: 'First', status: 'active' }, second = { id: 2, code: 'second', name: 'Second', status: 'active' };
  f.spec.setContext(first, [first, second]); f.context.location.hash = '#merchants';
  f.context.fetch = async (path, options = {}) => {
    f.calls.push({ path, ...options });
    return { ok: true, json: async () => path.endsWith('/admin/merchants') ? { items: [first, second] } : { items: [syntheticVenue] } };
  };
  f.spec.shell(); await f.spec.refreshMerchants(); f.spec.useRealPages(); await f.spec.loadPage();
  const card = f.app.querySelectorAll('article').find(node => node.querySelector('h2').textContent === 'Second');
  await card.querySelectorAll('button').find(node => node.textContent === '管理场地').emit('click');
  assert.equal(f.spec.managementMerchantId(), 2); assert.equal(f.app.querySelector('#merchant-context').querySelector('select').value, '2');
  assert.equal(f.app.querySelector('.nav-merchant-scope').textContent, 'Second · second');
  assert.equal(f.context.location.searchParams.get('merchantId'), '2');
  assert.equal(f.context.location.hash, '#venues'); await f.windowEvents.get('hashchange')();
  assert.equal(f.app.querySelector('.breadcrumb').textContent, '商户管理 / Second / 场地');
  assert.equal(f.app.querySelector('h1').textContent, 'Second / 场地');
  assert.equal(f.app.querySelector('.nav-parent').classList.contains('active'), true);
  assert.equal(f.calls.find(call => call.path.endsWith('/admin/venues')).headers['X-Merchant-Id'], '2');
  f.spec.venueDialog(); const dialog = f.document.querySelector('dialog');
  assert.match(dialog.textContent, /所属商户：Second（second \/ ID 2）/); dialog.close();
  await f.app.querySelectorAll('button').find(node => node.textContent === '返回商户列表').emit('click');
  f.context.location.hash = '#merchants'; await f.windowEvents.get('hashchange')();
  assert.equal(f.app.querySelector('h1').textContent, '商户管理'); assert.equal(f.app.querySelectorAll('article').length, 2);
}

// Both staff roles take their scope from managementMerchant and cannot switch merchants.
for (const role of ['adminer', 'manager']) {
  const f = fixture(role), own = { id: 2, code: 'own', name: 'Own merchant' }, other = { id: 3, code: 'other', name: 'Other merchant' };
  f.context.location.searchParams.set('merchantId', '3');
  await f.spec.completeLogin({ user: { id: 10, role, merchantId: 99 }, managementMerchant: own, merchant: { id: 1, name: 'Entry legacy alias' } }, () => true);
  f.spec.setContext(other, [other]); f.spec.renderMerchantContext();
  assert.equal(f.spec.managementMerchantId(), 2); assert.equal(f.app.querySelector('#merchant-context').querySelector('select'), null);
  assert.equal(f.context.location.searchParams.get('merchantId'), '2');
  assert.match(f.app.querySelector('#merchant-context').textContent, /Own merchant/);
  assert.equal(f.app.querySelector('.nav-merchant-scope').textContent, 'Own merchant · own');
  f.spec.useRealPages(); f.spec.setPage('merchants'); await f.spec.loadPage();
  assert.equal(f.app.querySelector('h1').textContent, '我的商户'); assert.equal(f.app.querySelectorAll('article').length, 1);
  assert.equal(f.app.querySelector('article').querySelector('h2').textContent, 'Own merchant');
  assert.equal(f.spec.selectManagementMerchant(other), false);
  f.spec.openMerchantVenues(other); assert.equal(f.spec.managementMerchantId(), 2);
  f.context.location.hash = '#venues'; await f.windowEvents.get('hashchange')();
  assert.equal(f.calls.find(call => call.path.endsWith('/admin/venues')).headers['X-Merchant-Id'], '2');
  assert.equal(f.app.querySelector('.breadcrumb').textContent, '我的商户 / Own merchant / 场地');
  f.spec.venueDialog();
  if (role === 'adminer') assert.match(f.document.querySelector('dialog').textContent, /所属商户：Own merchant（own \/ ID 2）/);
  else { assert.equal(f.document.querySelector('dialog'), null); f.spec.roleDialog({ id: 11, role: 'user' }); assert.equal(f.document.querySelector('dialog'), null); }
  assert.equal(f.calls.some(call => call.path.includes('/rental/admin/merchants')), false);
  assert.equal(f.app.querySelectorAll('button').some(node => node.textContent === '新建商户' || node.textContent === '编辑配置'), false);
}

// No selected or assigned merchant means no venue request, no creation button and no dialog.
for (const role of ['root', 'adminer']) {
  const f = fixture(role); f.spec.setContext(null); f.context.location.hash = '#venues';
  f.context.fetch = async (path, options = {}) => { f.calls.push({ path, ...options }); return { ok: true, json: async () => ({ items: [{ id: 1, name: 'Entry' }], currentMerchantId: 1 }) }; };
  f.spec.shell(); if (role === 'root') await f.spec.refreshMerchants(); f.spec.useRealPages(); await f.spec.loadPage();
  assert.equal(f.spec.managementMerchantId(), null); assert.equal(f.calls.some(call => call.path.endsWith('/admin/venues')), false);
  assert.equal(f.app.querySelectorAll('button').some(node => node.textContent === '新建场地'), false);
  f.spec.venueDialog(); assert.equal(f.document.querySelector('dialog'), null);
  assert.match(f.app.querySelector('#main-content').textContent, /请先选择所属商户/);
  f.spec.setPage('overview'); await f.spec.loadPage(); assert.equal(f.calls.some(call => call.path.endsWith('/admin/overview')), false);
}

// Switching during a delayed protocol preflight invalidates the draft before any POST is dispatched.
{
  const f = fixture('root'), first = { id: 2, name: 'First' }, second = { id: 3, name: 'Second' };
  f.spec.setContext(first, [first, second]); f.spec.venueDialog(); const form = f.document.querySelector('dialog').querySelector('form');
  merchantField(form, '场地名称').value = 'Draft'; merchantField(form, '每次租金（元）').value = '1'; merchantField(form, '押金（元）').value = '2';
  let release; const delayed = new Promise(resolve => { release = resolve; });
  f.context.fetch = async (path, options = {}) => { if (path.endsWith('/rental/capabilities')) { await delayed; return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) }; } f.calls.push({ path, ...options }); return { ok: true, json: async () => ({}) }; };
  const pending = form.emit('submit'); f.spec.selectManagementMerchant(second); release(); await pending;
  assert.equal(f.calls.some(call => call.method === 'POST'), false); assert.equal(f.spec.managementMerchantId(), 3);
}

// An already dispatched save stays on its captured header, locks duplicates and cannot navigate a new context.
{
  const f = fixture('root'), first = { id: 2, name: 'First' }, second = { id: 3, name: 'Second' };
  f.spec.setContext(first, [first, second]); f.spec.venueDialog(); const form = f.document.querySelector('dialog').querySelector('form');
  merchantField(form, '场地名称').value = 'Draft'; merchantField(form, '每次租金（元）').value = '1'; merchantField(form, '押金（元）').value = '2';
  let release, started; const delayed = new Promise(resolve => { release = resolve; }), dispatch = new Promise(resolve => { started = resolve; });
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) };
    f.calls.push({ path, ...options }); started(); await delayed; return { ok: true, json: async () => ({ venue: syntheticVenue }) };
  };
  const pending = form.emit('submit'); await dispatch; await form.emit('submit');
  f.spec.selectManagementMerchant(second); f.spec.setPage('merchants'); f.context.location.hash = '#merchants'; release(); await pending;
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].headers['X-Merchant-Id'], '2'); assert.equal(f.calls[0].beforeDispatch, undefined);
  assert.equal(f.spec.managementMerchantId(), 3); assert.equal(f.context.location.hash, '#merchants'); assert.equal(f.context.pageLoads, 0);
  assert.match(f.document.querySelector('.toast').textContent, /First的场地已保存/);
}

// A failed draft cannot be replayed after switching away and back, even if its fields remain available.
{
  const f = fixture('root'), first = { id: 2, name: 'First' }, second = { id: 3, name: 'Second' };
  f.spec.setContext(first, [first, second]); f.spec.venueDialog(); const form = f.document.querySelector('dialog').querySelector('form');
  merchantField(form, '场地名称').value = 'Draft'; merchantField(form, '每次租金（元）').value = '1'; merchantField(form, '押金（元）').value = '2';
  f.context.fetch = async (path, options = {}) => { if (path.endsWith('/rental/capabilities')) return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) }; f.calls.push({ path, ...options }); return { ok: false, status: 409, json: async () => ({ message: 'Conflict' }) }; };
  await form.emit('submit'); assert.match(form.textContent, /场地已被更新/);
  f.spec.setContext(second, [first, second]); f.spec.setContext(first, [first, second]); await form.emit('submit'); assert.equal(f.calls.length, 1);
}

// Real page loading ignores old venue/overview responses after a synchronous merchant selection change.
for (const page of ['venues', 'overview']) {
  const f = fixture('root'), first = { id: 1, name: 'First' }, second = { id: 2, name: 'Second' };
  f.spec.setContext(first, [first, second]);
  f.context.fetch = async () => ({ ok: true, json: async () => ({ items: [first, second] }) });
  f.spec.shell(); await f.spec.refreshMerchants(); f.spec.setContext(first, [first, second]);
  let release; const delayed = new Promise(resolve => { release = resolve; });
  f.context.fetch = async (path, options = {}) => { f.calls.push({ path, ...options }); const old = options.headers['X-Merchant-Id'] === '1'; if (old) await delayed; return { ok: true, json: async () => page === 'venues' ? { items: [{ ...syntheticVenue, name: old ? 'Old venue' : 'Current venue' }] } : { merchant: old ? first : second, devices: {}, orders: {} } }; };
  f.spec.useRealPages(); f.spec.setPage(page); const pending = f.spec.loadPage();
  f.spec.selectManagementMerchant(second); await f.spec.loadPage(); release(); await pending;
  assert.equal(f.spec.managementMerchantId(), 2); assert.equal(f.spec.managementMerchant().name, 'Second');
  assert.equal(f.app.querySelector('#merchant-context').querySelector('select').value, '2');
  if (page === 'venues') { assert.match(f.app.querySelector('#main-content').textContent, /Current venue/); assert.doesNotMatch(f.app.querySelector('#main-content').textContent, /Old venue/); }
}

// Older merchant-list responses cannot replace a newer selected merchant or its visible name.
{
  const f = fixture('root'), first = { id: 1, name: 'First' }, second = { id: 2, name: 'Second' };
  f.spec.setContext(first, [first, second]);
  let release, count = 0; const delayed = new Promise(resolve => { release = resolve; });
  f.context.fetch = async () => { const old = ++count === 1; if (old) await delayed; return { ok: true, json: async () => ({ items: [first, { ...second, name: old ? 'Stale name' : 'Fresh name' }] }) }; };
  const pending = f.spec.refreshMerchants(); f.spec.selectManagementMerchant(second); await f.spec.refreshMerchants(); release(); await pending;
  assert.equal(f.spec.managementMerchantId(), 2); assert.equal(f.spec.managementMerchant().name, 'Fresh name');
}
console.log('Merchant venue hierarchy, fixed draft scopes, no-scope gates and delayed response isolation verified.');

// Registration has no unbound fallback when all venues are unavailable.
{
  const f = fixture('root'); f.spec.setContext({ id: 2, name: 'Second' }); f.replies.push({ items: [{ ...syntheticVenue, status: 'paused' }] });
  await f.spec.createDeviceDialog(); const form = f.document.querySelector('dialog').querySelector('form');
  assert.match(form.textContent, /暂无可用场地/); assert.equal(form.querySelectorAll('input').length, 0); assert.equal(f.calls.some(call => call.method), false);
}

// Device configuration binds a venue and toggles rental; it never edits venue pricing.
{
  const f = fixture('manager'); f.spec.setUser({ id: 10, role: 'manager', merchantId: 2 }); f.spec.setContext({ id: 2, name: 'Second' });
  f.replies.push({ items: [syntheticVenue, { ...syntheticVenue, id: 22, name: 'Venue 22' }] });
  await f.spec.configureDialog({ device: { id: 7, name: 'Synthetic device', venueId: 11 }, pricing: { enabled: true, version: 5 } });
  const form = f.document.querySelector('dialog').querySelector('form'), select = form.querySelector('select');
  assert.equal(form.querySelectorAll('input').length, 1); select.value = '22'; await select.emit('change');
  assert.equal(form.querySelector('input').checked, false);
  f.replies.push({ device: { id: 7 } }); await form.emit('submit');
  const written = f.calls.find(call => call.method === 'PATCH');
  assert.deepEqual(JSON.parse(written.body), { enabled: false, venueId: 22, version: 5 });
}

// A paused current venue may still be kept while switching its device off.
{
  const f = fixture('manager'); f.spec.setUser({ id: 10, role: 'manager', merchantId: 2 }); f.spec.setContext({ id: 2, name: 'Second' });
  f.replies.push({ items: [{ ...syntheticVenue, status: 'paused' }] });
  await f.spec.configureDialog({ device: { id: 7, name: 'Synthetic device', venueId: 11 }, pricing: { enabled: false, deviceEnabled: true, version: 5 } });
  const form = f.document.querySelector('dialog').querySelector('form'); assert.equal(form.querySelector('input').checked, false);
  f.replies.push({ device: { id: 7 } }); await form.emit('submit');
  assert.deepEqual(JSON.parse(f.calls.find(call => call.method === 'PATCH').body), { enabled: false, venueId: 11, version: 5 });
}
console.log('Venue management, exact pricing, required device venue binding and paused-venue controls verified.');

// Switching a transfer target discards an older target's late venue result and keeps the source scope unchanged.
{
  const f = fixture('root'), first = { id: 1, name: 'First' }, second = { id: 2, name: 'Second' }, third = { id: 3, name: 'Third' };
  f.spec.setContext(first); f.replies.push({ items: [first, second, third], currentMerchantId: 1 }, { items: [{ ...syntheticVenue, id: 21, merchantId: 2 }] });
  await f.spec.transferDialog('devices', { id: 7 });
  const form = f.document.querySelector('dialog').querySelector('form'), [merchant, venue] = form.querySelectorAll('select');
  let releaseOld; const oldResponse = new Promise(resolve => { releaseOld = resolve; });
  f.context.fetch = async (path, options = {}) => {
    if (path.endsWith('/rental/capabilities')) return { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) };
    f.calls.push({ path, ...options });
    if (options.method === 'POST') return { ok: true, json: async () => ({ requiresNewQr: false }) };
    if (options.headers['X-Merchant-Id'] === '2') await oldResponse;
    return { ok: true, json: async () => ({ items: [{ ...syntheticVenue, id: options.headers['X-Merchant-Id'] === '3' ? 31 : 21 }] }) };
  };
  merchant.value = '2'; const pendingOld = merchant.emit('change');
  merchant.value = '3'; await merchant.emit('change'); releaseOld(); await pendingOld;
  assert.equal(venue.value, '31'); assert.equal(venue.querySelectorAll('option').some(option => option.value === '21'), false);
  form.querySelector('textarea').value = 'Synthetic transfer'; await form.emit('submit');
  const written = f.calls.find(call => call.method === 'POST');
  assert.deepEqual(JSON.parse(written.body), { merchantId: 3, venueId: 31, reason: 'Synthetic transfer' });
  assert.equal(written.headers['X-Merchant-Id'], '1');
}

// A target with no active venue cannot accept a device transfer.
{
  const f = fixture('root'), first = { id: 1, name: 'First' }, second = { id: 2, name: 'Second' };
  f.spec.setContext(first); f.replies.push({ items: [first, second], currentMerchantId: 1 }, { items: [] });
  await f.spec.transferDialog('devices', { id: 7 });
  const form = f.document.querySelector('dialog').querySelector('form');
  assert.match(form.textContent, /目标商户暂无可用场地/); form.querySelector('textarea').value = 'Synthetic transfer'; await form.emit('submit');
  assert.equal(f.calls.some(call => call.method === 'POST'), false);
}
console.log('Transfer venue scope, unavailable targets and delayed target responses verified.');

// Future protocol requirements block writes while historical reads remain available.
{
  const f = fixture('root'); let capabilities = 0, business = 0;
  f.context.fetch = async path => path.endsWith('/rental/capabilities') ? (++capabilities, { ok: true, json: async () => ({ currentClientProtocol: 3, minClientProtocol: 3 }) }) : (++business, { ok: true, json: async () => ({ items: [] }) });
  await assert.rejects(f.spec.api('/rental/admin/venues', { method: 'POST', body: '{}' }), error => error.code === 'CLIENT_UPGRADE_REQUIRED');
  assert.equal(business, 0); await f.spec.api('/rental/admin/orders'); assert.equal(business, 1); assert.equal(capabilities, 1);
}

// Complete replacement needs all receiving-account credentials and keeps AppSecret independent.
{
  const f = fixture('root');
  f.replies.push({ merchant: { id: 2, code: 'merchant_2', name: 'Synthetic merchant', origin: 'https://d1.4mr.cn', appId: 'wx1111111111111111', mchId: '2000000002', status: 'draft', configuration: {} } });
  await f.spec.merchantDialog(2); const form = f.document.querySelector('dialog').querySelector('form');
  form.querySelectorAll('input').filter(input => input.type === 'checkbox')[1].checked = true;
  await form.emit('submit'); assert.equal(f.calls.some(call => call.method), false); assert.match(form.textContent, /完整替换时/);
  for (const label of ['商户私钥（PEM）', 'API v3 密钥', '商户证书序列号', '微信支付公钥 ID / 平台证书序列号', '微信支付公钥 / 平台证书（PEM）']) {
    form.querySelectorAll('label').find(node => node.children[0]?.textContent === label).querySelector('input,textarea').value = 'synthetic-credential';
  }
  f.replies.push({ merchant: { id: 2 } }, { items: [], currentMerchantId: 1 }); await form.emit('submit');
  const written = f.calls.find(call => call.method === 'PATCH'), payload = JSON.parse(written.body);
  assert.equal(payload.replaceCredentials, true); assert.equal(payload.code, 'merchant_2'); assert.equal(payload.credentials.appSecret, undefined);
  assert.equal(written.headers['X-Client-Protocol'], '2'); assert.ok(written.headers['X-Client-Version']);
}

// The unrestricted platform directory remains root-only.
{
  const f = fixture('root'); const bar = f.spec.renderToolbar('users', { total: 0 });
  const scope = bar.querySelector('select'); assert.equal(scope.value, 'employees'); scope.value = 'platform'; await scope.emit('change'); assert.equal(f.spec.getUserScope(), 'platform');
  const adminer = fixture('adminer');
  const adminerScope = adminer.spec.renderToolbar('users', { total: 0 }).querySelector('select');
  adminerScope.value = 'platform'; await adminerScope.emit('change'); assert.equal(adminer.spec.getUserScope(), 'employees');
}
console.log('Protocol gating, complete payment-credential recovery and employee/platform scopes verified.');

const qrDevice = { id: 7, uuid: registeredUuid, name: 'Public device name', type: 'Rokid Studio2', merchantId: 2, merchantName: 'Synthetic merchant', venueName: 'Synthetic venue' };
const qrPath = kind => '/api/v2/rental/admin/devices/7/qrcode?identifier=' + kind + '&format=typed';
const currentQrName = '一楼 <备用机> & 头显';
const qrReply = () => ({ device: { ...qrDevice, name: currentQrName }, url: 'https://d.4mr.cn/d?i=' + registeredUuid + '&t=rs2', qr: { size: 21, modules: '1' + '0'.repeat(440) } });
const qrButton = (dialog, label) => dialog.querySelectorAll('button').find(node => node.textContent === label);
function qrFixture(role = 'root') {
  const f = fixture(role);
  f.spec.setUser({ id: 10, role, merchantId: role === 'root' ? null : 2 });
  f.spec.setContext({ id: 2, name: 'Synthetic merchant' });
  return f;
}

// Every device-management role can request a persisted device's code in its current scope.
for (const role of ['manager', 'adminer', 'root']) {
  const f = qrFixture(role);
  f.replies.push(qrReply());
  const row = f.spec.deviceRow({ device: qrDevice, pricing: {} });
  const trigger = row.querySelectorAll('button').find(node => node.textContent === '二维码');
  assert.ok(trigger, 'Missing device QR action for ' + role);
  await trigger.emit('click');
  const request = f.calls.find(call => call.path === qrPath('uuid'));
  assert.ok(request); assert.equal(request.method, undefined); assert.equal(request.headers['X-Merchant-Id'], '2'); assert.equal(request.credentials, 'same-origin');
  assert.equal(f.calls.some(call => call.method), false);
  const dialog = f.document.querySelector('.device-qr-dialog'), label = dialog.querySelector('.device-qr-label');
  assert.match(label.textContent, /微信扫一扫租赁/);
  assert.equal(label.querySelector('img'), null); assert.equal(label.querySelector('script'), null);
  const svg = label.querySelector('svg');
  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.deepEqual(svg.children.slice(1).map(node => node.textContent), [currentQrName, '', 'UUID：' + qrDevice.uuid]);
  assert.match(svg.getAttribute('aria-label'), /设备名称/);
  for (const label of ['打印标签', '下载 PNG', '下载 SVG']) assert.equal(qrButton(dialog, label).disabled, false);
  await qrButton(dialog, '打印标签').emit('click'); assert.equal(f.context.window.printCalls, 1);
  assert.equal(dialog.classList.contains('device-qr-print-target'), true); assert.ok(f.document.title.includes(qrDevice.uuid));
  f.windowEvents.get('afterprint')(); assert.equal(dialog.classList.contains('device-qr-print-target'), false); assert.equal(f.document.title, '');
}

// UUID is the initial choice when both identifiers exist. SN remains selectable.
for (const [identifiers, parameter, kind, identifier, fileIdentifier] of [
  [{ sn: null, uuid: registeredUuid }, 'i', 'UUID', registeredUuid, registeredUuid],
  [{ sn: deviceSn, uuid: registeredUuid }, 'i', 'UUID', registeredUuid, registeredUuid],
  [{ sn: deviceSn, uuid: registeredUuid }, 's', 'SN', deviceSn, deviceSn],
  [{ sn: deviceSn, uuid: null }, 's', 'SN', deviceSn, deviceSn],
  [{ sn: '0000123456789012', uuid: null }, 's', 'SN', '0000123456789012', '0000123456789012'],
  [{ sn: 'legacy/SN+01', uuid: null }, 's', 'SN', 'legacy/SN+01', 'legacy_SN_01'],
]) {
  const f = qrFixture(), device = { ...qrDevice, ...identifiers };
  const url = 'https://d.4mr.cn/d?' + parameter + '=' + encodeURIComponent(identifier) + '&t=rs2';
  const downloads = [];
  f.context.URL = class extends URL {
    static createObjectURL() { return 'blob:synthetic-qr-label'; }
  };
  f.context.Blob = Blob;
  f.context.XMLSerializer = class { serializeToString() { return '<svg/>'; } };
  const createElement = f.document.createElement;
  f.document.createElement = tag => {
    const element = createElement(tag);
    if (tag === 'a') element.click = () => downloads.push(element.download);
    return element;
  };
  const both = Boolean(device.uuid && device.sn);
  if (both && kind === 'SN') f.replies.push({ ...qrReply(), device });
  else f.replies.push({ ...qrReply(), device, url });
  await f.spec.deviceQrDialog({ device });
  const dialog = f.document.querySelector('.device-qr-dialog');
  const select = dialog.querySelector('select');
  assert.equal(!!select, both);
  if (select) {
    assert.equal(select.value, 'uuid');
    if (kind === 'SN') {
      f.replies.push({ ...qrReply(), device, url });
      select.value = 'sn'; await select.emit('change');
    }
  }
  assert.equal(f.calls.at(-1).path, qrPath(kind.toLowerCase()));
  const svg = dialog.querySelector('.device-qr-code');
  assert.equal(svg?.querySelector('.device-qr-identifier')?.textContent, kind + '：' + identifier);
  assert.equal(dialog.querySelector('.device-qr-link input').value, url);
  assert.equal(dialog.querySelector('.device-qr-model').textContent, 'Rokid Studio2');
  const print = qrButton(dialog, '打印标签');
  assert.equal(print.disabled, false);
  await print.emit('click');
  assert.equal(f.document.title, '设备标签 · ' + kind + '：' + identifier);
  await qrButton(dialog, '下载 SVG').emit('click');
  assert.deepEqual(downloads, ['device-7-' + kind.toLowerCase() + '-' + fileIdentifier + '.svg']);
}

// The transitional API chooses the registered identifier and returns a typed link on request.
for (const uuid of [null, registeredUuid]) {
  const f = qrFixture(), kind = uuid ? 'UUID' : 'SN', identifier = uuid ?? deviceSn;
  const device = { ...qrDevice, uuid: uuid ?? deviceSn, registeredUuid: uuid, sn: deviceSn };
  const parameter = uuid ? 'i' : 's';
  const url = 'https://d.4mr.cn/d?' + parameter + '=' + identifier + '&t=rs2';
  f.replies.push({ ...qrReply(), device, url });

  await f.spec.deviceQrDialog({ device });
  const dialog = f.document.querySelector('.device-qr-dialog');
  assert.equal(dialog.querySelector('select'), null);
  assert.equal(f.calls.at(-1).path, qrPath(kind.toLowerCase()));
  assert.equal(dialog.querySelector('.device-qr-identifier')?.textContent, kind + '：' + identifier);
  assert.equal(dialog.querySelector('.device-qr-link input').value, url);
  assert.equal(qrButton(dialog, '打印标签').disabled, false);
}

// Selecting SN discards an older UUID preview that arrives late.
{
  const f = qrFixture(), device = { ...qrDevice, sn: deviceSn }, previous = deferred();
  f.context.fetch = async path => path === qrPath('uuid') ? previous.promise :
    { ok: true, json: async () => ({ ...qrReply(), device, url: 'https://d.4mr.cn/d?s=' + deviceSn }) };
  const first = f.spec.deviceQrDialog({ device });
  const dialog = f.document.querySelector('.device-qr-dialog'), select = dialog.querySelector('select');
  select.value = 'sn'; await select.emit('change');
  previous.resolve({ ok: true, json: async () => qrReply() }); await first;
  assert.equal(dialog.querySelector('.device-qr-identifier').textContent, 'SN：' + deviceSn);
}

// A response without the name can fall back to the device name already in the list.
{
  const f = qrFixture(), reply = qrReply(); delete reply.device.name; f.replies.push(reply);
  await f.spec.deviceQrDialog({ device: qrDevice });
  const svg = f.document.querySelector('.device-qr-code');
  assert.equal(svg.querySelector('.device-qr-name').textContent, qrDevice.name);
  assert.equal(svg.querySelector('.device-qr-identifier').textContent, 'UUID：' + qrDevice.uuid);
}

{
  const f = qrFixture(), reply = qrReply();
  reply.device.name = '景区东门备用设备'.repeat(20);
  reply.device.uuid = null;
  reply.device.sn = 'long-equipment-id-'.repeat(10);
  reply.url = 'https://d.4mr.cn/d?s=' + reply.device.sn;
  f.replies.push(reply); await f.spec.deviceQrDialog({ device: reply.device });
  const svg = f.document.querySelector('.device-qr-code');
  for (const [className, value] of [['.device-qr-name', reply.device.name], ['.device-qr-identifier', 'SN：' + reply.device.sn]]) {
    const block = svg.querySelector(className);
    assert.ok(block.children.length > 1);
    assert.equal(block.textContent, value);
    for (const row of block.children) {
      assert.ok(Number(row.getAttribute('textLength')) <= Number(svg.getAttribute('width')) - 64);
      assert.equal(row.getAttribute('lengthAdjust'), 'spacingAndGlyphs');
    }
  }
}

// Loading or a failed QR response cannot produce a printable placeholder; retry uses the same device.
{
  const f = qrFixture(), response = deferred();
  f.context.fetch = async () => response.promise;
  const pending = f.spec.deviceQrDialog({ device: qrDevice });
  const dialog = f.document.querySelector('.device-qr-dialog');
  for (const label of ['打印标签', '下载 PNG', '下载 SVG']) assert.equal(qrButton(dialog, label).disabled, true);
  response.resolve({ ok: false, status: 503, json: async () => ({ message: 'Synthetic QR failure' }) }); await pending;
  assert.match(dialog.textContent, /Synthetic QR failure/); assert.equal(dialog.querySelector('.device-qr-code'), null);
  for (const label of ['打印标签', '下载 PNG', '下载 SVG']) assert.equal(qrButton(dialog, label).disabled, true);
  f.context.fetch = async (path, options = {}) => { f.calls.push({ path, ...options }); return { ok: true, json: async () => qrReply() }; };
  const retry = dialog.querySelectorAll('button').find(node => /重试|重新生成/.test(node.textContent)); assert.ok(retry); await retry.emit('click');
  assert.equal(f.calls.at(-1).path, qrPath('uuid')); assert.ok(dialog.querySelector('.device-qr-code')); assert.equal(qrButton(dialog, '打印标签').disabled, false);
}

// A late response cannot populate a closed dialog or revive a different merchant's QR preview.
for (const changeScope of [false, true]) {
  const f = qrFixture(), response = deferred();
  f.context.fetch = async () => response.promise;
  const pending = f.spec.deviceQrDialog({ device: qrDevice });
  const dialog = f.document.querySelector('.device-qr-dialog');
  if (changeScope) f.spec.setContext({ id: 3, name: 'Other merchant' });
  else await dialog.close();
  response.resolve({ ok: true, json: async () => qrReply() }); await pending;
  assert.equal(dialog.querySelector('.device-qr-code'), null);
  assert.equal(qrButton(dialog, '打印标签').disabled, true);
}

// Expiry from the active request still logs out. An earlier login's expiry does not.
for (const reauthenticated of [false, true]) {
  const f = qrFixture(), response = deferred(), user = f.spec.getUser();
  f.context.fetch = async () => response.promise;
  const pending = f.spec.deviceQrDialog({ device: qrDevice });
  if (reauthenticated) f.spec.advanceLogin();
  response.resolve(expiredSessionReply()); await pending;
  assert.equal(f.spec.getUser(), reauthenticated ? user : null);
  assert.equal(f.document.querySelector('.device-qr-code'), null);
}

// A mismatched device or broken response must never become a printable code for the selected row.
for (const corrupt of [
  reply => { reply.device.id = 8; },
  reply => { reply.url = 'https://d.4mr.cn/d?i=other-device&t=rs2'; },
  reply => { reply.device.uuid = deviceSn; reply.device.sn = deviceSn; reply.url = 'https://d.4mr.cn/d?i=' + deviceSn + '&t=rs2'; },
  reply => { reply.device.uuid = null; reply.device.sn = deviceSn; reply.url = 'https://d.4mr.cn/d?i=' + deviceSn + '&t=rs2'; },
  reply => { reply.device.sn = deviceSn; reply.url = 'https://d.4mr.cn/d?s=' + deviceSn + '&t=rs2'; },
  reply => { reply.url += '&s=' + deviceSn; },
  reply => { reply.url += '&%69=' + encodeURIComponent(qrDevice.uuid); },
  reply => { reply.qr.modules = '1'; },
]) {
  const f = qrFixture(), reply = qrReply(); corrupt(reply); f.replies.push(reply);
  await f.spec.deviceQrDialog({ device: qrDevice });
  const dialog = f.document.querySelector('.device-qr-dialog');
  assert.equal(dialog.querySelector('.device-qr-code'), null); assert.equal(qrButton(dialog, '打印标签').disabled, true);
  await qrButton(dialog, '打印标签').emit('click'); assert.equal(f.context.window.printCalls, 0);
}
console.log('Device QR scope, safe labels, print readiness, retry and delayed-response isolation verified.');

const brandingReply = (changes = {}) => ({ merchant: { id: 2, code: 'synthetic', name: 'Synthetic merchant' }, branding: { displayName: 'Synthetic brand', logoUrl: 'https://admin.example.test/api/v2/rental/branding/2/logo?v=4', version: 4, updatedAt: '2026-11-15T12:00:00.000Z', ...changes } });
const appearanceReply = (changes = {}, venueChanges = {}) => ({ venue: { id: 11, merchantId: 2, name: 'Synthetic venue', ...venueChanges }, appearance: { theme: 'aero', heroImageUrl: 'https://admin.example.test/api/v2/rental/venues/11/hero?v=4', version: 4, updatedAt: '2026-11-15T12:00:00.000Z', ...changes } });
function brandingFixture(role = 'adminer', render = true) {
  const f = fixture(role), first = { id: 2, code: 'synthetic', name: 'Synthetic merchant' }, second = { id: 3, code: 'other', name: 'Other merchant' };
  f.spec.setUser({ id: 10, role, merchantId: role === 'root' ? null : 2 }); f.spec.setContext(first, [first, second]); f.spec.setPage('branding');
  const content = f.document.createElement('section'); f.app.append(content); if (render) f.spec.renderBranding(content, brandingReply());
  const form = content.querySelector('form');
  return { ...f, first, second, content, form, name: form?.querySelectorAll('input')[0], upload: form?.querySelectorAll('input').find(node => node.type === 'file'), logo: form?.querySelectorAll('input').find(node => node.type === 'url'), submit: form?.querySelectorAll('button').find(node => node.type === 'submit') };
}
async function appearanceFixture(role = 'adminer', appearance = appearanceReply()) {
  const f = brandingFixture(role, false); f.spec.setPage('venues'); f.replies.push(appearance, brandingReply());
  await f.spec.venueAppearanceDialog({ id: 11, merchantId: 2, name: 'Synthetic venue' });
  const dialog = f.document.querySelector('.venue-appearance-dialog'), form = dialog?.querySelector('form');
  return { ...f, dialog, form, hero: form?.querySelectorAll('input').find(node => node.type === 'url'), upload: form?.querySelectorAll('input').find(node => node.type === 'file'), submit: form?.querySelectorAll('button').find(node => node.type === 'submit') };
}

// Merchant-wide identity and venue-specific appearance have distinct administrators and forms.
for (const role of ['manager', 'adminer', 'root']) {
  const f = fixture(role); f.context.location.hash = '#branding'; f.spec.shell();
  assert.equal(f.spec.canManageBranding(role), role !== 'manager'); assert.equal(f.app.querySelector('nav').querySelectorAll('a').some(node => node.dataset.page === 'branding'), role !== 'manager'); assert.equal(f.spec.getPage(), role === 'manager' ? 'overview' : 'branding');
  const scoped = brandingFixture(role); scoped.spec.renderVenues(scoped.content, { items: [{ id: 11, merchantId: 2, name: 'Synthetic venue' }] }); assert.equal(scoped.content.querySelectorAll('button').some(node => node.textContent === '样式设置'), role !== 'manager');
}
{
  const f = brandingFixture('manager'); assert.equal(f.form, null); await f.spec.venueAppearanceDialog({ id: 11, merchantId: 2, name: 'Synthetic venue' }); assert.equal(f.document.querySelector('dialog'), null);
  const root = fixture('root'); root.spec.setPage('branding'); const main = root.document.createElement('main'); main.id = 'main-content'; root.app.append(main); await root.spec.loadPage(); assert.equal(root.calls.length, 0); assert.match(main.textContent, /请先选择所属商户/);
}
for (const role of ['adminer', 'root']) {
  const f = brandingFixture(role); assert.equal(f.form.querySelectorAll('input').some(node => node.type === 'radio'), false); assert.equal(f.form.querySelectorAll('input').filter(node => node.type === 'file').length, 1); assert.doesNotMatch(f.form.textContent, /恢复默认主图/);
  assert.equal(f.content.querySelector('.branding-phone').classList.contains('branding-preview-theme-aero'), true); assert.equal(f.content.querySelector('.branding-preview-product').getAttribute('src'), '/admin/assets/aero-glasses.png');
  f.name.value = '<img src=x>'; await f.name.emit('input'); assert.equal(f.content.querySelector('.branding-preview-identity').querySelector('h3').textContent, '<img src=x>'); assert.equal(f.content.querySelector('.branding-preview-identity').querySelector('h3').querySelector('img'), null);
  f.replies.push(brandingReply({ displayName: '<img src=x>', version: 5 })); await f.form.emit('submit');
  const request = f.calls.find(call => call.method === 'PATCH'); assert.equal(request.headers['X-Merchant-Id'], '2'); assert.deepEqual(JSON.parse(request.body), { displayName: '<img src=x>', version: 4 }); assert.match(f.form.textContent, /品牌设置已保存/);
}
{
  const f = brandingFixture(); f.logo.value = 'javascript:alert(1)'; await f.logo.emit('input'); await f.form.emit('submit'); assert.equal(f.calls.length, 0); assert.match(f.form.textContent, /HTTPS/);
  f.logo.value = ''; await f.logo.emit('input'); f.context.fetch = async path => path.endsWith('/rental/capabilities') ? { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) } : { ok: false, status: 409, json: async () => ({ message: 'Conflict' }) }; await f.form.emit('submit'); assert.match(f.form.textContent, /其他管理员修改/); assert.equal(f.form.querySelectorAll('button').find(node => node.textContent === '重新加载最新配置').hidden, false);
}
{
  const f = brandingFixture(), data = deferred(); f.context.FileReader = class { readAsDataURL() { data.promise.then(value => { this.result = value; this.onload(); }); } };
  f.upload.files = [{ size: 20, type: 'image/png' }]; const pending = f.upload.emit('change'); assert.equal(f.submit.disabled, true); f.logo.value = 'https://images.example.test/new.png'; await f.logo.emit('input'); data.resolve('data:image/png;base64,c3ludGhldGlj'); await pending;
  f.replies.push(brandingReply({ logoUrl: f.logo.value, version: 5 })); await f.form.emit('submit'); const payload = JSON.parse(f.calls.find(call => call.method === 'PATCH').body); assert.equal(payload.logoUrl, 'https://images.example.test/new.png'); assert.equal(payload.logoDataUrl, undefined); assert.equal(payload.theme, undefined); assert.equal(payload.heroImageUrl, undefined);
}
{
  const f = brandingFixture(), data = deferred(); f.context.FileReader = class { readAsDataURL() { data.promise.then(value => { this.result = value; this.onload(); }); } }; f.upload.files = [{ size: 20, type: 'image/png' }]; const pending = f.upload.emit('change'); data.resolve('data:image/png;base64,c3ludGhldGlj'); await pending; f.replies.push(brandingReply({ version: 5 })); await f.form.emit('submit'); const payload = JSON.parse(f.calls.find(call => call.method === 'PATCH').body); assert.equal(payload.logoDataUrl, 'data:image/png;base64,c3ludGhldGlj'); assert.equal(payload.logoUrl, undefined);
  f.upload.files = [{ size: 256 * 1024 + 1, type: 'image/png' }]; await f.upload.emit('change'); assert.match(f.form.textContent, /256 KB/);
}
for (const changed of ['merchant', 'role']) {
  const f = brandingFixture('root'), pending = f.form.emit('submit'); if (changed === 'merchant') f.spec.setContext(f.second, [f.first, f.second]); else f.spec.setUser({ id: 10, role: 'manager', merchantId: 2 }); await pending; assert.equal(f.calls.some(call => call.method === 'PATCH'), false);
}
console.log('Merchant-wide name/logo scope, default previews, safe uploads and permission guards verified.');

// Each venue has its own version, palette and hero image; merchant identity is read-only.
for (const role of ['adminer', 'root']) {
  const f = await appearanceFixture(role); assert.match(f.form.textContent, /Synthetic merchant.*Synthetic venue/); assert.doesNotMatch(f.form.textContent, /景点首页路径|pages\/index\/index\?/);
  assert.equal(f.dialog.querySelector('.branding-preview-identity').querySelector('h3').textContent, 'Synthetic brand'); assert.equal(f.form.querySelectorAll('input').filter(node => node.type === 'file').length, 1);
  const radio = f.form.querySelectorAll('input').find(node => node.type === 'radio' && node.value === 'forest'); radio.checked = true; await radio.emit('change'); assert.equal(f.dialog.querySelector('.branding-phone').classList.contains('branding-preview-theme-forest'), true);
  f.replies.push(appearanceReply({ theme: 'forest', version: 5 })); await f.form.emit('submit'); const request = f.calls.find(call => call.method === 'PATCH'); assert.equal(request.path, '/api/v2/rental/admin/venues/11/appearance'); assert.equal(request.headers['X-Merchant-Id'], '2'); assert.deepEqual(JSON.parse(request.body), { theme: 'forest', version: 4 }); assert.match(f.form.textContent, /景点样式已保存/);
}
{
  const f = await appearanceFixture('adminer', appearanceReply({ theme: 'aero', heroImageUrl: '', version: 0 })); assert.equal(f.dialog.querySelector('.branding-preview-product').getAttribute('src'), '/admin/assets/aero-glasses.png'); assert.equal(f.dialog.querySelector('.branding-phone').classList.contains('branding-preview-theme-aero'), true);
}
{
  const f = await appearanceFixture(), image = f.dialog.querySelector('.branding-preview-product'); assert.equal(image.getAttribute('src'), appearanceReply().appearance.heroImageUrl);
  await f.form.querySelectorAll('button').find(node => node.textContent === '恢复默认主图').emit('click'); assert.equal(f.hero.value, ''); assert.equal(image.getAttribute('src'), '/admin/assets/aero-glasses.png'); assert.match(f.dialog.querySelector('.branding-preview-state').textContent, /未保存/);
  f.replies.push(appearanceReply({ heroImageUrl: '', version: 5 })); await f.form.emit('submit'); const payload = JSON.parse(f.calls.find(call => call.method === 'PATCH').body); assert.equal(payload.heroImageUrl, ''); assert.equal(payload.logoUrl, undefined);
}
{
  const f = await appearanceFixture(), image = f.dialog.querySelector('.branding-preview-product'); f.hero.value = 'https://images.example.test/hero.webp'; await f.hero.emit('input'); assert.equal(image.getAttribute('src'), f.hero.value); await image.emit('error'); assert.equal(image.getAttribute('src'), '/admin/assets/aero-glasses.png'); await image.emit('error'); assert.equal(image.hidden, true);
  f.hero.value = 'data:image/svg+xml,test'; await f.hero.emit('input'); await f.form.emit('submit'); assert.equal(f.calls.some(call => call.method === 'PATCH'), false); assert.match(f.form.textContent, /AR 眼镜主图地址须为完整 HTTPS/);
}
{
  const f = await appearanceFixture(), data = deferred(); f.context.FileReader = class { readAsDataURL() { data.promise.then(value => { this.result = value; this.onload(); }); } }; f.upload.files = [{ size: 300 * 1024, type: 'image/webp' }]; const pending = f.upload.emit('change'); assert.equal(f.submit.disabled, true); await f.form.emit('submit'); assert.equal(f.calls.some(call => call.method === 'PATCH'), false); data.resolve('data:image/webp;base64,aGVyby1zeW50aGV0aWM='); await pending; assert.equal(f.submit.disabled, false);
  f.replies.push(appearanceReply({ version: 5 })); await f.form.emit('submit'); const payload = JSON.parse(f.calls.find(call => call.method === 'PATCH').body); assert.equal(payload.heroDataUrl, 'data:image/webp;base64,aGVyby1zeW50aGV0aWM='); assert.equal(payload.heroImageUrl, undefined); assert.equal(payload.displayName, undefined); assert.equal(payload.logoDataUrl, undefined);
}
for (const change of ['url', 'reset', 'merchant', 'role', 'close']) {
  const f = await appearanceFixture('root'), data = deferred(); f.context.FileReader = class { readAsDataURL() { data.promise.then(value => { this.result = value; this.onload(); }); } }; f.upload.files = [{ size: 20, type: 'image/jpeg' }]; const pending = f.upload.emit('change');
  if (change === 'url') { f.hero.value = 'https://images.example.test/new-hero.jpg'; await f.hero.emit('input'); } if (change === 'reset') await f.form.querySelectorAll('button').find(node => node.textContent === '撤销未保存修改').emit('click'); if (change === 'merchant') f.spec.setContext(f.second, [f.first, f.second]); if (change === 'role') f.spec.setUser({ id: 10, role: 'manager', merchantId: 2 }); if (change === 'close') await f.dialog.close();
  data.resolve('data:image/jpeg;base64,c3ludGhldGlj'); await pending; assert.equal(f.hero.value, change === 'url' ? 'https://images.example.test/new-hero.jpg' : appearanceReply().appearance.heroImageUrl); assert.notEqual(f.dialog.querySelector('.branding-preview-product').getAttribute('src'), 'data:image/jpeg;base64,c3ludGhldGlj'); assert.equal(f.calls.some(call => call.method === 'PATCH'), false);
}
for (const file of [{ size: 512 * 1024 + 1, type: 'image/png' }, { size: 20, type: 'image/svg+xml' }]) { const f = await appearanceFixture(); f.upload.files = [file]; await f.upload.emit('change'); assert.match(f.form.textContent, /512 KB/); assert.equal(f.hero.value, appearanceReply().appearance.heroImageUrl); }
{
  const f = await appearanceFixture(); f.context.fetch = async path => path.endsWith('/rental/capabilities') ? { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) } : { ok: false, status: 409, json: async () => ({ message: 'Conflict' }) }; await f.form.emit('submit'); assert.match(f.form.textContent, /其他管理员修改/); assert.equal(f.form.querySelectorAll('button').find(node => node.textContent === '重新加载最新配置').hidden, false);
}
for (const change of ['merchant', 'role']) { const f = await appearanceFixture('root'), pending = f.form.emit('submit'); if (change === 'merchant') f.spec.setContext(f.second, [f.first, f.second]); else f.spec.setUser({ id: 10, role: 'manager', merchantId: 2 }); await pending; assert.equal(f.calls.some(call => call.method === 'PATCH'), false); }
// Both initial reads and save responses must stay bound to the original venue and merchant.
{
  const f = brandingFixture('root', false), response = deferred(); f.spec.setPage('venues'); f.context.fetch = async path => path.endsWith('/branding') ? { ok: true, json: async () => brandingReply() } : response.promise;
  const pending = f.spec.venueAppearanceDialog({ id: 11, merchantId: 2, name: 'Synthetic venue' }); f.spec.setContext(f.second, [f.first, f.second]); response.resolve({ ok: true, json: async () => appearanceReply() }); await pending; assert.equal(f.document.querySelector('.venue-appearance-dialog').querySelector('input'), null);
}
{
  const f = await appearanceFixture('root'), response = deferred(); f.context.fetch = async path => path.endsWith('/rental/capabilities') ? { ok: true, json: async () => ({ currentClientProtocol: 2, minClientProtocol: 2 }) } : response.promise; const pending = f.form.emit('submit'); await Promise.resolve(); await Promise.resolve(); f.spec.setContext(f.second, [f.first, f.second]); response.resolve({ ok: true, json: async () => appearanceReply({ theme: 'sunset', version: 5 }) }); await pending; assert.doesNotMatch(f.form.textContent, /景点样式已保存/);
}
for (const corrupt of [response => { response.venue.id = 12; }, response => { response.venue.merchantId = 3; }]) { const reply = appearanceReply(); corrupt(reply); const f = await appearanceFixture('root', reply); assert.match(f.form.textContent, /景点样式响应无效/); assert.equal(f.form.querySelector('input'), null); }
console.log('Venue appearance scope, default styling, safe independent hero uploads, conflicts and delayed-response isolation verified.');

const wikiProjectsPath = '/api/v2/rental/admin/auth/wiki-projects';
const wikiProjects = [
  { id: 'kiev', title: '基辅号 AR', subtitle: '团队资料' },
  { id: 'zhengding', title: '正定南门 AR', subtitle: '团队资料' },
  { id: 'yuefei', title: '汤阴岳飞庙 AR', subtitle: '团队资料' },
];
const wikiDetail = id => '/api/v2/rental/admin/wiki-projects/' + id + '/';
const wikiResponse = body => ({ ok: true, json: async () => body });
const catalogIds = f => f.app.querySelectorAll('.wiki-projects a').map(link => link.dataset.projectId);

// The fixed Wiki assignment is independent of the currently selected operational merchant.
{
  const f = fixture('root');
  const unrelated = { id: 77, name: 'Operational merchant' };
  f.spec.setContext(unrelated, [unrelated]);
  f.context.location.hash = '#wiki/zhengding';
  f.spec.shell(true);
  assert.equal(f.spec.canOpenPage('wiki'), true);
  const settings = { canRead: true, merchantId: 2, merchants: [{ id: 2, name: 'Assigned', status: 'paused' }, { id: 9, name: 'Eligible', status: 'active' }, { id: 6, name: 'Paused', status: 'paused' }] };
  const linkPath = '/api/v2/rental/wiki-share/zhengding/' + 'a'.repeat(64) + '/';
  const expiresAt = '2027-01-02T00:00:00.000Z';
  const paths = f.calls;
  let currentLink = false, rejectRevocation = true;
  f.context.fetch = async (path, opts = {}) => {
    paths.push({ path, ...opts });
    if (path === wikiProjectsPath) return wikiResponse({ items: wikiProjects });
    if (path === wikiProjectsPath + '/zhengding/access') {
      if (opts.method === 'PUT') settings.merchantId = JSON.parse(opts.body).merchantId;
      return { ok: true, json: async () => settings };
    }
    if (path === wikiProjectsPath + '/zhengding/links' && opts.method === 'POST') {
      currentLink = true;
      return { ok: true, json: async () => ({ id: 19, urlPath: linkPath, expiresAt }) };
    }
    if (path === wikiProjectsPath + '/zhengding/links/19' && opts.method === 'DELETE') {
      if (rejectRevocation) return { ok: false, status: 500, json: async () => ({ message: 'Synthetic revoke failure' }) };
      currentLink = false;
      return { ok: true, json: async () => ({ success: true }) };
    }
    return { ok: true, json: async () => ({ items: currentLink ? [{ id: 19, expiresAt, createdAt: '2027-01-01T00:00:00.000Z' }] : [] }) };
  };
  f.spec.useRealPages();
  await f.spec.loadPage();
  assert.equal(f.app.querySelector('iframe').getAttribute('src'), wikiDetail('zhengding'));
  assert.equal(f.app.querySelector('iframe').getAttribute('referrerpolicy'), 'no-referrer');
  const select = f.app.querySelector('.wiki-form').querySelector('select');
  assert.equal(select.value, '2');
  assert.equal(select.children.some(option => option.value === '77' || option.value === '6'), false);
  assert.equal(select.children.find(option => option.value === '2').disabled, true);
  assert.match(select.children.find(option => option.value === '2').textContent, /已暂停/);
  select.value = '9';
  await select.emit('change');
  await f.app.querySelector('.wiki-form').emit('submit');
  assert.equal(settings.merchantId, 9);
  const savedSelect = f.app.querySelector('.wiki-form').querySelector('select');
  savedSelect.value = '';
  await savedSelect.emit('change');
  await f.app.querySelector('.wiki-form').emit('submit');
  assert.equal(settings.merchantId, null);
  const writes = paths.filter(call => call.method === 'PUT');
  assert.deepEqual(JSON.parse(writes[0].body), { merchantId: 9 });
  assert.deepEqual(JSON.parse(writes[1].body), { merchantId: null });
  assert.equal(writes[0].headers['X-Merchant-Id'], undefined);
  const findButton = text => f.app.querySelectorAll('button').find(node => node.textContent === text);
  assert.match(f.app.textContent, /原件需在后台下载/);
  await findButton('创建 24 小时只读链接').emit('click');
  const created = f.app.querySelector('.wiki-created-link');
  assert.equal(created.querySelector('input').value, new URL(linkPath, f.context.location.origin).href);
  assert.equal(created.querySelector('a').rel, 'noopener noreferrer');
  const revoke = findButton('撤销');
  const revokeEvent = { currentTarget: revoke };
  const failedRevoke = revoke.listeners.get('click')[0].handler(revokeEvent);
  revokeEvent.currentTarget = null;
  await failedRevoke;
  assert.equal(revoke.disabled, false);
  assert.equal(f.app.querySelectorAll('.wiki-status').some(node => /Synthetic revoke failure/.test(node.textContent)), true);
  rejectRevocation = false;
  await revoke.emit('click');
  assert.equal(currentLink, false);
  assert.equal(created.querySelector('input'), null);
  assert.equal(paths.some(call => call.path === wikiProjectsPath + '/zhengding/links/19' && call.method === 'DELETE'), true);
}
for (const [role, serverAccess] of [['manager', true], ['adminer', false], ['adminer', true]]) {
  const f = fixture(role);
  const merchant = { id: 2, name: 'Synthetic' };
  let projects = serverAccess ? [wikiProjects[0], wikiProjects[2]] : [];
  f.context.location.hash = '#wiki';
  f.context.fetch = async (path, opts = {}) => {
    f.calls.push({ path, ...opts });
    if (path === wikiProjectsPath) return wikiResponse({ items: projects });
    if (path === wikiProjectsPath + '/kiev/access') return wikiResponse({ canRead: true });
    return wikiResponse({ items: [] });
  };
  await f.spec.completeLogin({ user: { id: 12, role, merchantId: 2 }, managementMerchant: merchant }, () => true);
  const expected = role === 'adminer' && serverAccess;
  assert.equal(f.spec.canOpenPage('wiki'), expected);
  assert.equal(f.app.querySelector('#wiki-nav')?.hidden === false, expected);
  assert.equal(f.calls.some(call => call.path === wikiProjectsPath), role === 'adminer');
  if (expected) {
    f.spec.useRealPages();
    await f.spec.loadPage();
    assert.deepEqual(catalogIds(f), ['kiev', 'yuefei']);
    assert.equal(f.app.querySelector('iframe'), null);
    f.context.location.hash = '#wiki/zhengding';
    await f.windowEvents.get('hashchange')();
    assert.equal(f.context.location.hash, '#wiki');
    assert.equal(f.app.querySelector('iframe'), null);
    f.context.location.hash = '#wiki/kiev';
    await f.windowEvents.get('hashchange')();
    assert.equal(f.app.querySelector('iframe')?.getAttribute('src'), wikiDetail('kiev'));
    assert.equal(f.app.querySelector('.wiki-form'), null);
    projects = [wikiProjects[2]];
    await f.windowEvents.get('focus')();
    assert.equal(f.app.querySelector('iframe'), null);
    assert.equal(f.app.querySelector('#wiki-nav').hidden, false);
    assert.deepEqual(catalogIds(f), ['yuefei']);
    assert.equal(f.context.location.hash, '#wiki');
    projects = [];
    await f.windowEvents.get('focus')();
    assert.equal(f.app.querySelector('#wiki-nav').hidden, true);
    assert.equal(f.context.location.hash, '#overview');
  } else assert.equal(f.app.querySelector('iframe'), null);
}
console.log('Project Wiki catalog, independent merchant assignment, access revocation and safe share links verified.');

// Global developer grant and revoke do not depend on a rental merchant.
for (const [currentRole, nextRole, profile] of [
  ['user', 'developer', 'no active merchant'],
  ['manager', 'developer', 'unrelated selected merchant'],
  ['developer', 'user', 'no active merchant'],
]) {
  const f = fixture('root');
  if (profile === 'unrelated selected merchant') roleMerchantContext(f);
  const user = { id: 11, role: currentRole, merchantId: currentRole === 'manager' ? 7 : null, allowedRoles: ['user', 'manager', 'adminer', 'developer'] };
  f.spec.roleDialog(user);
  const c = controls(f), merchant = merchantField(c.form, '所属商户');
  assert.equal(c.select.children.find(option => option.value === 'developer')?.textContent, '开发者');
  await selectRole(c, nextRole);
  assert.equal(merchant.disabled, true);
  assert.equal(merchant.required, false);
  assert.equal(merchant.parentElement.hidden, true);
  assert.equal(c.submit.disabled, false);
  await c.form.emit('submit');
  assert.equal(f.calls[0].path, '/api/v2/rental/admin/users/11/role');
  assert.equal(f.calls[0].method, 'PUT');
  assert.equal(f.calls[0].headers['X-Merchant-Id'], undefined);
  assert.deepEqual(JSON.parse(f.calls[0].body), { role: nextRole, reason: 'Synthetic role-change test' });
  assert.match(f.spec.userRow({ ...user, role: 'developer', merchantId: null }).textContent, /开发者/);
  for (const actorRole of ['adminer', 'manager', 'developer']) {
    assert.equal(Array.from(f.spec.assignableRoles({ id: 9, role: actorRole }, { ...user, role: 'user' })).includes('developer'), false);
    assert.deepEqual(Array.from(f.spec.assignableRoles({ id: 9, role: actorRole }, { ...user, role: 'developer' })), []);
  }
}

// Returning a developer to rental privileges requires a destination merchant.
for (const role of ['manager', 'adminer']) {
  const f = fixture('root'), { second } = roleMerchantContext(f);
  f.spec.roleDialog({ id: 11, role: 'developer', merchantId: null });
  const c = controls(f), merchant = merchantField(c.form, '所属商户');
  assert.equal(merchant.parentElement.hidden, true);
  merchant.value = '';
  await selectRole(c, role);
  assert.equal(merchant.disabled, false);
  assert.equal(merchant.required, true);
  assert.equal(merchant.parentElement.hidden, false);
  assert.equal(c.submit.disabled, true);
  merchant.value = String(second.id);
  await merchant.emit('change');
  assert.equal(c.checked.checked, false);
  c.checked.checked = true;
  await c.checked.emit('change');
  await c.form.emit('submit');
  assert.equal(f.calls[0].path, '/api/v2/rental/admin/users/11/merchant');
  assert.equal(f.calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(f.calls[0].body), { role, reason: 'Synthetic role-change test', merchantId: second.id });
}

// QR login and session restore use the Wiki-only shell for developer.
for (const entryPoint of ['login', 'session']) {
  const f = fixture('developer');
  const session = { user: { id: 12, role: 'developer', merchantId: null }, managementMerchant: null };
  const routes = ['overview', 'orders', 'devices', 'users', 'merchants', 'venues', 'renters', 'rental-events', 'branding', 'unknown'];
  let allowed = entryPoint === 'login';
  f.context.location.href = 'https://admin.example.test/admin/?merchantId=99#orders';
  f.context.fetch = async (path, opts = {}) => {
    f.calls.push({ path, ...opts });
    const response = json => ({ ok: true, json: async () => json });
    if (path === '/admin/version.json') return response(null);
    if (path.endsWith('/rental/capabilities')) return response({ currentClientProtocol: 2, minClientProtocol: 2 });
    if (path.endsWith('/auth/session')) return response(session);
    assert.equal(path, wikiProjectsPath);
    assert.equal(opts.method, undefined);
    assert.equal(opts.headers['X-Merchant-Id'], undefined);
    return response({ items: allowed ? wikiProjects : [] });
  };
  if (entryPoint === 'login') await f.spec.completeLogin(session, () => true);
  else await f.spec.boot();
  f.spec.useRealPages();
  await f.spec.loadPage();
  assert.equal(f.spec.getPage(), 'wiki');
  assert.equal(f.context.location.hash, '#wiki');
  assert.equal(f.context.location.search, '');
  assert.equal(f.spec.managementMerchantId(), null);
  assert.equal(f.spec.canUseAdmin('developer'), false);
  assert.equal(f.spec.canManageUsers('developer'), false);
  assert.equal(f.spec.canManageVenues('developer'), false);
  assert.equal(f.spec.canManageBranding('developer'), false);
  assert.equal(f.app.querySelector('#merchant-context'), null);
  assert.deepEqual(f.app.querySelectorAll('.nav a').map(link => link.dataset.page), ['wiki']);
  assert.equal(f.app.querySelector('#wiki-nav').hidden, !allowed);
  assert.equal(f.app.querySelector('iframe'), null);
  assert.deepEqual(catalogIds(f), allowed ? ['kiev', 'zhengding', 'yuefei'] : []);
  assert.equal(f.app.querySelector('.wiki-form'), null);
  assert.doesNotMatch(f.app.textContent, /只读分享|创建 24 小时只读链接|商户管理|运营总览/);
  if (!allowed) assert.match(f.app.textContent, /暂无 Wiki 访问权限/);
  for (const route of routes) {
    assert.equal(f.spec.canOpenPage(route), false);
    f.context.location.hash = '#' + route;
    await f.windowEvents.get('hashchange')();
    assert.equal(f.context.location.hash, '#wiki');
    assert.equal(f.spec.getPage(), 'wiki');
  }
  if (allowed) {
    for (const project of wikiProjects) {
      f.context.location.hash = '#wiki/' + project.id;
      await f.windowEvents.get('hashchange')();
      assert.equal(f.app.querySelector('iframe')?.getAttribute('src'), wikiDetail(project.id));
      assert.equal(f.app.querySelector('.wiki-back')?.href, '#wiki');
      assert.equal(f.app.querySelector('.wiki-project-settings'), null);
    }
    f.context.location.hash = '#orders';
    await f.windowEvents.get('hashchange')();
    assert.equal(f.context.location.hash, '#wiki');
    assert.equal(f.app.querySelector('iframe'), null);
  }
  allowed = !allowed;
  await f.windowEvents.get('focus')();
  assert.equal(f.app.querySelector('#wiki-nav').hidden, !allowed);
  assert.equal(f.app.querySelector('iframe'), null);
  assert.deepEqual(catalogIds(f), allowed ? ['kiev', 'zhengding', 'yuefei'] : []);
  if (!allowed) assert.match(f.app.textContent, /暂无 Wiki 访问权限/);
  assert.equal(f.context.location.hash, '#wiki');
  assert.equal(f.spec.getPage(), 'wiki');
  assert.equal(f.calls.some(call => ![
    '/admin/version.json', '/api/v2/rental/capabilities', '/api/v2/rental/admin/auth/session', wikiProjectsPath,
  ].includes(call.path)), false);
}
console.log('Global developer grants, Wiki-only routing, permission refresh and share isolation verified.');
