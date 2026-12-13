import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EMAIL_TEMPLATE,
  parseEmailTemplate,
  resolveEmailTemplate,
} from '../../lib/email/templateSettings.ts';
import { createBirthdayEmailHTML } from '../../lib/email/templates.ts';

// What the admin's editor sends: the template it loaded, edited.
const edited = {
  ...DEFAULT_EMAIL_TEMPLATE,
  subject: '{month} birthdays',
  memorialHeaderIcon: '🕊️',
  memorialSuffix: 'z"l',
  colors: { primary: '#112233', secondary: '#aabbcc', accent: '#ABCDEF' },
  updatedAt: '2026-10-01T00:00:00.000Z',
};

test('save: a well-formed template is accepted, unknown fields dropped', () => {
  const r = parseEmailTemplate({ ...edited, footerSubtext: 'old field', colors: { ...edited.colors, text: '#000000' } });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.template.subject, '{month} birthdays');
  assert.equal(r.template.memorialHeaderIcon, '🕊️');
  assert.deepEqual(r.template.colors, edited.colors);
  assert.ok(!('updatedAt' in r.template));
  assert.ok(!('footerSubtext' in r.template));
  assert.ok(!('text' in r.template.colors));
});

test('save: colours must be exactly #rrggbb', () => {
  for (const bad of ['#fff', 'red', '#11223', '#1122334', '#fff url(https://evil.example/p.gif)', '#112233;background:url(x)', 7]) {
    const r = parseEmailTemplate({ ...edited, colors: { ...edited.colors, accent: bad } });
    assert.equal(r.ok, false, String(bad));
    if (!r.ok) assert.deepEqual(r.errors, ['colors.accent must be a colour like #D77A69']);
  }
});

test('save: missing or mistyped fields are refused, each named', () => {
  const { subject: _s, colors: _c, ...rest } = edited;
  void _s; void _c;
  const missing = parseEmailTemplate(rest);
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.deepEqual(missing.errors, ['subject is required', 'colors is required']);

  const wrong = parseEmailTemplate({ ...edited, bodyText: 42, showBadges: 'yes', memorialSuffix: ['z"l'] });
  assert.equal(wrong.ok, false);
  if (!wrong.ok) {
    assert.deepEqual(wrong.errors, [
      'bodyText must be text',
      'memorialSuffix must be text',
      'showBadges must be true or false',
    ]);
  }
  assert.deepEqual(parseEmailTemplate(null), { ok: false, errors: ['template must be an object'] });
  assert.deepEqual(parseEmailTemplate([1]), { ok: false, errors: ['template must be an object'] });
});

test('save: the subject is one non-empty line of bounded length', () => {
  for (const subject of ['', '   ', 'Birthdays\r\nBcc: someone@example.com', 'x'.repeat(201)]) {
    assert.equal(parseEmailTemplate({ ...edited, subject }).ok, false, JSON.stringify(subject));
  }
  // The body may have line breaks.
  assert.equal(parseEmailTemplate({ ...edited, bodyText: 'Line one\nLine two' }).ok, true);
});

test('send: nothing stored, or junk stored, gives the default template', () => {
  for (const stored of [undefined, null, 'text', 42, [], {}]) {
    assert.deepEqual(resolveEmailTemplate(stored), DEFAULT_EMAIL_TEMPLATE);
  }
});

test('send: each invalid field falls back on its own, valid ones are kept', () => {
  const t = resolveEmailTemplate({
    subject: 'Our {month} birthdays',
    headerTitle: 99,
    bodyText: undefined,
    showYahrzeits: true,
    showBadges: 'yes',
    memorialSuffix: 'z"l',
    colors: { primary: '#000000', secondary: 'url(https://evil.example/p.gif)' },
  });
  assert.equal(t.subject, 'Our {month} birthdays');
  assert.equal(t.headerTitle, DEFAULT_EMAIL_TEMPLATE.headerTitle);
  assert.equal(t.bodyText, DEFAULT_EMAIL_TEMPLATE.bodyText);
  assert.equal(t.showYahrzeits, true);
  assert.equal(t.showBadges, false);
  assert.equal(t.memorialSuffix, 'z"l');
  assert.deepEqual(t.colors, { primary: '#000000', secondary: '#DAA520', accent: '#BFA674' });
  // The default object itself is never modified.
  assert.equal(DEFAULT_EMAIL_TEMPLATE.colors.primary, '#D77A69');
});

test('send: a stored template missing subject and colors still renders (it used to throw)', () => {
  const t = resolveEmailTemplate({ headerTitle: 'Hello' });
  assert.equal(t.subject.replace('{month}', 'November'), '🎂 November Birthday Reminders - Family');
  const html = createBirthdayEmailHTML([], 'November', t);
  assert.match(html, /Hello/);
  assert.match(html, /#D77A69/);
  assert.doesNotMatch(createBirthdayEmailHTML([], 'November', resolveEmailTemplate({ colors: { primary: '#fff url(x)' } })), /url\(x\)/);
});
