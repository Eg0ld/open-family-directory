import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBirthdayEmailHTML, createBirthdayEmailText, type EmailTemplate } from '../../lib/email/templates.ts';
import type { BirthdayInfo } from '../../types/index.ts';

const remembered = {
  member: { id: 'm1', firstName: 'Ada', lastName: 'Example', birthDate: '1920-10-03', deathDate: '1990-01-01' },
  age: 106,
  day: 3,
} as unknown as BirthdayInfo;

const base: EmailTemplate = {
  headerTitle: 'Birthday Reminders',
  headerSubtitle: '{month} Celebrations',
  bodyGreeting: 'Dear Family,',
  bodyText: 'Here are the birthdays for {month}.',
  footerText: 'Footer',
  colors: { primary: '#D77A69', secondary: '#DAA520', accent: '#BFA674' },
};

const OLD_SLOGAN = 'Family members we hold in our hearts';

test('Remembering This Month shows the heading alone by default', () => {
  for (const t of [undefined, base, { ...base, memorialSubtitle: '' }, { ...base, memorialSubtitle: '   ' }]) {
    const html = createBirthdayEmailHTML([remembered], 'October', t);
    assert.match(html, /Remembering This Month/);
    assert.doesNotMatch(html, new RegExp(OLD_SLOGAN));
    const text = createBirthdayEmailText([remembered], 'October', [], t);
    assert.match(text, /Remembering This Month\n\n- Ada Example/);
    assert.doesNotMatch(text, new RegExp(OLD_SLOGAN, 'i'));
  }
});

test('a configured subtitle is shown under the heading, escaped', () => {
  const t = { ...base, memorialSubtitle: 'Always <b>with us</b>' };
  const html = createBirthdayEmailHTML([remembered], 'October', t);
  assert.match(html, /Remembering This Month\s*<\/h2>\s*<p[^>]*>\s*Always &lt;b&gt;with us&lt;\/b&gt;/);
  const text = createBirthdayEmailText([remembered], 'October', [], t);
  assert.match(text, /Remembering This Month\nAlways <b>with us<\/b>\n\n- Ada Example/);
});

test('no Remembering section when nobody is remembered this month', () => {
  const living = { member: { id: 'm2', firstName: 'Bo', lastName: 'Example', birthDate: '1990-10-05' }, age: 36, day: 5 } as unknown as BirthdayInfo;
  const t = { ...base, memorialSubtitle: 'Shown only with names' };
  assert.doesNotMatch(createBirthdayEmailHTML([living], 'October', t), /Remembering This Month|Shown only/);
  assert.doesNotMatch(createBirthdayEmailText([living], 'October', [], t), /Remembering This Month|Shown only/);
});

test('a first birthday says "1 year old", and every other age "years"', () => {
  const living = (age: number) => ({
    member: { id: `l${age}`, firstName: 'Noa', lastName: 'Example', birthDate: '2025-10-05' },
    age,
    day: 5,
  }) as unknown as BirthdayInfo;
  const one = createBirthdayEmailHTML([living(1)], 'October', base);
  assert.match(one, /Turning 1 year old/);
  assert.doesNotMatch(one, /1 years old/);
  assert.match(createBirthdayEmailHTML([living(2)], 'October', base), /Turning 2 years old/);
  assert.match(createBirthdayEmailHTML([living(41)], 'October', base), /Turning 41 years old/);
});

test('dark mail apps: the body carries no gradient, which Thunderbird leaves behind under lightened text', () => {
  const html = createBirthdayEmailHTML([remembered], 'October', base);
  const body = /<body\b[^>]*>/.exec(html)![0];
  assert.doesNotMatch(body, /gradient|background-image|background:/);
  assert.match(body, /background-color: #FFF8E7/);
  // The wrapper that has the gradient also names a light colour, so the mode strips both.
  const wrapper = /<body\b[^>]*>\s*(<div class="mail-page"[^>]*>)/.exec(html)![1];
  assert.match(wrapper, /background-color: #FFF8E7; background-image: linear-gradient/);
  assert.equal(html.split('<div').length, html.split('</div>').length);
});

test('dark mail apps: the email declares both schemes and its own dark colours', () => {
  const html = createBirthdayEmailHTML([remembered], 'October', base);
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  const rules = /@media \(prefers-color-scheme: dark\) \{([\s\S]*?)\n {4}\}/.exec(html)![1];
  for (const name of ['mail-page', 'mail-card', 'mail-foot', 'mail-text', 'mail-muted']) assert.ok(rules.includes(`.${name} {`), name);
});
