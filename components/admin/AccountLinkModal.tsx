'use client';

import { useEffect, useState } from 'react';
import { authFetch } from '@/lib/api-client';
import type { User } from '@/types';

// Admin: which sign-in account a member's record is linked to, with Unlink
// and "link a different account". Backed by /api/admin/account-link; every
// change is written to the audit log with the reason given here.

interface AccountSummary {
  uid: string;
  email?: string;
  emailVerified: boolean;
  disabled: boolean;
  providerIds: string[];
  createdAt?: string;
  lastSignInAt?: string;
}

interface LinkInfo {
  record: {
    id: string;
    authUid: string | null;
    hasAccount: boolean;
    accountLinkedAt: string | null;
    emails: string[];
    isYou: boolean;
  };
  linkedAccount: AccountSummary | null;
  linkedAccountExists: boolean | null;
  /** What unlinking alone would leave open (lib/auth/account-link.ts). */
  linkedAccountWarnings?: string[];
  candidate?: AccountSummary | null;
  candidateProblem?: string | null;
}

const PROVIDER_NAMES: Record<string, string> = {
  'google.com': 'Google',
  password: 'Email & password',
};

function providers(ids: string[]): string {
  return ids.length ? ids.map((id) => PROVIDER_NAMES[id] || id).join(', ') : 'none';
}

function when(value?: string): string {
  if (!value) return 'never';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

async function fetchLinkInfo(userId: string, candidateEmail?: string): Promise<LinkInfo> {
  const params = new URLSearchParams({ userId });
  if (candidateEmail) params.set('accountEmail', candidateEmail);
  const response = await authFetch(`/api/admin/account-link?${params}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Failed to load the sign-in link');
  return data as LinkInfo;
}

function AccountDetails({ account }: { account: AccountSummary }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm font-ui">
      <dt className="text-text/60">Email</dt>
      <dd className="break-all">{account.email || '(none)'}</dd>
      <dt className="text-text/60">Verified</dt>
      <dd className={account.emailVerified ? 'text-green-700' : 'text-red-700'}>
        {account.emailVerified ? 'Yes' : 'No'}
      </dd>
      <dt className="text-text/60">Signs in with</dt>
      <dd>{providers(account.providerIds)}</dd>
      <dt className="text-text/60">Created</dt>
      <dd>{when(account.createdAt)}</dd>
      <dt className="text-text/60">Last sign-in</dt>
      <dd>{when(account.lastSignInAt)}</dd>
      {account.disabled && (
        <>
          <dt className="text-text/60">Status</dt>
          <dd className="text-red-700">Disabled</dd>
        </>
      )}
      <dt className="text-text/60">UID</dt>
      <dd className="break-all text-xs text-text/60">{account.uid}</dd>
    </dl>
  );
}

export default function AccountLinkModal({
  user,
  onClose,
  onChanged,
}: {
  user: User;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [accountEmail, setAccountEmail] = useState('');
  const [deleteOld, setDeleteOld] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchLinkInfo(user.id)
      .then((data) => {
        if (cancelled) return;
        setInfo(data);
        setAccountEmail(data.record.emails[0] || '');
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load the sign-in link');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  async function checkCandidate() {
    setError('');
    setBusy(true);
    try {
      setInfo(await fetchLinkInfo(user.id, accountEmail));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Lookup failed');
    } finally {
      setBusy(false);
    }
  }

  async function change(action: 'unlink' | 'relink') {
    if (!info) return;
    if (reason.trim().length < 3) {
      setError('Say why first. It goes in the audit log.');
      return;
    }
    const name = `${user.firstName} ${user.lastName}`;
    const deleting = deleteOld && !!info.linkedAccount;
    const oldAccount = info.linkedAccount?.email || 'the old account';
    const fate = deleting
      ? `${oldAccount} will be DELETED: it cannot sign in again, and this cannot be undone.`
      : `${oldAccount} will be signed out.`;
    const question = action === 'unlink'
      ? `Unlink ${name} from their sign-in account? ${info.linkedAccount ? fate : ''}`
      : `Link ${name} to the account for ${accountEmail}? ${info.linkedAccount ? fate : ''}`;
    if (!confirm(question.trim())) return;

    setError('');
    setBusy(true);
    try {
      const response = await authFetch('/api/admin/account-link', {
        method: 'POST',
        body: JSON.stringify({
          userId: user.id,
          action,
          expectedAuthUid: info.record.authUid,
          accountEmail: action === 'relink' ? accountEmail : undefined,
          reason: reason.trim(),
          deleteOldAccount: deleting,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The change failed');
      const warnings: string[] = data.warnings || [];
      setNotice([
        action === 'unlink' ? 'Unlinked.' : 'Linked.',
        data.oldAccountDeleted ? 'The old account was deleted.' : '',
        ...warnings,
      ].filter(Boolean).join(' '));
      setReason('');
      setDeleteOld(false);
      setInfo(await fetchLinkInfo(user.id));
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'The change failed');
    } finally {
      setBusy(false);
    }
  }

  const record = info?.record;
  const candidate = info?.candidate;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="p-6 space-y-4">
          <div>
            <h2 className="text-2xl font-display">Sign-in account</h2>
            <p className="text-sm text-text/70">
              {user.firstName} {user.lastName}
            </p>
          </div>

          {error && (
            <div className="p-3 bg-red-100 border border-red-400 text-red-700 rounded">{error}</div>
          )}
          {notice && (
            <div className="p-3 bg-green-100 border border-green-400 text-green-700 rounded">{notice}</div>
          )}

          {loading ? (
            <p className="text-sm text-text/60">Loading...</p>
          ) : record ? (
            <>
              <section className="space-y-2">
                <h3 className="font-ui font-semibold">Linked now</h3>
                {!record.authUid && (
                  <p className="text-sm text-text/70">
                    Not linked. The member links their own account the first time they sign in
                    with a verified email that is on their record.
                  </p>
                )}
                {record.authUid && info?.linkedAccount && <AccountDetails account={info.linkedAccount} />}
                {(info?.linkedAccountWarnings ?? []).map((w) => (
                  <p key={w} className="text-sm p-2 bg-amber-50 border border-amber-300 text-amber-900 rounded">{w}</p>
                ))}
                {record.authUid && !info?.linkedAccount && (
                  <p className="text-sm text-text/70">
                    Linked to an account that no longer exists ({record.authUid}). The member&apos;s next
                    verified sign-in replaces it.
                  </p>
                )}
              </section>

              {record.isYou ? (
                <p className="text-sm text-text/70">
                  This is your own record. Another admin has to change its sign-in link.
                </p>
              ) : (
                <>
                  <section className="space-y-2">
                    <label className="block text-sm font-ui font-semibold" htmlFor="link-reason">
                      Reason (kept in the audit log)
                    </label>
                    <input
                      id="link-reason"
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      className="input"
                      maxLength={500}
                      placeholder="e.g. account was not created by this member"
                    />
                    {info?.linkedAccount && (
                      <label className="flex items-start gap-2 text-sm font-ui">
                        <input
                          type="checkbox"
                          checked={deleteOld}
                          onChange={(e) => setDeleteOld(e.target.checked)}
                          className="mt-1"
                        />
                        <span>
                          Also delete the old sign-in account ({info.linkedAccount.email || info.linkedAccount.uid}).
                          Do this when it isn&apos;t the member&apos;s: unlinking alone leaves it able to sign in,
                          and it keeps the address. Cannot be undone.
                        </span>
                      </label>
                    )}
                  </section>

                  {record.authUid && (
                    <section className="space-y-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => change('unlink')}
                        className="px-4 py-2 bg-red-100 border-2 border-red-400 text-red-700 rounded-lg hover:bg-red-500 hover:text-white transition-all font-ui font-semibold disabled:opacity-50"
                      >
                        Unlink this account
                      </button>
                      <p className="text-xs text-text/60">
                        Signs that account out (or deletes it, if ticked above). The member can then
                        sign in with a verified email on their record and is linked again.
                      </p>
                    </section>
                  )}

                  <section className="space-y-2 border-t pt-4">
                    <h3 className="font-ui font-semibold">Link a different account</h3>
                    {record.emails.length === 0 ? (
                      <p className="text-sm text-text/70">This record has no email address.</p>
                    ) : (
                      <>
                        <p className="text-xs text-text/60">
                          Only an account whose verified email is one of this member&apos;s addresses
                          can be linked.
                        </p>
                        <div className="flex gap-2">
                          <select
                            value={accountEmail}
                            onChange={(e) => {
                              setAccountEmail(e.target.value);
                              setInfo((prev) => (prev ? { ...prev, candidate: undefined, candidateProblem: null } : prev));
                            }}
                            className="input flex-1"
                          >
                            {record.emails.map((email) => (
                              <option key={email} value={email}>{email}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={busy || !accountEmail}
                            onClick={checkCandidate}
                            className="btn-outline"
                          >
                            Find account
                          </button>
                        </div>
                        {candidate === null && (
                          <p className="text-sm text-text/70">No sign-in account uses that address.</p>
                        )}
                        {candidate && <AccountDetails account={candidate} />}
                        {candidate && info?.candidateProblem && (
                          <p className="text-sm text-red-700">{info.candidateProblem}</p>
                        )}
                        {candidate && !info?.candidateProblem && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => change('relink')}
                            className="btn-primary"
                          >
                            Link this account
                          </button>
                        )}
                      </>
                    )}
                  </section>
                </>
              )}
            </>
          ) : null}

          <div className="flex justify-end pt-2">
            <button type="button" onClick={onClose} className="btn-outline">
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
