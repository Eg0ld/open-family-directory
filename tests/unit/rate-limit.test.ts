import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideRateLimit,
  errorKind,
  replyFor,
  type LimiterLike,
  type RateLimitResult,
  type RateLimitTier,
} from '../../lib/rate-limit-core.ts';

const IP = '203.0.113.7';
const NOW = 1_800_000_000_000;
const TIERS: RateLimitTier[] = ['standard', 'admin', 'auth', 'sensitive'];

// What @upstash/redis throws: its message repeats the whole command, the key
// (and so the caller's IP) included.
class UpstashError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstashError';
  }
}

const quotaExceeded: LimiterLike = {
  limit: async (id) => {
    throw new UpstashError(`ERR max requests limit exceeded, command was: [["evalsha","x",1,"ofd:ratelimit:${id}"]]`);
  },
};
const refused: LimiterLike = {
  limit: async () => {
    throw new TypeError('fetch failed');
  },
};

function noMemory(): RateLimitResult {
  throw new Error('the in-memory fallback must not be used when Upstash is configured');
}

async function decide(tier: RateLimitTier, limiter: LimiterLike | null, lines: string[] = [], isProduction = true) {
  return decideRateLimit({
    tier,
    identifier: IP,
    limiter,
    isProduction,
    inMemory: noMemory,
    log: (line) => lines.push(line),
    now: () => NOW,
  });
}

for (const [label, limiter] of [['quota exceeded', quotaExceeded], ['connection refused', refused]] as const) {
  for (const tier of ['standard', 'admin'] as const) {
    test(`${tier}: an Upstash failure (${label}) lets the request through and logs one line`, async () => {
      const lines: string[] = [];
      const decision = await decide(tier, limiter, lines);
      assert.equal(decision.kind, 'allow');
      assert.equal(replyFor(decision, NOW), null);
      assert.equal(lines.length, 1);
      assert.match(lines[0], new RegExp(`${tier} request let through`));
    });
  }

  for (const tier of ['auth', 'sensitive'] as const) {
    test(`${tier}: an Upstash failure (${label}) answers 503 and logs one line`, async () => {
      const lines: string[] = [];
      const decision = await decide(tier, limiter, lines);
      assert.equal(decision.kind, 'unavailable');
      const reply = replyFor(decision, NOW);
      assert.equal(reply?.status, 503);
      assert.equal(reply?.headers['Retry-After'], '60');
      assert.equal(typeof reply?.body.message, 'string');
      assert.equal(lines.length, 1);
      assert.match(lines[0], new RegExp(`${tier} request refused with 503`));
    });
  }
}

test('the log line names the error class only: no IP, no key, no command', async () => {
  for (const tier of TIERS) {
    const lines: string[] = [];
    await decide(tier, quotaExceeded, lines);
    assert.match(lines[0], /\(UpstashError\)/);
    assert.ok(!lines[0].includes(IP), lines[0]);
    assert.ok(!lines[0].includes('command was'), lines[0]);
    assert.ok(!lines[0].includes('ofd:ratelimit'), lines[0]);
  }
});

test('errorKind never passes text through', () => {
  assert.equal(errorKind(new TypeError('fetch failed for 203.0.113.7')), 'TypeError');
  const odd = new Error('x');
  odd.name = 'Name with 203.0.113.7 in it';
  assert.equal(errorKind(odd), 'Error');
  assert.equal(errorKind('a string'), 'string');
  assert.equal(errorKind(undefined), 'undefined');
});

test('a working limiter: under the limit is allowed, over it is a 429 with a sane Retry-After', async () => {
  const resetMs = NOW + 30_000; // Upstash reports reset in milliseconds
  const ok: LimiterLike = { limit: async () => ({ success: true, limit: 10, remaining: 9, reset: resetMs }) };
  const full: LimiterLike = { limit: async () => ({ success: false, limit: 10, remaining: 0, reset: resetMs }) };
  for (const tier of TIERS) {
    const lines: string[] = [];
    const allowed = await decide(tier, ok, lines);
    assert.equal(allowed.kind, 'allow');
    assert.equal(allowed.result.reset, Math.ceil(resetMs / 1000));
    const limited = await decide(tier, full, lines);
    assert.equal(limited.kind, 'limited');
    const reply = replyFor(limited, NOW);
    assert.equal(reply?.status, 429);
    assert.equal(reply?.headers['Retry-After'], '30');
    assert.equal(reply?.headers['X-RateLimit-Reset'], String(Math.ceil(resetMs / 1000)));
    assert.deepEqual(lines, []);
  }
});

test('no Upstash: production refuses auth/sensitive, uses the in-memory limit for standard/admin', async () => {
  const keys: string[] = [];
  const memory = (key: string, limit: number): RateLimitResult => {
    keys.push(key);
    return { success: true, limit, remaining: limit - 1, reset: NOW / 1000 + 60 };
  };
  for (const tier of TIERS) {
    const decision = await decideRateLimit({ tier, identifier: IP, limiter: null, isProduction: true, inMemory: memory });
    assert.equal(decision.kind, tier === 'auth' || tier === 'sensitive' ? 'unavailable' : 'allow', tier);
  }
  assert.deepEqual(keys, [`standard:${IP}`, `admin:${IP}`]);

  // Development: every tier uses the in-memory limit.
  keys.length = 0;
  for (const tier of TIERS) {
    const decision = await decideRateLimit({ tier, identifier: IP, limiter: null, isProduction: false, inMemory: memory });
    assert.equal(decision.kind, 'allow');
  }
  assert.equal(keys.length, 4);
});
