'use client';

import { useState, useEffect } from 'react';
import { useFamily } from '@/components/family/FamilyContext';
import { getBirthdaysInMonth } from '@/lib/firebase/family';
import { authFetch } from '@/lib/api-client';
import { nextMonthlyEmail, sendDayWords } from '@/lib/email/schedule';
import type { DeliveryCheck } from '@/lib/email/deliveryCheck';
import { confirmQuestion, people } from '@/lib/email/sendConfirm';
import type { EmailProgress } from '@/types';
import { defaultEmailFooter, defaultEmailSubject, memorialDefaults } from '@/family.config';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

interface SendConfirmation {
  month: number;
  count: number;
  withoutEmail: number;
}

interface EmailTemplate {
  subject: string;
  headerTitle: string;
  headerSubtitle: string;
  bodyGreeting: string;
  bodyText: string;
  footerText: string;
  showBadges?: boolean;
  memorialHeaderIcon?: string;
  memorialRowIcon?: string;
  memorialSuffix?: string;
  memorialSubtitle?: string;
  colors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

// Memorial icon choices — traditions and neutral options; '' renders no icon.
const MEMORIAL_ICONS = ['✡️', '✝️', '☦️', '☪️', '🕊️', '🌹', '🌷', '💐', '🌸', '🪷', '🕯️', '⭐', '🍃', ''] as const;

const DEFAULT_TEMPLATE: EmailTemplate = {
  subject: defaultEmailSubject(),
  headerTitle: '🎂 Birthday Reminders',
  headerSubtitle: '{month} Celebrations',
  bodyGreeting: 'Dear Family,',
  bodyText: 'Here are the upcoming birthdays for <strong>{month}</strong>. Please join us in remembering and celebrating these special family members!',
  footerText: defaultEmailFooter(),
  showBadges: false,
  memorialHeaderIcon: memorialDefaults().headerIcon,
  memorialRowIcon: memorialDefaults().rowIcon,
  memorialSuffix: memorialDefaults().suffix,
  memorialSubtitle: '',
  colors: {
    primary: '#D77A69',
    secondary: '#DAA520',
    accent: '#BFA674',
  },
};

interface EmailLog {
  id: string;
  type: 'birthday' | 'test' | 'cron' | 'manual';
  subject: string;
  recipients: string[];
  recipientCount: number;
  sentBy: string;
  sentByEmail: string;
  sentAt: string;
  // 'sending' until the run finishes: one cut off by the time limit stays so
  status: 'success' | 'partial' | 'failed' | 'sending';
  successCount: number;
  failedCount: number;
  skippedCount?: number;
  errors?: string[];
  month?: number;
}

export default function BirthdayMailer() {
  const { members } = useFamily();
  const [selectedMonth, setSelectedMonth] = useState(() => {
    // Default to the month the next automatic email carries (lib/email/schedule.ts)
    return nextMonthlyEmail().birthdaysMonth;
  });
  const [progress, setProgress] = useState<EmailProgress | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isSendingTest, setIsSendingTest] = useState(false);
  // The "Are you sure?" step before a real send: the count the route gave, for one month.
  const [confirmSend, setConfirmSend] = useState<SendConfirmation | null>(null);
  const [checkingCount, setCheckingCount] = useState(false);
  // What the last test email said about the live run: how many it reaches, when, and the switch.
  const [testNote, setTestNote] = useState<string | null>(null);
  // The last test's delivery check: addresses on the list that may not receive, by reason.
  const [testDelivery, setTestDelivery] = useState<DeliveryCheck | null>(null);
  const [showTemplateEditor, setShowTemplateEditor] = useState(false);
  const [showEmailLogs, setShowEmailLogs] = useState(false);
  const [emailLogs, setEmailLogs] = useState<EmailLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [template, setTemplate] = useState<EmailTemplate>(DEFAULT_TEMPLATE);
  const [savedTemplate, setSavedTemplate] = useState<EmailTemplate>(DEFAULT_TEMPLATE);
  const [templateLoading, setTemplateLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  // The automatic email's on/off switch (settings/monthlyMailer). null while loading.
  const [mailerOn, setMailerOn] = useState<boolean | null>(null);
  const [switching, setSwitching] = useState(false);

  const birthdays = getBirthdaysInMonth(members || [], selectedMonth);

  useEffect(() => {
    loadTemplate();
    loadMailerSwitch();
  }, []);

  async function loadMailerSwitch() {
    try {
      const response = await authFetch('/api/admin/mailer-switch');
      const data = await response.json();
      if (response.ok) setMailerOn(data.enabled === true);
    } catch (error) {
      console.error('Error loading the monthly email switch:', error);
    }
  }

  async function handleToggleMailer() {
    if (mailerOn === null) return;
    setSwitching(true);
    try {
      const response = await authFetch('/api/admin/mailer-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !mailerOn }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to switch the monthly email');
      setMailerOn(data.enabled === true);
      showMessageNotification('success', data.enabled
        ? 'The monthly email is on: it goes out automatically each month.'
        : 'The monthly email is off: nothing is sent automatically.');
    } catch (error) {
      showMessageNotification('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSwitching(false);
    }
  }

  async function loadTemplate() {
    try {
      setTemplateLoading(true);
      const response = await authFetch('/api/email-template');
      const data = await response.json();
      if (response.ok && data.template) {
        setTemplate(data.template);
        setSavedTemplate(data.template);
      }
    } catch (error) {
      console.error('Error loading template:', error);
    } finally {
      setTemplateLoading(false);
    }
  }

  async function handleSaveTemplate() {
    setSaving(true);
    try {
      const response = await authFetch('/api/email-template', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to save template');
      }

      setSavedTemplate(template);
      showMessageNotification('success', 'Template saved!');
    } catch (error) {
      showMessageNotification('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  function handleCancelTemplate() {
    setTemplate(savedTemplate);
    setShowTemplateEditor(false);
  }

  function showMessageNotification(type: 'success' | 'error', text: string) {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  }

  async function loadEmailLogs() {
    setLogsLoading(true);
    try {
      const response = await authFetch('/api/admin/email-logs');
      if (response.ok) {
        const data = await response.json();
        setEmailLogs(data.logs || []);
      }
    } catch (error) {
      console.error('Error loading email logs:', error);
    } finally {
      setLogsLoading(false);
    }
  }

  async function handleSendTestEmail() {
    setIsSendingTest(true);
    setTestNote(null);
    setTestDelivery(null);
    try {
      const response = await authFetch('/api/send-test-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: selectedMonth }),
      });

      const result = await response.json();
      if (response.ok) {
        showMessageNotification('success', `Test email sent to ${result.recipient}`);
        if (typeof result.note === 'string') setTestNote(result.note);
        const delivery = result.delivery as DeliveryCheck | undefined;
        if (delivery && typeof delivery.summary === 'string' && Array.isArray(delivery.groups) && Array.isArray(delivery.notes)) {
          setTestDelivery(delivery);
        }
        // Refresh logs if visible
        if (showEmailLogs) {
          loadEmailLogs();
        }
      } else {
        throw new Error(result.error || 'Failed to send test email');
      }
    } catch (error) {
      showMessageNotification('error', error instanceof Error ? error.message : String(error));
    } finally {
      setIsSendingTest(false);
    }
  }

  async function handleClearLogs(type?: string) {
    if (!confirm(`Are you sure you want to clear ${type ? type : 'all'} email logs?`)) {
      return;
    }

    try {
      const url = type
        ? `/api/admin/email-logs?type=${type}`
        : '/api/admin/email-logs';
      const response = await authFetch(url, { method: 'DELETE' });
      if (response.ok) {
        const result = await response.json();
        showMessageNotification('success', `Cleared ${result.deleted} log entries`);
        loadEmailLogs();
      }
    } catch (error) {
      showMessageNotification('error', 'Failed to clear logs');
    }
  }

  // "Send to Mailing List" asks first (lib/email/sendConfirm.ts): the route
  // gives the count without sending, the screen asks "Are you sure? This
  // emails N people", and only "Send" sends, carrying that N.
  async function handleAskToSend() {
    const month = selectedMonth;
    setCheckingCount(true);
    setConfirmSend(null);
    try {
      const response = await authFetch('/api/send-birthday-emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month, countOnly: true }),
      });
      const result = await response.json();
      if (!response.ok || !Number.isInteger(result.recipients)) {
        throw new Error(result.error || 'Could not count the mailing list');
      }
      setConfirmSend({ month, count: result.recipients, withoutEmail: result.withoutEmail ?? 0 });
    } catch (error) {
      showMessageNotification('error', error instanceof Error ? error.message : String(error));
    } finally {
      setCheckingCount(false);
    }
  }

  async function handleSendEmails(confirmed: SendConfirmation) {
    setConfirmSend(null);
    setIsSending(true);
    setProgress({
      total: 0,
      sent: 0,
      failed: 0,
      current: 'Initializing...',
      status: 'sending',
      errors: [],
    });

    try {
      const response = await authFetch('/api/send-birthday-emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: confirmed.month, confirmCount: confirmed.count }),
      });

      if (!response.ok) {
        const error = await response.json();
        // The list changed since the question: ask again with the new number.
        if (response.status === 409 && Number.isInteger(error.recipients)) {
          setConfirmSend({ month: confirmed.month, count: error.recipients, withoutEmail: error.withoutEmail ?? 0 });
        }
        throw new Error(error.error || 'Failed to send emails');
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (!reader) throw new Error('No response reader available');

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value);
        const lines = chunk.split('\n');

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = JSON.parse(line.slice(6));
            setProgress(data);
          }
        }
      }
    } catch (error) {
      console.error('Error sending emails:', error);
      setProgress({
        total: 0,
        sent: 0,
        failed: 0,
        current: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`,
        status: 'error',
        errors: [error instanceof Error ? error.message : 'Unknown error'],
      });
    } finally {
      setIsSending(false);
      // Refresh logs if visible
      if (showEmailLogs) {
        loadEmailLogs();
      }
    }
  }

  const progressPercentage = progress && progress.total > 0
    ? ((progress.sent + progress.failed + (progress.skipped ?? 0)) / progress.total) * 100
    : 0;
  // The next run and the month it carries: after this month's run that is next month's (lib/email/schedule.ts).
  const nextRun = nextMonthlyEmail();
  const nextMonth = nextRun.birthdaysMonth;
  const nextRunDay = nextRun.runAt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <div className="space-y-6">
      {/* Cron Schedule Info */}
      <div className="card bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0">
            <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="flex-1">
            <h3 className="text-lg font-display text-blue-900 mb-1">Automatic Monthly Emails</h3>
            <p className="text-sm text-blue-700 mb-2">
              Emails are sent automatically at <strong>1 PM Eastern {sendDayWords()}</strong>, with the upcoming month&apos;s birthdays.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <span
                data-testid="mailer-switch-state"
                className={`text-sm font-medium ${mailerOn ? 'text-green-700' : 'text-red-700'}`}
              >
                {mailerOn === null
                  ? 'Checking whether it is on...'
                  : mailerOn
                    ? `On. Next email: ${nextRunDay}, with ${MONTH_NAMES[nextMonth]}'s birthdays.`
                    : `Off: nothing is sent automatically. Turn it on before ${nextRunDay} to send ${MONTH_NAMES[nextMonth]}'s birthdays.`}
              </span>
              <button
                type="button"
                data-testid="mailer-switch"
                onClick={handleToggleMailer}
                disabled={mailerOn === null || switching}
                className="btn-outline text-sm disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {switching ? 'Saving...' : mailerOn ? 'Turn off' : 'Turn on'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {message && (
        <div className={`p-3 rounded-lg text-sm ${
          message.type === 'success'
            ? 'bg-green-100 border border-green-300 text-green-700'
            : 'bg-red-100 border border-red-300 text-red-700'
        }`}>
          {message.text}
        </div>
      )}

      {/* Email Template Section */}
      <div className="card">
        <button
          onClick={() => setShowTemplateEditor(!showTemplateEditor)}
          className="w-full flex items-center justify-between text-left"
        >
          <div>
            <h2 className="text-xl font-display">Email Template</h2>
            <p className="text-sm text-text/60 mt-1">Customize the birthday email content and colors</p>
          </div>
          <svg
            className={`w-5 h-5 text-text/40 transition-transform ${showTemplateEditor ? 'rotate-180' : ''}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {showTemplateEditor && (
          <div className="mt-6 pt-6 border-t space-y-5">
            {templateLoading ? (
              <div className="text-center py-4">
                <div className="inline-block animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary"></div>
              </div>
            ) : (
              <>
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                  <p className="text-xs text-blue-700">
                    Use <code className="bg-blue-100 px-1.5 py-0.5 rounded text-blue-800">{'{month}'}</code> as a placeholder for the month name.
                  </p>
                </div>

                <div className="grid gap-4">
                  <div>
                    <label className="block text-sm font-ui font-medium text-text/70 mb-1.5">Subject Line</label>
                    <input
                      type="text"
                      value={template.subject}
                      onChange={(e) => setTemplate({ ...template, subject: e.target.value })}
                      className="input text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-ui font-medium text-text/70 mb-1.5">Header Title</label>
                      <input
                        type="text"
                        value={template.headerTitle}
                        onChange={(e) => setTemplate({ ...template, headerTitle: e.target.value })}
                        className="input text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-ui font-medium text-text/70 mb-1.5">Header Subtitle</label>
                      <input
                        type="text"
                        value={template.headerSubtitle}
                        onChange={(e) => setTemplate({ ...template, headerSubtitle: e.target.value })}
                        className="input text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-ui font-medium text-text/70 mb-1.5">Greeting</label>
                    <input
                      type="text"
                      value={template.bodyGreeting}
                      onChange={(e) => setTemplate({ ...template, bodyGreeting: e.target.value })}
                      className="input text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-ui font-medium text-text/70 mb-1.5">Body Text</label>
                    <textarea
                      value={template.bodyText}
                      onChange={(e) => setTemplate({ ...template, bodyText: e.target.value })}
                      className="input text-sm min-h-[80px]"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-ui font-medium text-text/70 mb-1.5">Footer</label>
                    <textarea
                      value={template.footerText}
                      onChange={(e) => setTemplate({ ...template, footerText: e.target.value })}
                      className="input text-sm min-h-[60px]"
                    />
                  </div>

                  <div>
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={template.showBadges === true}
                        onChange={(e) => setTemplate({ ...template, showBadges: e.target.checked })}
                        className="w-4 h-4 rounded border-gray-300 cursor-pointer"
                      />
                      <span className="text-sm font-ui font-medium text-text/70">Show photo badges</span>
                    </label>
                    <p className="text-xs text-text/50 mt-1 ml-6">
                      Off by default. When on, each person shows their photo (or an initial circle). Turn on once members have uploaded photos.
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-ui font-medium text-text/70 mb-2">Memorial Style</label>
                    <p className="text-xs text-text/50 mb-2">
                      How deceased family members appear in the &quot;Remembering This Month&quot; section.
                    </p>
                    <div className="space-y-3">
                      <div>
                        <span className="block text-xs font-ui text-text/60 mb-1">Line under the heading (optional)</span>
                        <input
                          type="text"
                          value={template.memorialSubtitle ?? DEFAULT_TEMPLATE.memorialSubtitle}
                          onChange={(e) => setTemplate({ ...template, memorialSubtitle: e.target.value })}
                          placeholder="Leave empty to show the heading alone"
                          maxLength={200}
                          className="w-full px-3 py-1.5 border border-gray-200 rounded text-sm"
                        />
                      </div>
                      {([['memorialHeaderIcon', 'Section icon'], ['memorialRowIcon', 'Icon before each name']] as const).map(([key, label]) => (
                        <div key={key}>
                          <span className="block text-xs font-ui text-text/60 mb-1">{label}</span>
                          <div className="flex flex-wrap gap-1">
                            {MEMORIAL_ICONS.map((icon) => (
                              <button
                                key={icon || 'none'}
                                type="button"
                                onClick={() => setTemplate({ ...template, [key]: icon })}
                                className={`px-2 py-1 rounded border text-base leading-none ${(template[key] ?? DEFAULT_TEMPLATE[key]) === icon ? 'border-primary bg-primary/10' : 'border-gray-200 hover:border-gray-300'}`}
                                title={icon ? icon : 'None'}
                              >
                                {icon || <span className="text-xs text-text/50">None</span>}
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                      <div>
                        <span className="block text-xs font-ui text-text/60 mb-1">Suffix after name</span>
                        <input
                          type="text"
                          value={template.memorialSuffix ?? DEFAULT_TEMPLATE.memorialSuffix}
                          onChange={(e) => setTemplate({ ...template, memorialSuffix: e.target.value })}
                          placeholder="e.g. z&quot;l — leave empty for none"
                          className="w-full max-w-xs px-3 py-1.5 border border-gray-200 rounded text-sm"
                        />
                        <p className="text-xs text-text/50 mt-1">
                          z&quot;l is the Jewish honorific (zichrono/ah livracha — of blessed memory). Other traditions can use e.g. RIP, ✝, or none.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-ui font-medium text-text/70 mb-2">Email Colors</label>
                    <div className="flex gap-4">
                      {(['primary', 'secondary', 'accent'] as const).map((colorKey) => (
                        <div key={colorKey} className="flex items-center gap-2">
                          <input
                            type="color"
                            value={template.colors[colorKey]}
                            onChange={(e) =>
                              setTemplate({
                                ...template,
                                colors: { ...template.colors, [colorKey]: e.target.value },
                              })
                            }
                            className="w-8 h-8 rounded cursor-pointer border border-gray-300"
                          />
                          <span className="text-xs text-text/60 capitalize">{colorKey}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex justify-end gap-3 pt-2">
                  <button
                    onClick={handleCancelTemplate}
                    disabled={saving}
                    className="px-4 py-2 border border-gray-300 text-text/70 rounded-lg hover:bg-gray-50 transition-colors text-sm font-medium disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveTemplate}
                    disabled={saving}
                    className="px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors text-sm font-medium disabled:opacity-50"
                  >
                    {saving ? 'Saving...' : 'Save Template'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Send Emails Section */}
      <div className="card">
        <h2 className="text-xl font-display mb-1">Send Birthday Emails</h2>
        <p className="text-sm text-text/60 mb-4">Preview birthdays and manually send emails for any month</p>

        <div className="space-y-4">
          <div>
            <label className="block text-sm font-ui font-medium text-text/70 mb-1.5">Select Month</label>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(parseInt(e.target.value))}
              className="input"
              disabled={isSending}
            >
              {MONTH_NAMES.map((month, index) => (
                <option key={index} value={index}>
                  {month} {index === nextMonth && '(Next scheduled)'}
                </option>
              ))}
            </select>
          </div>

          {birthdays.length > 0 ? (
            <div className="bg-amber-50/50 border border-accent/20 rounded-lg overflow-hidden">
              <div className="px-4 py-2 bg-amber-100/50 border-b border-accent/20">
                <span className="text-sm font-medium text-text/80">
                  {birthdays.length} birthday{birthdays.length !== 1 ? 's' : ''} in {MONTH_NAMES[selectedMonth]}
                </span>
              </div>
              <div className="divide-y divide-accent/10 max-h-[280px] overflow-y-auto">
                {birthdays.map(({ member, age, day }) => (
                  <div key={member.id} className="flex items-center gap-3 px-4 py-2.5">
                    {member.photoUrl ? (
                      <img
                        src={member.photoUrl}
                        alt={member.firstName}
                        className="w-9 h-9 rounded-full object-cover"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-gradient-to-br from-primary to-secondary flex items-center justify-center text-white font-display text-sm">
                        {member.firstName[0]}
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">
                        {member.firstName} {member.lastName}
                        {member.deathDate && (template.memorialSuffix ?? DEFAULT_TEMPLATE.memorialSuffix) ? ` ${(template.memorialSuffix ?? DEFAULT_TEMPLATE.memorialSuffix)}` : ''}
                      </p>
                      <p className="text-xs text-text/50">
                        {MONTH_NAMES[selectedMonth]} {day} • {member.deathDate
                          ? `${(template.memorialRowIcon ?? DEFAULT_TEMPLATE.memorialRowIcon) ? `${template.memorialRowIcon ?? DEFAULT_TEMPLATE.memorialRowIcon} ` : ''}In Loving Memory (${member.birthDate?.slice(0, 4)}–${member.deathDate.slice(0, 4)})`
                          : `Turning ${age}`}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-6 text-center">
              <p className="text-sm text-gray-500">No birthdays in {MONTH_NAMES[selectedMonth]}</p>
            </div>
          )}

          <div className="flex gap-3">
            <button
              onClick={handleSendTestEmail}
              disabled={isSendingTest || isSending || birthdays.length === 0}
              className="btn-outline flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSendingTest ? 'Sending...' : 'Send Test to Me'}
            </button>
            <button
              onClick={handleAskToSend}
              disabled={isSending || isSendingTest || checkingCount || birthdays.length === 0}
              className="btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSending ? 'Sending...' : checkingCount ? 'Counting...' : 'Send to Mailing List'}
            </button>
          </div>
          {confirmSend && confirmSend.month === selectedMonth && (
            <div data-testid="send-confirm" role="alertdialog" aria-label="Confirm sending to the mailing list"
              className="mt-3 border border-amber-300 bg-amber-50 rounded-lg p-4">
              <p className="text-sm text-text/80">
                {confirmQuestion(confirmSend.count, MONTH_NAMES[confirmSend.month], confirmSend.withoutEmail)}
              </p>
              <div className="flex gap-3 mt-3">
                <button
                  onClick={() => setConfirmSend(null)}
                  className="btn-outline flex-1"
                >
                  Cancel
                </button>
                <button
                  data-testid="send-confirm-yes"
                  onClick={() => handleSendEmails(confirmSend)}
                  disabled={isSending || isSendingTest}
                  className="btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Send to {people(confirmSend.count)}
                </button>
              </div>
            </div>
          )}
          <p className="text-xs text-text/50 mt-2 text-center">
            Test email sends only to your account. Mailing list sends to all subscribed users.
          </p>
          {testNote && (
            <p data-testid="test-send-reach" className="text-sm text-text/70 mt-2 text-center">
              {testNote}
            </p>
          )}
          {testDelivery && (
            <div data-testid="test-send-delivery" className="mt-3 text-sm text-text/70 bg-gray-50 border border-gray-200 rounded-lg p-3">
              <p className="font-medium text-text/80">Delivery check</p>
              <p className="mt-1">{testDelivery.summary}</p>
              {testDelivery.groups.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {testDelivery.groups.map((group) => (
                    <li key={`${group.reason}|${group.domain ?? ''}`}>
                      <span className="font-medium">{group.text}:</span>{' '}
                      <span className="break-all">{group.addresses.join(', ')}</span>
                    </li>
                  ))}
                </ul>
              )}
              {testDelivery.notes.map((line, i) => (
                <p key={i} className="mt-1 text-xs text-text/60">{line}</p>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Progress */}
      {progress && (
        <div className="card">
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-medium">Sending Progress</span>
            <span className="text-sm text-text/60">{progress.sent} / {progress.total}</span>
          </div>

          <div className="w-full bg-gray-100 rounded-full h-2 mb-3">
            <div
              className="bg-gradient-to-r from-primary to-secondary h-full rounded-full transition-all duration-300"
              style={{ width: `${progressPercentage}%` }}
            />
          </div>

          <p className="text-xs text-text/60 mb-3">{progress.current}</p>

          {progress.status === 'completed' && (
            <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-center">
              <p className="text-sm text-green-700 font-medium">
                ✓ {progress.sent} email{progress.sent !== 1 ? 's' : ''} sent successfully
              </p>
              {(progress.skipped ?? 0) > 0 && (
                <p className="text-xs text-green-700 mt-1">
                  {progress.skipped} already had this month&apos;s email and {progress.skipped === 1 ? 'was' : 'were'} not sent it again.
                </p>
              )}
            </div>
          )}

          {progress.errors && progress.errors.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 mt-3">
              <p className="text-xs font-medium text-red-700 mb-1">Errors:</p>
              {progress.errors.map((error, i) => (
                <p key={i} className="text-xs text-red-600">{error}</p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Email Logs Section */}
      <div className="card">
        <button
          onClick={() => {
            if (!showEmailLogs) {
              loadEmailLogs();
            }
            setShowEmailLogs(!showEmailLogs);
          }}
          className="w-full flex items-center justify-between text-left"
        >
          <div>
            <h2 className="text-xl font-display">Email Logs</h2>
            <p className="text-sm text-text/60 mt-1">View history of all sent emails for auditing</p>
          </div>
          <svg
            className={`w-5 h-5 text-text/40 transition-transform ${showEmailLogs ? 'rotate-180' : ''}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {showEmailLogs && (
          <div className="mt-6 pt-6 border-t">
            {logsLoading ? (
              <div className="text-center py-4">
                <div className="inline-block animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary"></div>
              </div>
            ) : emailLogs.length === 0 ? (
              <div className="text-center py-8 text-text/60">
                <p>No email logs found</p>
                <p className="text-sm mt-1">Logs will appear here after emails are sent</p>
              </div>
            ) : (
              <>
                <div className="flex justify-between items-center mb-4">
                  <span className="text-sm text-text/60">{emailLogs.length} log entries</span>
                  <button
                    onClick={() => handleClearLogs()}
                    className="text-xs text-red-500 hover:text-red-700"
                  >
                    Clear All Logs
                  </button>
                </div>
                <div className="space-y-3 max-h-[400px] overflow-y-auto">
                  {emailLogs.map(log => (
                    <div
                      key={log.id}
                      className={`p-3 rounded-lg border ${
                        log.status === 'success'
                          ? 'bg-green-50 border-green-200'
                          : log.status === 'partial' || log.status === 'sending'
                            ? 'bg-amber-50 border-amber-200'
                            : 'bg-red-50 border-red-200'
                      }`}
                    >
                      <div className="flex justify-between items-start mb-2">
                        <div className="flex items-center gap-2">
                          <span className={`px-2 py-0.5 text-xs rounded font-medium ${
                            log.type === 'test'
                              ? 'bg-blue-100 text-blue-700'
                              : log.type === 'cron'
                                ? 'bg-purple-100 text-purple-700'
                                : 'bg-gray-100 text-gray-700'
                          }`}>
                            {log.type.toUpperCase()}
                          </span>
                          <span className={`text-xs font-medium ${
                            log.status === 'success'
                              ? 'text-green-700'
                              : log.status === 'partial' || log.status === 'sending'
                                ? 'text-amber-700'
                                : 'text-red-700'
                          }`}>
                            {log.status === 'success'
                              ? 'Success'
                              : log.status === 'partial'
                                ? 'Partial'
                                : log.status === 'sending'
                                  ? 'Sending, or cut off'
                                  : 'Failed'}
                          </span>
                        </div>
                        <span className="text-xs text-text/50">
                          {new Date(log.sentAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-sm font-medium text-text/80 truncate">{log.subject}</p>
                      <div className="flex justify-between items-center mt-2">
                        <span className="text-xs text-text/60">
                          {log.recipientCount} recipient{log.recipientCount !== 1 ? 's' : ''}
                          {log.successCount > 0 && ` (${log.successCount} sent)`}
                          {log.failedCount > 0 && ` (${log.failedCount} failed)`}
                          {(log.skippedCount ?? 0) > 0 && ` (${log.skippedCount} already had it)`}
                        </span>
                        <span className="text-xs text-text/50">by {log.sentByEmail}</span>
                      </div>
                      {log.errors && log.errors.length > 0 && (
                        <div className="mt-2 text-xs text-red-600">
                          {log.errors.slice(0, 2).map((e, i) => (
                            <p key={i} className="truncate">{e}</p>
                          ))}
                          {log.errors.length > 2 && (
                            <p>...and {log.errors.length - 2} more errors</p>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
