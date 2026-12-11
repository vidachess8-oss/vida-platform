const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { test } = require('node:test');
const register = require('./register');

const ENVIRONMENT_KEYS = [
  'GOOGLE_SHEETS_SPREADSHEET_ID',
  'GOOGLE_SHEETS_CLIENT_EMAIL',
  'GOOGLE_SHEETS_PRIVATE_KEY'
];

const validRegistration = {
  playerName: '  Test Player  ',
  gender: 'Female',
  dateOfBirth: '1995-01-10',
  fideId: '0',
  category: 'Open section',
  phoneNumber: '+254 712 345 678',
  mpesaCode: 'abc12345'
};

function createRequest(method, body, origin = 'https://vida.test') {
  return {
    method,
    body,
    headers: {
      host: 'vida.test',
      origin,
      'x-forwarded-proto': 'https'
    }
  };
}

function createResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    }
  };
}

async function invoke(request) {
  const response = createResponse();
  await register(request, response);
  return response;
}

function restoreEnvironment(t) {
  const previous = Object.fromEntries(ENVIRONMENT_KEYS.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of ENVIRONMENT_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
}

test('rejects unsupported methods and cross-origin submissions', async () => {
  const methodResponse = await invoke(createRequest('GET'));
  assert.equal(methodResponse.statusCode, 405);
  assert.equal(methodResponse.headers.Allow, 'POST');

  const originResponse = await invoke(createRequest('POST', validRegistration, 'https://other.test'));
  assert.equal(originResponse.statusCode, 403);
});

test('rejects invalid registration fields', async () => {
  const response = await invoke(createRequest('POST', {
    ...validRegistration,
    dateOfBirth: '2099-01-01'
  }));
  assert.equal(response.statusCode, 400);
  assert.equal(response.body.error, 'Enter a valid date of birth.');
});

test('reports missing Google Sheets configuration', async (t) => {
  restoreEnvironment(t);
  for (const key of ENVIRONMENT_KEYS) delete process.env[key];

  const response = await invoke(createRequest('POST', validRegistration));
  assert.equal(response.statusCode, 503);
});

test('appends a validated registration to Sheet1', async (t) => {
  restoreEnvironment(t);
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });

  const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.GOOGLE_SHEETS_SPREADSHEET_ID = 'test-spreadsheet';
  process.env.GOOGLE_SHEETS_CLIENT_EMAIL = 'registrations@example.test';
  process.env.GOOGLE_SHEETS_PRIVATE_KEY = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' });

  let sheetRequest;
  global.fetch = async (url, options) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return { ok: true, json: async () => ({ access_token: 'test-access-token' }) };
    }
    sheetRequest = { url: String(url), options };
    return { ok: true };
  };

  const response = await invoke(createRequest('POST', validRegistration));
  assert.equal(response.statusCode, 201);
  assert.match(sheetRequest.url, /Sheet1!A%3AH:append/);
  assert.equal(sheetRequest.options.headers.Authorization, 'Bearer test-access-token');

  const [timestamp, playerName, gender, dateOfBirth, fideId, category, phoneNumber, mpesaCode] =
    JSON.parse(sheetRequest.options.body).values[0];
  assert.ok(Number.isFinite(Date.parse(timestamp)));
  assert.deepEqual(
    [playerName, gender, dateOfBirth, fideId, category, phoneNumber, mpesaCode],
    ['Test Player', 'Female', '1995-01-10', '0', 'Open section', '+254 712 345 678', 'ABC12345']
  );
});
