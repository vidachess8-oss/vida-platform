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
  clubSchool: '  Test Chess Club  ',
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

function setRegistrationTime(t, time = '2026-12-12T10:00:00Z') {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(time) });
}

test('rejects unsupported methods and cross-origin submissions', async () => {
  const methodResponse = await invoke(createRequest('PUT'));
  assert.equal(methodResponse.statusCode, 405);
  assert.equal(methodResponse.headers.Allow, 'GET, POST');

  const originResponse = await invoke(createRequest('POST', validRegistration, 'https://other.test'));
  assert.equal(originResponse.statusCode, 403);
});

test('rejects invalid registration fields', async (t) => {
  setRegistrationTime(t);
  const response = await invoke(createRequest('POST', {
    ...validRegistration,
    dateOfBirth: '2099-01-01'
  }));
  assert.equal(response.statusCode, 400);
  assert.equal(response.body.error, 'Enter a valid date of birth.');

  const invalidClubResponse = await invoke(createRequest('POST', {
    ...validRegistration,
    clubSchool: 'C'.repeat(121)
  }));
  assert.equal(invalidClubResponse.statusCode, 400);
  assert.equal(invalidClubResponse.body.error, 'Enter a club or school name up to 120 characters.');

  for (const clubSchool of [undefined, '', '  \n  ']) {
    const emptyClubResponse = await invoke(createRequest('POST', { ...validRegistration, clubSchool }));
    assert.equal(emptyClubResponse.statusCode, 400);
    assert.equal(emptyClubResponse.body.error, 'Enter a club or school name up to 120 characters.');
  }

  const emptyMpesaResponse = await invoke(createRequest('POST', {
    ...validRegistration,
    mpesaCode: ' \n '
  }));
  assert.equal(emptyMpesaResponse.statusCode, 400);
  assert.equal(emptyMpesaResponse.body.error, 'Enter your M-Pesa transaction code or message.');
});

test('reports missing Google Sheets configuration', async (t) => {
  setRegistrationTime(t);
  restoreEnvironment(t);
  for (const key of ENVIRONMENT_KEYS) delete process.env[key];

  const response = await invoke(createRequest('POST', validRegistration));
  assert.equal(response.statusCode, 503);
});

test('appends a validated registration to Sheet1', async (t) => {
  setRegistrationTime(t, '2027-01-28T14:59:59.999Z');
  restoreEnvironment(t);
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });

  const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.GOOGLE_SHEETS_SPREADSHEET_ID = 'test-spreadsheet';
  process.env.GOOGLE_SHEETS_CLIENT_EMAIL = 'registrations@example.test';
  process.env.GOOGLE_SHEETS_PRIVATE_KEY = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' });

  const sheetRequests = [];
  let sheetAvailable = true;
  let headings = ['chess club/school', 'FIDE ID', 'Category', 'Phone Number', 'M-Pesa Code'];
  global.fetch = async (url, options) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return { ok: true, json: async () => ({ access_token: 'test-access-token' }) };
    }
    if (String(url).includes('Sheet1!E1%3AI1')) {
      return { ok: true, json: async () => ({ values: [headings] }) };
    }
    sheetRequests.push({ url: String(url), options });
    return { ok: sheetAvailable, status: sheetAvailable ? 200 : 503 };
  };

  const response = await invoke(createRequest('POST', validRegistration));
  assert.equal(response.statusCode, 201);
  const sheetRequest = sheetRequests[0];
  assert.match(sheetRequest.url, /Sheet1!A%3AI:append/);
  assert.equal(sheetRequest.options.headers.Authorization, 'Bearer test-access-token');

  const [timestamp, playerName, gender, dateOfBirth, clubSchool, fideId, category, phoneNumber, mpesaCode] =
    JSON.parse(sheetRequest.options.body).values[0];
  assert.ok(Number.isFinite(Date.parse(timestamp)));
  assert.deepEqual(
    [playerName, gender, dateOfBirth, clubSchool, fideId, category, phoneNumber, mpesaCode],
    ['Test Player', 'Female', '1995-01-10', 'Test Chess Club', '0', 'Open section', '+254 712 345 678', 'abc12345']
  );

  const message = 'Payment received: ab123 (KSh 1,500).\nThank you.';
  const messageResponse = await invoke(createRequest('POST', {
    ...validRegistration,
    mpesaCode: `  ${message}  `
  }));
  assert.equal(messageResponse.statusCode, 201);
  assert.equal(JSON.parse(sheetRequests[1].options.body).values[0][8], message);

  const numericResponse = await invoke(createRequest('POST', { ...validRegistration, mpesaCode: '7' }));
  assert.equal(numericResponse.statusCode, 201);
  assert.equal(JSON.parse(sheetRequests[2].options.body).values[0][8], '7');

  headings = ['FIDE ID', 'Category', 'Phone Number', 'chess club/school', 'M-Pesa Code'];
  const reorderedResponse = await invoke(createRequest('POST', validRegistration));
  assert.equal(reorderedResponse.statusCode, 201);
  assert.deepEqual(JSON.parse(sheetRequests[3].options.body).values[0].slice(4),
    ['0', 'Open section', '+254 712 345 678', 'Test Chess Club', 'abc12345']);

  headings = ['FIDE ID', 'Category', 'Phone Number', 'M-Pesa Code', 'unknown heading'];
  const invalidHeadingsResponse = await invoke(createRequest('POST', validRegistration));
  assert.equal(invalidHeadingsResponse.statusCode, 502);
  assert.equal(sheetRequests.length, 4);

  headings = ['chess club/school', 'FIDE ID', 'Category', 'Phone Number', 'M-Pesa Code'];
  sheetAvailable = false;
  const failedResponse = await invoke(createRequest('POST', validRegistration));
  assert.equal(failedResponse.statusCode, 502);

  t.mock.timers.tick(1);
  const closedResponse = await invoke(createRequest('POST', validRegistration));
  assert.equal(closedResponse.statusCode, 410);
  assert.match(closedResponse.body.error, /Registration is closed/);
  assert.equal(sheetRequests.length, 5);
});

test('accepts a complete Google service account JSON as the private key configuration', async (t) => {
  setRegistrationTime(t);
  restoreEnvironment(t);
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });

  const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKey = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' });
  process.env.GOOGLE_SHEETS_SPREADSHEET_ID = 'test-spreadsheet';
  process.env.GOOGLE_SHEETS_CLIENT_EMAIL = 'registrations@example.test';
  process.env.GOOGLE_SHEETS_PRIVATE_KEY = JSON.stringify({ private_key: privateKey });

  global.fetch = async (url) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return { ok: true, json: async () => ({ access_token: 'test-access-token' }) };
    }
    if (String(url).includes('Sheet1!E1%3AI1')) {
      return {
        ok: true,
        json: async () => ({ values: [['FIDE ID', 'Category', 'Phone Number', 'M-Pesa Code', 'chess club/school']] })
      };
    }
    return { ok: true };
  };

  const response = await invoke(createRequest('POST', validRegistration));
  assert.equal(response.statusCode, 201);
});

test('returns the deadline and server time without caching', async (t) => {
  setRegistrationTime(t, '2027-01-28T14:59:59.999Z');
  const response = await invoke(createRequest('GET'));
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.deepEqual(response.body, {
    deadline: '2027-01-28T15:00:00.000Z',
    serverTime: '2027-01-28T14:59:59.999Z'
  });
});
