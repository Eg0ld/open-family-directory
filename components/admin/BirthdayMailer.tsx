'use client';

import { useState, useEffect, useCallback } from 'react';
import { useFamily } from '@/components/family/FamilyContext';
import { getBirthdaysInMonth } from '@/lib/firebase/family';
import { authFetch } from '@/lib/api-client';
import type { EmailProgress } from '@/types';
import { familyConfig } from '@/family.config';
import type { CronSettings } from '@/app/api/admin/cron-settings/route';

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] ?? s[v] ?? s[0];
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

interface EmailTemplate {
  subject: string;
  headerTitle: string;
  headerSubtitle: string;
  bodyGreeting: string;
  bodyText: string;
  footerText: string;
  colors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

const DEFAULT_TEMPLATE: EmailTemplate = {
  subject: `🎂 {month} Birthday Reminders - ${familyConfig.familyName}`,
  headerTitle: '🎂 Birthday Reminders',
  headerSubtitle: '{month} Celebrations',
  bodyGreeting: 'Dear Family,',
  bodyText: 'Here are the upcoming birthdays for <strong>{month}</strong>. Please join us in celebrating these special family members!',
  footerText: `This is an automated message from ${familyConfig.siteName}.`,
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
  status: 'success' | 'partial' | 'failed';
  successCount: number;
  failedCount: number;
  errors?: string[];
  month?: number;
}

export default function BirthdayMailer() {
  const { members } = useFamily();
  const [selectedMonth, setSelectedMonth] = useState(() => {
    // Default to next month (what the cron would send)
    return (new Date().getMonth() + 1) % 12;
  });
  const [progress, setProgress] = useState<EmailProgress | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [showTemplateEditor, setShowTemplateEditor] = useState(false);
  const [showEmailLogs, setShowEmailLogs] = useState(false);
  const [emailLogs, setEmailLogs] = useState<EmailLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [template, setTemplate] = useState<EmailTemplate>(DEFAULT_TEMPLATE);
  const [savedTemplate, setSavedTemplate] = useState<EmailTemplate>(DEFAULT_TEMPLATE);
  const [templateLoading, setTemplateLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [cronSettings, setCronSettings] = useState<CronSettings>({ enabled: true, dayOfMonth: 28 });
  const [cronLoading, setCronLoading] = useState(true);
  const [cronSaving, setCronSaving] = useState(false);
  const [showCronSettings, setShowCronSettings] = useState(false);
  const [pendingCron, setPendingCron] = useState<CronSettings>({ enabled: true, dayOfMonth: 28 });

  const birthdays = getBirthdaysInMonth(members || [], selectedMonth);

  const loadCronSettings = useCallback(async () => {
    try {
      setCronLoading(true);
      const res = await authFetch('/api/admin/cron-settings');
      if (res.ok) {
        const data = await res.json();
        setCronSettings(data.settings);
        setPendingCron(data.settings);
      }
    } catch {
      // keep defaults
    } finally {
      setCronLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTemplate();
    loadCronSettings();
  }, [loadCronSettings]);

  function nextSendDate(dayOfMonth: number): string {
    const now = new Date();
    const todayUTC = now.getUTCDate();
    const candidate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), dayOfMonth, 9, 0, 0));
    if (todayUTC >= dayOfMonth) {
      candidate.setUTCMonth(candidate.getUTCMonth() + 1);
    }
    return candidate.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
  }

  async function handleSaveCronSettings() {
    setCronSaving(true);
    try {
      const res = await authFetch('/api/admin/cron-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pendingCron),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Failed');
      const data = await res.json();
      setCronSettings(data.settings);
      setPendingCron(data.settings);
      showMessageNotification('success', 'Schedule saved');
      setShowCronSettings(false);
    } catch (err: any) {
      showMessageNotification('error', err.message);
    } finally {
      setCronSaving(false);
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
    } catch (error: any) {
      showMessageNotification('error', error.message);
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
    try {
      const response = await authFetch('/api/send-test-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: selectedMonth }),
      });

      const result = await response.json();
      if (response.ok) {
        showMessageNotification('success', `Test email sent to ${result.recipient}`);
        // Refresh logs if visible
        if (showEmailLogs) {
          loadEmailLogs();
        }
      } else {
        throw new Error(result.error || 'Failed to send test email');
      }
    } catch (error: any) {
      showMessageNotification('error', error.message);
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

  async function handleSendEmails() {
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
        body: JSON.stringify({ month: selectedMonth }),
      });

      if (!response.ok) {
        const error = await response.json();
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

  const progressPercentage = progress ? (progress.sent / progress.total) * 100 : 0;
  const nextMonth = (new Date().getMonth() + 1) % 12;

  return (
    <div className="space-y-6">
      {/* Cron Scheduler */}
      <div className="card">
        <button
          onClick={() => setShowCronSettings(!showCronSettings)}
          className="w-full flex items-center justify-between text-left"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <div>
              <h3 className="text-lg font-display">Automatic Email Schedule</h3>
              {cronLoading ? (
                <p className="text-sm text-text/50">Loading...</p>
              ) : (
                <p className="text-sm text-text/60">
                  {cronSettings.enabled
                    ? <>Sends on the <strong>{cronSettings.dayOfMonth}{ordinal(cronSettings.dayOfMonth)}</strong> of each month · next: <strong>{nextSendDate(cronSettings.dayOfMonth)}</strong></>
                    : <span className="text-amber-600 font-medium">Disabled — automatic emails are off</span>
                  }
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className={`px-2 py-0.5 text-xs rounded-full font-medium ${cronSettings.enabled ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
              {cronSettings.enabled ? 'Active' : 'Disabled'}
            </span>
            <svg
              className={`w-5 h-5 text-text/40 transition-transform ${showCronSettings ? 'rotate-180' : ''}`}
              fill="none" stroke="currentColor" viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </div>
        </button>

        {showCronSettings && (
          <div className="mt-6 pt-6 border-t space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium">Enable automatic monthly emails</p>
                <p className="text-xs text-text/50 mt-0.5">When off, no emails are sent automatically — you can still send manually below</p>
              </div>
              <button
                onClick={() => setPendingCron(p => ({ ...p, enabled: !p.enabled }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${pendingCron.enabled ? 'bg-primary' : 'bg-gray-300'}`}
              >
                <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${pendingCron.enabled ? 'translate-x-6' : 'translate-x-1'}`} />
              </button>
            </div>

            <div>
              <label className="block text-sm font-medium mb-1.5">
                Send on day <strong>{pendingCron.dayOfMonth}</strong> of each month
              </label>
              <input
                type="range"
                min={1}
                max={28}
                value={pendingCron.dayOfMonth}
                onChange={e => setPendingCron(p => ({ ...p, dayOfMonth: parseInt(e.target.value) }))}
                className="w-full accent-primary"
                disabled={!pendingCron.enabled}
              />
              <div className="flex justify-between text-xs text-text/40 mt-1">
                <span>1st</span>
                <span>7th</span>
                <span>14th</span>
                <span>21st</span>
                <span>28th</span>
              </div>
              {pendingCron.enabled && (
                <p className="text-xs text-text/50 mt-2">
                  Next send: <strong>{nextSendDate(pendingCron.dayOfMonth)}</strong> (9:00 AM UTC)
                </p>
              )}
              <p className="text-xs text-text/40 mt-1">Max 28 — avoids month-length issues (Feb, etc.)</p>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                onClick={() => { setPendingCron(cronSettings); setShowCronSettings(false); }}
                className="px-4 py-2 border border-gray-300 text-text/70 rounded-lg hover:bg-gray-50 text-sm font-medium"
                disabled={cronSaving}
              >
                Cancel
              </button>
              <button
                onClick={handleSaveCronSettings}
                disabled={cronSaving}
                className="px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 text-sm font-medium disabled:opacity-50"
              >
                {cronSaving ? 'Saving...' : 'Save Schedule'}
              </button>
            </div>
          </div>
        )}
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
                      </p>
                      <p className="text-xs text-text/50">
                        {MONTH_NAMES[selectedMonth]} {day} • {member.deathDate
                          ? `🕯️ In Loving Memory (${member.birthDate?.slice(0, 4)}–${member.deathDate.slice(0, 4)})`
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
              onClick={handleSendEmails}
              disabled={isSending || isSendingTest || birthdays.length === 0}
              className="btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSending ? 'Sending...' : 'Send to Mailing List'}
            </button>
          </div>
          <p className="text-xs text-text/50 mt-2 text-center">
            Test email sends only to your account. Mailing list sends to all subscribed users.
          </p>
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
                          : log.status === 'partial'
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
                              : log.status === 'partial'
                                ? 'text-amber-700'
                                : 'text-red-700'
                          }`}>
                            {log.status === 'success' ? 'Success' : log.status === 'partial' ? 'Partial' : 'Failed'}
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
