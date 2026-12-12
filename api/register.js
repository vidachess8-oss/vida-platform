const crypto = require('node:crypto');

const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API_URL = 'https://sheets.googleapis.com/v4/spreadsheets';
const REGISTRATION_DEADLINE = Date.parse('2027-01-28T18:00:00+03:00');
const REGISTRATION_PAUSED = true;
const CATEGORIES = new Set([
  'Open section',
  'Ladies section',
  'Cadet Section (U8, U10, U12)',
  'Youth Section (U14, U16, U18)'
]);

function respond(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(body);
}

function readRegistration(body) {
  let data = body;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return { error: 'Please check the form and try again.' };
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: 'Please check the form and try again.' };
  }
  if (data.clubSchool !== undefined && typeof data.clubSchool !== 'string') {
    return { error: 'Enter a valid club or school.' };
  }

  const registration = {
    playerName: typeof data.playerName === 'string' ? data.playerName.trim() : '',
    gender: typeof data.gender === 'string' ? data.gender : '',
    dateOfBirth: typeof data.dateOfBirth === 'string' ? data.dateOfBirth : '',
    fideId: typeof data.fideId === 'string' ? data.fideId.trim() : '',
    clubSchool: typeof data.clubSchool === 'string' ? data.clubSchool.trim() : '',
    category: typeof data.category === 'string' ? data.category : '',
    phoneNumber: typeof data.phoneNumber === 'string' ? data.phoneNumber.trim() : '',
    mpesaCode: typeof data.mpesaCode === 'string' ? data.mpesaCode.trim() : ''
  };

  if (registration.playerName.length < 2 || registration.playerName.length > 120) {
    return { error: 'Enter the player name (2 to 120 characters).' };
  }
  if (!['Male', 'Female'].includes(registration.gender)) {
    return { error: 'Choose a valid gender.' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(registration.dateOfBirth)) {
    return { error: 'Enter a valid date of birth.' };
  }
  const birthDate = new Date(`${registration.dateOfBirth}T00:00:00.000Z`);
  if (
    Number.isNaN(birthDate.valueOf()) ||
    birthDate.toISOString().slice(0, 10) !== registration.dateOfBirth ||
    birthDate > new Date()
  ) {
    return { error: 'Enter a valid date of birth.' };
  }
  if (!/^(?:0|\d{4,15})$/.test(registration.fideId)) {
    return { error: 'Enter a numeric FIDE ID, or 0 if you do not have one.' };
  }
  if (!registration.clubSchool || registration.clubSchool.length > 120) {
    return { error: 'Enter a club or school name up to 120 characters.' };
  }
  if (!CATEGORIES.has(registration.category)) {
    return { error: 'Choose a valid tournament category.' };
  }
  if (
    !/^[0-9+() -]{7,20}$/.test(registration.phoneNumber) ||
    registration.phoneNumber.replace(/\D/g, '').length < 7
  ) {
    return { error: 'Enter a valid phone number.' };
  }
  if (!registration.mpesaCode) {
    return { error: 'Enter your M-Pesa transaction code or message.' };
  }

  return { registration };
}

function base64Url(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function readPrivateKey(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('"')) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('Google Sheets private key configuration is invalid JSON.');
    }
    const key = typeof parsed === 'string' ? parsed : parsed && parsed.private_key;
    if (typeof key !== 'string' || !key.trim()) {
      throw new Error('Google Sheets credentials contain no private key.');
    }
    return key.replace(/\\n/g, '\n');
  }
  return trimmed.replace(/\\n/g, '\n');
}

async function getGoogleAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(JSON.stringify({
    iss: process.env.GOOGLE_SHEETS_CLIENT_EMAIL,
    scope: SHEETS_SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600
  }));
  const unsignedToken = `${header}.${payload}`;
  const privateKey = readPrivateKey(process.env.GOOGLE_SHEETS_PRIVATE_KEY);
  const signature = crypto.createSign('RSA-SHA256').update(unsignedToken).sign(privateKey);
  const assertion = `${unsignedToken}.${base64Url(signature)}`;
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });

  if (!response.ok) {
    throw new Error(`Google Sheets authorization failed (${response.status}).`);
  }
  const result = await response.json();
  if (typeof result.access_token !== 'string') {
    throw new Error('Google Sheets authorization returned no access token.');
  }
  return result.access_token;
}

module.exports = async function register(req, res) {
  if (REGISTRATION_PAUSED && (req.method === 'GET' || req.method === 'POST')) {
    return respond(res, 503, { error: 'Registration is temporarily paused for an update. Please try again shortly.' });
  }
  if (req.method === 'GET') {
    return respond(res, 200, {
      deadline: new Date(REGISTRATION_DEADLINE).toISOString(),
      serverTime: new Date().toISOString()
    });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return respond(res, 405, { error: 'Method not allowed.' });
  }

  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const protocol = (req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  if (!host || req.headers.origin !== `${protocol}://${host}`) {
    return respond(res, 403, { error: 'Submit registrations from the Vida Chess website.' });
  }

  if (Date.now() >= REGISTRATION_DEADLINE) {
    return respond(res, 410, { error: 'Registration is closed. The deadline was 28 January 2027 at 6:00 p.m. Kenya time.' });
  }

  const { registration, error } = readRegistration(req.body);
  if (error) {
    return respond(res, 400, { error });
  }

  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  const clientEmail = process.env.GOOGLE_SHEETS_CLIENT_EMAIL;
  const privateKey = process.env.GOOGLE_SHEETS_PRIVATE_KEY;
  if (!spreadsheetId || !clientEmail || !privateKey) {
    return respond(res, 503, { error: 'Registration is temporarily unavailable. Please contact the event organizers.' });
  }

  try {
    const accessToken = await getGoogleAccessToken();
    const spreadsheetUrl = `${SHEETS_API_URL}/${encodeURIComponent(spreadsheetId)}`;
    const headersResponse = await fetch(
      `${spreadsheetUrl}/values/${encodeURIComponent('Sheet1!E1:I1')}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!headersResponse.ok) {
      throw new Error(`Google Sheets could not read registration headings (${headersResponse.status}).`);
    }
    const headerData = await headersResponse.json();
    const headers = headerData.values && headerData.values[0];
    const columnValues = new Map([
      ['fide id', registration.fideId],
      ['category', registration.category],
      ['phone number', registration.phoneNumber],
      ['m-pesa code', registration.mpesaCode],
      ['chess club/school', registration.clubSchool]
    ]);
    if (!Array.isArray(headers) || headers.length !== columnValues.size ||
        headers.some((header) => typeof header !== 'string') ||
        new Set(headers.map((header) => header.trim().toLowerCase())).size !== columnValues.size ||
        headers.some((header) => !columnValues.has(header.trim().toLowerCase()))) {
      throw new Error('Google Sheets registration headings do not match the expected columns.');
    }
    const range = encodeURIComponent('Sheet1!A:I');
    const response = await fetch(
      `${spreadsheetUrl}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          majorDimension: 'ROWS',
          values: [[
            new Date().toISOString(),
            registration.playerName,
            registration.gender,
            registration.dateOfBirth,
            ...headers.map((header) => columnValues.get(header.trim().toLowerCase()))
          ]]
        })
      }
    );

    if (!response.ok) {
      throw new Error(`Google Sheets could not save the registration (${response.status}).`);
    }
  } catch (error) {
    console.error('Registration submission failed:', error.message);
    return respond(res, 502, { error: 'We could not save your registration. Please try again later.' });
  }

  return respond(res, 201, { message: 'Registration received.' });
};
