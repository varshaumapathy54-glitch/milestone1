/* Pocket Ledger – vanilla JavaScript (ES6+)
   Structure: constants → state → helpers → validation → rendering → actions → API → init */
'use strict';

/* ---------- Constants ---------- */
const STORAGE_KEY = 'pocketLedger.transactions';
const SETTINGS_KEY = 'pocketLedger.settings';
const THEME_KEY = 'pocketLedger.theme';

const CATEGORIES = {
  expense: ['Food', 'Transport', 'Books & Study', 'Rent', 'Entertainment', 'Shopping', 'Health', 'Other'],
  income: ['Allowance', 'Part-time job', 'Scholarship', 'Gift', 'Other']
};
const ALL_CATEGORIES = [...new Set([...CATEGORIES.expense, ...CATEGORIES.income])];
const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'JPY', 'SGD', 'AED'];

/* ---------- State ---------- */
const state = {
  transactions: load(STORAGE_KEY, []),
  settings: { base: 'INR', target: '', ...load(SETTINGS_KEY, {}) },
  filters: { type: 'all', category: 'all' },
  editingId: null,
  rate: null // { target, value } once fetched
};

/* ---------- DOM references ---------- */
const $ = (id) => document.getElementById(id);
const form = $('transaction-form');
const fields = {
  description: $('description'),
  amount: $('amount'),
  date: $('date'),
  category: $('category')
};

/* ---------- Storage helpers ---------- */
function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback; // corrupted or blocked storage
  }
}

function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

const persist = () => save(STORAGE_KEY, state.transactions);

/* ---------- Small utilities ---------- */
const todayISO = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); // local date, not UTC
  return d.toISOString().slice(0, 10);
};

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

const formatMoney = (amount, currency = state.settings.base) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);

const formatDate = (iso) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** Tiny element builder so user text is always inserted safely with textContent. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([k, v]) => {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  });
  node.append(...children);
  return node;
}

const getType = () => form.elements.type.value;

/* ---------- Calculations (pure functions) ---------- */
const sumByType = (list, type) =>
  list.filter((t) => t.type === type).reduce((sum, t) => sum + t.amount, 0);

function totals(list) {
  const income = sumByType(list, 'income');
  const expense = sumByType(list, 'expense');
  return { income, expense, balance: income - expense };
}

function expensesByCategory(list) {
  const map = list
    .filter((t) => t.type === 'expense')
    .reduce((acc, t) => ({ ...acc, [t.category]: (acc[t.category] || 0) + t.amount }), {});
  return Object.entries(map).sort((a, b) => b[1] - a[1]);
}

function visibleTransactions() {
  const { type, category } = state.filters;
  return state.transactions
    .filter((t) => (type === 'all' || t.type === type) && (category === 'all' || t.category === category))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

/* ---------- Validation ---------- */
function validate({ description, amount, date, category }) {
  const errors = {};
  if (!description.trim()) errors.description = 'Please enter a description.';
  else if (description.trim().length < 2) errors.description = 'Description must be at least 2 characters.';

  if (amount.trim() === '') errors.amount = 'Please enter an amount.';
  else if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) errors.amount = 'Amount must be a number greater than 0.';
  else if (Number(amount) > 1e9) errors.amount = 'Amount is too large.';

  if (!date) errors.date = 'Please choose a date.';
  if (!category) errors.category = 'Please choose a category.';
  return errors;
}

function showErrors(errors) {
  Object.keys(fields).forEach((name) => {
    const message = errors[name] || '';
    $(`${name}-error`).textContent = message;
    fields[name].setAttribute('aria-invalid', message ? 'true' : 'false');
  });
}

/* ---------- Rendering ---------- */
function fillSelect(select, options, placeholder, keepValue) {
  const previous = keepValue ? select.value : '';
  select.replaceChildren(...(placeholder ? [el('option', { value: placeholder.value, text: placeholder.label })] : []),
    ...options.map((o) => el('option', { value: o, text: o })));
  if (previous && options.includes(previous)) select.value = previous;
}

function renderCategoryOptions() {
  fillSelect(fields.category, CATEGORIES[getType()], { value: '', label: 'Choose a category' }, true);
}

function renderSummary() {
  const { income, expense, balance } = totals(state.transactions);
  $('total-income').textContent = formatMoney(income);
  $('total-expense').textContent = formatMoney(expense);
  const balanceEl = $('balance');
  balanceEl.textContent = formatMoney(balance);
  balanceEl.classList.toggle('negative', balance < 0);
  renderConvertedBalance(balance);
}

function renderConvertedBalance(balance) {
  const node = $('balance-converted');
  const showIt = state.rate && state.rate.target === state.settings.target && state.settings.target !== state.settings.base;
  node.hidden = !showIt;
  if (showIt) node.textContent = `≈ ${formatMoney(balance * state.rate.value, state.rate.target)}`;
}

function renderBreakdown() {
  const rows = expensesByCategory(state.transactions);
  const max = rows.length ? rows[0][1] : 0;
  const totalSpent = rows.reduce((s, [, v]) => s + v, 0);

  $('breakdown').replaceChildren(...rows.map(([name, value]) =>
    el('li', {},
      el('div', { className: 'bar-head' },
        el('span', { text: name }),
        el('span', { text: `${formatMoney(value)} (${Math.round((value / totalSpent) * 100)}%)` })),
      el('div', { className: 'bar-track', 'aria-hidden': 'true' },
        el('div', { className: 'bar-fill', style: `width:${(value / max) * 100}%` })))));
  $('breakdown-empty').hidden = rows.length > 0;
}

function renderFilterOptions() {
  fillSelect($('filter-category'), ALL_CATEGORIES, { value: 'all', label: 'All categories' }, true);
}

function renderList() {
  const items = visibleTransactions();
  const hasAny = state.transactions.length > 0;

  $('tx-list').replaceChildren(...items.map(buildTransactionRow));
  $('empty-state').hidden = items.length > 0;
  $('export-btn').disabled = !hasAny;

  // Friendly message differs for "nothing yet" vs "nothing matches the filter"
  $('empty-title').textContent = hasAny ? 'Nothing matches these filters' : 'No transactions yet';
  $('empty-text').textContent = hasAny
    ? 'Try choosing a different type or category.'
    : 'Add your first income or expense and it will show up here.';
}

function buildTransactionRow(t) {
  const sign = t.type === 'income' ? '+' : '−';
  return el('li', { className: `tx ${t.type}${t.id === state.editingId ? ' editing' : ''}` },
    el('div', {},
      el('p', { className: 'tx-title', text: t.description }),
      el('p', { className: 'tx-meta', text: `${t.category} · ${formatDate(t.date)}` })),
    el('p', { className: 'tx-amount', text: `${sign}${formatMoney(t.amount)}` }),
    el('div', { className: 'tx-actions' },
      el('button', { type: 'button', className: 'btn btn-ghost', 'aria-label': `Edit ${t.description}`, text: 'Edit', onclick: () => startEdit(t.id) }),
      el('button', { type: 'button', className: 'btn btn-ghost btn-danger', 'aria-label': `Delete ${t.description}`, text: 'Delete', onclick: () => deleteTransaction(t.id) })));
}

/** One call refreshes everything that depends on the data. */
function renderAll() {
  renderSummary();
  renderBreakdown();
  renderList();
}

/* ---------- Actions ---------- */
function readForm() {
  return {
    description: fields.description.value,
    amount: fields.amount.value,
    date: fields.date.value,
    category: fields.category.value
  };
}

function handleSubmit(event) {
  event.preventDefault();
  const raw = readForm();
  const errors = validate(raw);
  showErrors(errors);
  if (Object.keys(errors).length) {
    const firstBad = Object.keys(errors)[0];
    fields[firstBad].focus();
    return;
  }

  const data = {
    description: raw.description.trim(),
    amount: Math.round(Number(raw.amount) * 100) / 100,
    type: getType(),
    category: raw.category,
    date: raw.date
  };

  if (state.editingId) {
    state.transactions = state.transactions.map((t) => (t.id === state.editingId ? { ...t, ...data } : t));
  } else {
    state.transactions = [...state.transactions, { id: newId(), createdAt: Date.now(), ...data }];
  }

  persist();
  resetForm();
  renderAll();
}

function deleteTransaction(id) {
  state.transactions = state.transactions.filter((t) => t.id !== id);
  if (state.editingId === id) resetForm();
  persist();
  renderAll();
}

function startEdit(id) {
  const t = state.transactions.find((x) => x.id === id);
  if (!t) return;
  state.editingId = id;
  form.elements.type.value = t.type;
  renderCategoryOptions();
  fields.description.value = t.description;
  fields.amount.value = t.amount;
  fields.date.value = t.date;
  fields.category.value = t.category;
  showErrors({});
  setEditMode(true);
  renderList();
  fields.description.focus();
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function setEditMode(editing) {
  $('form-title').textContent = editing ? 'Edit transaction' : 'Add a transaction';
  $('submit-btn').textContent = editing ? 'Save changes' : 'Add transaction';
  $('cancel-edit-btn').hidden = !editing;
}

function resetForm() {
  state.editingId = null;
  form.reset();
  fields.date.value = todayISO();
  renderCategoryOptions();
  showErrors({});
  setEditMode(false);
  renderList();
}

/* ---------- CSV export (bonus) ---------- */
function csvCell(value) {
  let text = String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`; // stop spreadsheet formula injection
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCSV() {
  const header = ['Date', 'Description', 'Type', 'Category', 'Amount'];
  const rows = [...state.transactions]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((t) => [t.date, t.description, t.type, t.category, t.amount.toFixed(2)]);
  const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');

  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
  const link = el('a', { href: url, download: `pocket-ledger-${todayISO()}.csv` });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/* ---------- Currency API (bonus, fetch + async/await) ---------- */
async function updateRate() {
  const { base, target } = state.settings;
  const status = $('rate-status');
  state.rate = null;

  if (!target || target === base) {
    status.textContent = 'Pick a second currency to see your balance converted.';
    renderSummary();
    return;
  }

  status.textContent = 'Fetching the latest rate…';
  try {
    const response = await fetch(`https://api.frankfurter.app/latest?from=${base}&to=${target}`);
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    const value = data.rates?.[target];
    if (typeof value !== 'number') throw new Error('Rate missing in response');

    // Ignore the answer if the user changed currencies while we were waiting
    if (base !== state.settings.base || target !== state.settings.target) return;
    state.rate = { target, value };
    status.textContent = `1 ${base} = ${value.toFixed(4)} ${target} (${data.date})`;
  } catch (error) {
    status.textContent = 'Could not load the exchange rate. Check your connection and try again.';
  }
  renderSummary();
}

/* ---------- Theme (bonus) ---------- */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  $('theme-toggle').setAttribute('aria-pressed', String(dark));
  $('theme-toggle-label').textContent = dark ? 'Light mode' : 'Dark mode';
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
}

/* ---------- Init ---------- */
function init() {
  // Currency selectors
  fillSelect($('base-currency'), CURRENCIES);
  fillSelect($('target-currency'), CURRENCIES, { value: '', label: 'None' });
  $('base-currency').value = state.settings.base;
  $('target-currency').value = state.settings.target;

  // Form defaults
  fields.date.value = todayISO();
  renderCategoryOptions();
  renderFilterOptions();
  applyTheme(document.documentElement.dataset.theme);

  // Events
  form.addEventListener('submit', handleSubmit);
  form.querySelectorAll('input[name="type"]').forEach((r) => r.addEventListener('change', renderCategoryOptions));
  $('cancel-edit-btn').addEventListener('click', resetForm);
  $('theme-toggle').addEventListener('click', toggleTheme);
  $('export-btn').addEventListener('click', exportCSV);

  // Clear an error as soon as the user starts fixing that field
  Object.entries(fields).forEach(([name, input]) =>
    input.addEventListener('input', () => { $(`${name}-error`).textContent = ''; input.setAttribute('aria-invalid', 'false'); }));

  $('filter-type').addEventListener('change', (e) => { state.filters.type = e.target.value; renderList(); });
  $('filter-category').addEventListener('change', (e) => { state.filters.category = e.target.value; renderList(); });

  $('base-currency').addEventListener('change', (e) => {
    state.settings.base = e.target.value;
    save(SETTINGS_KEY, state.settings);
    renderAll();
    updateRate();
  });
  $('target-currency').addEventListener('change', (e) => {
    state.settings.target = e.target.value;
    save(SETTINGS_KEY, state.settings);
    updateRate();
  });

  renderAll();
  updateRate();
}

init();