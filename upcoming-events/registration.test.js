const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, 'registration.js'), 'utf8');

function createPage(serverTime, postResponse) {
  const submit = { disabled: false };
  const status = { dataset: {}, textContent: '' };
  const classes = new Set();
  const countdown = {
    textContent: '',
    classList: {
      remove: (name) => classes.delete(name),
      toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
      contains: (name) => classes.has(name)
    }
  };
  const content = { hidden: true };
  const confirmation = { open: false, showModal() { this.open = true; } };
  let submitHandler;
  let visibilityHandler;
  let tick;
  let elapsed = 0;
  const form = {
    querySelector: () => submit,
    addEventListener: (event, handler) => { if (event === 'submit') submitHandler = handler; },
    reset() {}
  };
  const elements = {
    registrationForm: form,
    registrationStatus: status,
    registrationCountdown: countdown,
    registrationContent: content,
    registrationConfirmation: confirmation
  };
  const context = {
    document: {
      getElementById: (id) => elements[id],
      addEventListener: (event, handler) => { if (event === 'visibilitychange') visibilityHandler = handler; }
    },
    fetch: async (url, options) => {
      if (options.method === 'POST') {
        if (postResponse instanceof Error) throw postResponse;
        return postResponse;
      }
      return {
        ok: true,
        json: async () => ({ deadline: '2027-01-28T15:00:00.000Z', serverTime })
      };
    },
    performance: { now: () => elapsed },
    setInterval: (callback) => { tick = callback; return 1; },
    clearInterval: () => { tick = undefined; },
    FormData: class {
      entries() { return [][Symbol.iterator](); }
    },
    console
  };
  vm.runInNewContext(script, context);
  return {
    content,
    countdown,
    status,
    confirmation,
    advance(milliseconds) { elapsed += milliseconds; if (tick) tick(); },
    returnToPage(time) { serverTime = time; visibilityHandler(); },
    submit() { return submitHandler({ preventDefault() {} }); }
  };
}

test('marks the countdown urgent at 10 days remaining', async () => {
  const page = createPage('2027-01-18T14:59:59.999Z');
  await new Promise(setImmediate);
  assert.equal(page.countdown.classList.contains('is-urgent'), false);
  page.advance(1);
  assert.equal(page.countdown.classList.contains('is-urgent'), true);
});

test('shows a countdown and closes the form at the deadline', async () => {
  const page = createPage('2027-01-28T14:59:58.000Z');
  await new Promise(setImmediate);
  assert.equal(page.content.hidden, false);
  assert.equal(page.countdown.textContent, 'Registration closes in: 0 days, 0 hours, 0 minutes, 2 seconds.');
  page.advance(1000);
  assert.equal(page.countdown.textContent, 'Registration closes in: 0 days, 0 hours, 0 minutes, 1 second.');
  page.advance(1000);
  assert.equal(page.content.hidden, true);
  assert.match(page.countdown.textContent, /Registration is closed/);
  assert.equal(page.countdown.classList.contains('is-urgent'), false);
});

test('shows the closed message to visitors arriving after the deadline', async () => {
  const page = createPage('2027-01-28T15:00:00.000Z');
  await new Promise(setImmediate);
  assert.equal(page.content.hidden, true);
  assert.match(page.countdown.textContent, /Registration is closed/);
});

test('rechecks the deadline when returning to the page', async () => {
  const page = createPage('2027-01-28T14:59:58.000Z');
  await new Promise(setImmediate);
  assert.equal(page.content.hidden, false);
  page.returnToPage('2027-01-28T15:00:00.000Z');
  assert.equal(page.content.hidden, true);
  await new Promise(setImmediate);
  assert.match(page.countdown.textContent, /Registration is closed/);
});

test('shows the closed message when the server rejects a late submission', async () => {
  const page = createPage('2027-01-28T14:59:59.000Z', {
    ok: false,
    status: 410,
    json: async () => ({ error: 'Registration is closed.' })
  });
  await new Promise(setImmediate);
  await page.submit();
  assert.equal(page.content.hidden, true);
  assert.match(page.countdown.textContent, /Registration is closed/);
  assert.equal(page.status.textContent, 'Registration is closed.');
  assert.equal(page.confirmation.open, false);
});

test('shows a success popup only after a confirmed registration', async () => {
  const page = createPage('2027-01-28T14:59:59.000Z', {
    ok: true,
    status: 201,
    json: async () => ({ message: 'Registration received.' })
  });
  await new Promise(setImmediate);
  assert.equal(page.confirmation.open, false);
  await page.submit();
  assert.equal(page.confirmation.open, true);
  assert.equal(page.status.dataset.state, 'success');
});

test('does not show a success popup when registration is not confirmed', async () => {
  for (const response of [
    { ok: false, status: 502, json: async () => ({ error: 'Could not save registration.' }) },
    { ok: true, status: 200, json: async () => ({}) },
    new Error('Network error')
  ]) {
    const page = createPage('2027-01-28T14:59:59.000Z', response);
    await new Promise(setImmediate);
    await page.submit();
    assert.equal(page.confirmation.open, false);
    assert.equal(page.status.dataset.state, 'error');
  }
});
