import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isVercelPreview, PREVIEW_SEND_REFUSED } from '../../lib/vercel-preview.ts';
import { buildFamilyConfig } from '../../family.config.ts';

const ROOT = join(import.meta.dirname, '..', '..');

test('a preview is what Vercel says it is, at build time or at run time', () => {
  assert.equal(isVercelPreview({ VERCEL_ENV: 'preview' }), true);
  assert.equal(isVercelPreview({ NEXT_PUBLIC_VERCEL_ENV: 'preview' }), true);
  assert.equal(isVercelPreview({ VERCEL_ENV: 'production', NEXT_PUBLIC_VERCEL_ENV: 'production' }), false);
  assert.equal(isVercelPreview({ VERCEL_ENV: 'development' }), false);
  assert.equal(isVercelPreview({}), false); // off Vercel: self-hosted, CI, local
});

test('on a preview the email module is off, even when the deployment turns it on', () => {
  const on = { NEXT_PUBLIC_FEATURE_EMAIL: 'on', NEXT_PUBLIC_FEATURE_MAP: 'on' };
  assert.equal(buildFamilyConfig({ ...on, NEXT_PUBLIC_VERCEL_ENV: 'preview' }).features.email, false);
  assert.equal(buildFamilyConfig({ ...on, NEXT_PUBLIC_VERCEL_ENV: 'production' }).features.email, true);
  assert.equal(buildFamilyConfig(on).features.email, true);
  // Only email: the preview is otherwise the deployment it previews.
  assert.equal(buildFamilyConfig({ ...on, NEXT_PUBLIC_VERCEL_ENV: 'preview' }).features.map, true);
});

test('sendEmail refuses on a preview before it opens any connection', async () => {
  const before = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'preview';
  try {
    const { sendEmail } = await import('../../lib/email/smtp.ts');
    // Port 9 on loopback: had the guard not stopped it, this would fail with
    // a connection error, not with the refusal.
    await assert.rejects(
      sendEmail({
        to: 'someone@example.com',
        subject: 'test',
        html: '<p>test</p>',
        config: {
          host: '127.0.0.1', port: 9, user: 'u', password: 'p',
          fromName: 'Test', fromEmail: 'from@example.com', replyToEmail: '', replyToName: '',
        },
      }),
      { message: PREVIEW_SEND_REFUSED }
    );
  } finally {
    if (before === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = before;
  }
});

test('the monthly cron route stops on a preview before it reads the secret or anything else', () => {
  const src = readFileSync(join(ROOT, 'app/api/cron/send-birthday-emails/route.ts'), 'utf8');
  const body = src.slice(src.indexOf('export async function GET'));
  const guard = body.indexOf('if (isVercelPreview())');
  assert.ok(guard > 0, 'the cron route checks isVercelPreview()');
  for (const later of ["headers.get('authorization')", 'updateAllBiographies(', 'readMailerSwitch(', 'sendEmail(']) {
    assert.ok(body.indexOf(later) > guard, `${later} comes after the preview check`);
  }
});
