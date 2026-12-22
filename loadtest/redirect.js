import http from 'k6/http';
import { check } from 'k6';

// Drives public redirect traffic through Envoy.
// BASE_URL and CODE are required. MODE=constant uses RATE/DURATION; MODE=ramp
// uses RAMP_TO/RAMP_UP/HOLD/RAMP_DOWN stages.
const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:8080';
const CODE = __ENV.CODE || '';
const TARGET_URL = __ENV.TARGET_URL || 'https://example.com/';
const MODE = __ENV.MODE || 'constant';

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

if (!CODE) {
  throw new Error('CODE is required, for example: k6 run -e CODE=he43pqz2 loadtest/redirect.js');
}

const rampTo = positiveNumber(__ENV.RAMP_TO, 120);
const scenarios = MODE === 'ramp'
  ? {
      redirects: {
        executor: 'ramping-arrival-rate',
        startRate: positiveNumber(__ENV.START_RATE, 5),
        timeUnit: '1s',
        preAllocatedVUs: positiveNumber(__ENV.PRE_VUS, 30),
        maxVUs: positiveNumber(__ENV.MAX_VUS, 300),
        stages: [
          { target: rampTo, duration: __ENV.RAMP_UP || '30s' },
          { target: rampTo, duration: __ENV.HOLD || '45s' },
          { target: positiveNumber(__ENV.END_RATE, 5), duration: __ENV.RAMP_DOWN || '20s' },
        ],
      },
    }
  : {
      redirects: {
        executor: 'constant-arrival-rate',
        rate: positiveNumber(__ENV.RATE, 10),
        timeUnit: '1s',
        duration: __ENV.DURATION || '30s',
        preAllocatedVUs: positiveNumber(__ENV.PRE_VUS, 20),
        maxVUs: positiveNumber(__ENV.MAX_VUS, 200),
      },
    };

export const options = {
  scenarios,
  discardResponseBodies: true,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
};

export default function () {
  const res = http.get(`${BASE_URL}/${CODE}`, { redirects: 0 });
  check(res, {
    'redirect status is 302': (r) => r.status === 302,
    'location is expected': (r) => r.headers['Location'] === TARGET_URL,
  });
}
