import http from 'k6/http';
import { check } from 'k6';

// Mixed workload for the GCP autoscaler test.
//   redirects:   GET /{code} -> gateway -> sidecar -> links (and Neon)
//   auth_logins: POST /api/auth/login -> gateway -> sidecar -> auth (Argon2id + Neon)
// Both scenarios also load the gateway and gateway sidecar path.
//
// Required env: BASE_URL, CODE. For auth_logins: EMAIL, PASSWORD.
// Optional sizing: REDIRECT_TO, LOGIN_TO, RAMP_UP, HOLD, RAMP_DOWN,
// PEAK_TO, PEAK_RAMP, PEAK_HOLD (optional second redirect plateau),
// STEPS (comma-separated target:hold pairs after the hold, e.g. 3000:60s,3600:60s),
// START_REDIRECTS, START_LOGINS, PRE_VUS_REDIRECTS, MAX_VUS_REDIRECTS,
// PRE_VUS_LOGINS, MAX_VUS_LOGINS.
// Set REDIRECT_TO=0 or LOGIN_TO=0 to disable that scenario.

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/+$/, '');
const CODE = __ENV.CODE || '';
const EMAIL = __ENV.EMAIL || '';
const PASSWORD = __ENV.PASSWORD || '';

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

if (!BASE_URL) throw new Error('BASE_URL is required');
const REDIRECT_TO = Number.isFinite(Number(__ENV.REDIRECT_TO)) ? Number(__ENV.REDIRECT_TO) : 600;
const LOGIN_TO = Number.isFinite(Number(__ENV.LOGIN_TO)) ? Number(__ENV.LOGIN_TO) : 20;
const START_REDIRECTS = positiveNumber(__ENV.START_REDIRECTS, 30);
const START_LOGINS = positiveNumber(__ENV.START_LOGINS, 1);
const RAMP_UP = __ENV.RAMP_UP || '45s';
const HOLD = __ENV.HOLD || '120s';
const RAMP_DOWN = __ENV.RAMP_DOWN || '20s';
const PEAK_TO = positiveNumber(__ENV.PEAK_TO, 0);
const PEAK_RAMP = __ENV.PEAK_RAMP || '30s';
const PEAK_HOLD = __ENV.PEAK_HOLD || '120s';
const STEPS = (__ENV.STEPS || '')
  .split(',')
  .map((part) => {
    const [targetText, hold] = part.trim().split(':');
    const target = Number(targetText);
    return target > 0 && hold ? { target, hold } : null;
  })
  .filter(Boolean);
const PRE_VUS_REDIRECTS = positiveNumber(__ENV.PRE_VUS_REDIRECTS, 100);
const MAX_VUS_REDIRECTS = positiveNumber(__ENV.MAX_VUS_REDIRECTS, 600);
const PRE_VUS_LOGINS = positiveNumber(__ENV.PRE_VUS_LOGINS, 20);
const MAX_VUS_LOGINS = positiveNumber(__ENV.MAX_VUS_LOGINS, 150);
const TARGET_URL = __ENV.TARGET_URL || 'https://example.com/';

if (REDIRECT_TO > 0 && !CODE) throw new Error('CODE is required for redirects');
if (LOGIN_TO > 0 && (!EMAIL || !PASSWORD)) throw new Error('EMAIL and PASSWORD are required for auth_logins');

// Redirects are 302; successful logins are 200. Anything else counts as a failed request.
http.setResponseCallback(http.expectedStatuses(200, 302));

const scenarios = {};
if (REDIRECT_TO > 0) {
  const redirectStages = [
    { target: REDIRECT_TO, duration: RAMP_UP },
    { target: REDIRECT_TO, duration: HOLD },
  ];
  if (PEAK_TO > REDIRECT_TO) {
    redirectStages.push(
      { target: PEAK_TO, duration: PEAK_RAMP },
      { target: PEAK_TO, duration: PEAK_HOLD },
    );
  }
  for (const step of STEPS) {
    redirectStages.push({ target: step.target, duration: '15s' });
    redirectStages.push({ target: step.target, duration: step.hold });
  }
  redirectStages.push({ target: START_REDIRECTS, duration: RAMP_DOWN });
  scenarios.redirects = {
    executor: 'ramping-arrival-rate',
    exec: 'redirects',
    startRate: START_REDIRECTS,
    timeUnit: '1s',
    preAllocatedVUs: PRE_VUS_REDIRECTS,
    maxVUs: MAX_VUS_REDIRECTS,
    stages: redirectStages,
  };
}
if (LOGIN_TO > 0) {
  scenarios.auth_logins = {
    executor: 'ramping-arrival-rate',
    exec: 'authLogins',
    startRate: START_LOGINS,
    timeUnit: '1s',
    preAllocatedVUs: PRE_VUS_LOGINS,
    maxVUs: MAX_VUS_LOGINS,
    stages: [
      { target: LOGIN_TO, duration: RAMP_UP },
      { target: LOGIN_TO, duration: HOLD },
      { target: START_LOGINS, duration: RAMP_DOWN },
    ],
  };
}

export const options = {
  scenarios,
  discardResponseBodies: true,
  thresholds: {
    http_req_failed: ['rate<0.02'],
    http_req_duration: ['p(95)<1500'],
    checks: ['rate>0.98'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
};

export function redirects() {
  const res = http.get(`${BASE_URL}/${CODE}`, {
    redirects: 0,
    tags: { edge: 'gateway-links' },
  });
  check(res, {
    'redirect status is 302': (r) => r.status === 302,
    'location is expected': (r) => r.headers['Location'] === TARGET_URL,
  });
}

export function authLogins() {
  const res = http.post(`${BASE_URL}/api/auth/login`, JSON.stringify({ email: EMAIL, password: PASSWORD }), {
    headers: { 'Content-Type': 'application/json' },
    tags: { edge: 'gateway-auth' },
  });
  check(res, { 'login status is 200': (r) => r.status === 200 });
}
