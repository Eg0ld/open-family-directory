'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { authFetch } from '@/lib/api-client';
import { isEnabled } from '@/family.config';
import { TREE_PATH } from '@/lib/screens';

type Address = { street: string; city: string; state: string; zip: string; country: string };

interface OwnMember {
  id: string;
  firstName: string;
  middleName: string;
  lastName: string;
  maidenName: string;
  previousName: string;
  birthDate: string;
  birthPlace: string;
  email: string;
  phone: string;
  cell: string;
  address: Address;
  passedAway: boolean;
  hideFromMap: boolean;
}

interface OwnDetails {
  account: { firstName: string; lastName: string; email: string; mailingList: boolean };
  member: OwnMember | null;
}

type MemberForm = Omit<OwnMember, 'id' | 'passedAway' | 'hideFromMap'>;

const TEXT_FIELDS: { key: Exclude<keyof MemberForm, 'address'>; label: string; type?: string; required?: boolean; autoComplete?: string }[] = [
  { key: 'firstName', label: 'First name', required: true, autoComplete: 'given-name' },
  { key: 'middleName', label: 'Middle name', autoComplete: 'additional-name' },
  { key: 'lastName', label: 'Last name', required: true, autoComplete: 'family-name' },
  { key: 'maidenName', label: 'Maiden name' },
  { key: 'previousName', label: 'Previous last name' },
  { key: 'birthDate', label: 'Date of birth', type: 'date', autoComplete: 'bday' },
  { key: 'birthPlace', label: 'Place of birth' },
];

const CONTACT_FIELDS: { key: 'email' | 'phone' | 'cell'; label: string; type: string; autoComplete: string }[] = [
  { key: 'email', label: 'Email shown in the directory', type: 'email', autoComplete: 'email' },
  { key: 'phone', label: 'Phone', type: 'tel', autoComplete: 'tel' },
  { key: 'cell', label: 'Cell', type: 'tel', autoComplete: 'tel' },
];

const ADDRESS_FIELDS: { key: keyof Address; label: string; autoComplete: string }[] = [
  { key: 'street', label: 'Street', autoComplete: 'street-address' },
  { key: 'city', label: 'City', autoComplete: 'address-level2' },
  { key: 'state', label: 'Province or state', autoComplete: 'address-level1' },
  { key: 'zip', label: 'Postal or ZIP code', autoComplete: 'postal-code' },
  { key: 'country', label: 'Country', autoComplete: 'country-name' },
];

function formOf(member: OwnMember): MemberForm {
  const { id: _id, passedAway: _p, hideFromMap: _h, ...rest } = member;
  return { ...rest, address: { ...member.address } };
}

/** Only the fields the member changed, so a value shown from their account is not copied unasked. */
function changedFields(before: MemberForm, after: MemberForm): Partial<MemberForm> {
  const out: Partial<MemberForm> = {};
  for (const key of Object.keys(after) as (keyof MemberForm)[]) {
    if (key === 'address') {
      if (ADDRESS_FIELDS.some(({ key: k }) => after.address[k] !== before.address[k])) out.address = after.address;
    } else if (after[key] !== before[key]) {
      out[key] = after[key];
    }
  }
  return out;
}

/**
 * My details (/me): a member's own family record and account. The server
 * (app/api/me/route.ts, lib/users/self-edit.ts) decides what may change;
 * this screen shows only those fields. It does not reload the family data
 * itself: that reload swaps every screen for the loading screen, so the
 * header does it when the member leaves My details (Dashboard).
 */
export default function MyDetails() {
  const [details, setDetails] = useState<OwnDetails | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<MemberForm | null>(null);
  const [mailingList, setMailingList] = useState(true);
  const [showOnMap, setShowOnMap] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);

  function apply(next: OwnDetails) {
    setDetails(next);
    setForm(next.member ? formOf(next.member) : null);
    setMailingList(next.account.mailingList);
    setShowOnMap(!next.member?.hideFromMap);
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await authFetch('/api/me');
        const body = await response.json();
        if (cancelled) return;
        if (!response.ok) throw new Error(body.error || 'Could not load your details.');
        apply(body as OwnDetails);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Could not load your details.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!details) return;
    setSaving(true);
    setErrors([]);
    setSaved(false);
    try {
      const payload: { member?: Partial<MemberForm>; account?: { mailingList: boolean } } = {};
      if (form && details.member && !details.member.passedAway) {
        const member = changedFields(formOf(details.member), form);
        if (Object.keys(member).length) payload.member = member;
      }
      if (mailingList !== details.account.mailingList) payload.account = { mailingList };
      const mapChange =
        isEnabled('map') && details.member && !details.member.passedAway && showOnMap === details.member.hideFromMap;
      if (!payload.member && !payload.account && !mapChange) {
        setSaved(true);
        return;
      }
      let next: OwnDetails = details;
      if (payload.member || payload.account) {
        const response = await authFetch('/api/me', { method: 'PUT', body: JSON.stringify(payload) });
        const body = await response.json();
        if (!response.ok) {
          setErrors(Array.isArray(body.errors) && body.errors.length ? body.errors : [body.error || 'Could not save.']);
          return;
        }
        next = body as OwnDetails;
      }
      if (mapChange) {
        // The same switch the map screen has; the server resolves which member is "me".
        const response = await authFetch('/api/family/map-visibility', {
          method: 'POST',
          body: JSON.stringify({ hidden: !showOnMap }),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          setErrors([body.error || 'Could not change whether you show on the map.']);
          return;
        }
        if (next.member) next = { ...next, member: { ...next.member, hideFromMap: !showOnMap } };
      }
      apply(next);
      setSaved(true);
    } catch {
      setErrors(['Could not save. Check your connection and try again.']);
    } finally {
      setSaving(false);
    }
  }

  if (loadError) {
    return (
      <div className="max-w-2xl mx-auto card p-6" data-testid="my-details-error">
        <p className="text-red-700">{loadError}</p>
      </div>
    );
  }

  if (!details) {
    return (
      <div className="max-w-2xl mx-auto text-center py-12 text-text/60" data-testid="my-details-loading">
        Loading your details...
      </div>
    );
  }

  const member = details.member;
  const editable = Boolean(member && form && !member.passedAway);

  return (
    <form onSubmit={handleSubmit} className="max-w-2xl mx-auto space-y-6" data-testid="my-details">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <h2 className="text-3xl font-display text-primary">My details</h2>
        <Link href={TREE_PATH} className="inline-block py-2 text-sm text-text/60 hover:text-primary">
          Back to the family tree
        </Link>
      </div>

      <section className="card p-6 space-y-4" aria-labelledby="my-record">
        <h3 id="my-record" className="text-xl font-display">Your family record</h3>
        {!member && (
          <p className="text-text/70" data-testid="my-details-unlinked">
            Your account is not linked to a family record yet, so there is nothing to edit here. Ask an admin to link it.
          </p>
        )}
        {member?.passedAway && (
          <p className="text-text/70">This record is marked as someone who has passed away, so only an admin can change it.</p>
        )}
        {editable && form && (
          <>
            <p className="text-sm text-text/60">
              What you save here is what the family sees in the tree. Parents, spouses and other links between people are
              changed by an admin.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {TEXT_FIELDS.map(({ key, label, type, required, autoComplete }) => (
                <label key={key} className="block">
                  <span className="block text-sm font-ui font-semibold mb-2">
                    {label}
                    {required ? ' *' : ''}
                  </span>
                  <input
                    type={type ?? 'text'}
                    value={form[key]}
                    onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                    className="input"
                    required={required}
                    autoComplete={autoComplete}
                    data-testid={`me-${key}`}
                  />
                </label>
              ))}
            </div>

            <h4 className="text-lg font-display pt-2">Contact</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {CONTACT_FIELDS.map(({ key, label, type, autoComplete }) => (
                <label key={key} className="block">
                  <span className="block text-sm font-ui font-semibold mb-2">{label}</span>
                  <input
                    type={type}
                    value={form[key]}
                    onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                    className="input"
                    autoComplete={autoComplete}
                    data-testid={`me-${key}`}
                  />
                </label>
              ))}
            </div>

            <h4 className="text-lg font-display pt-2">Address</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {ADDRESS_FIELDS.map(({ key, label, autoComplete }) => (
                <label key={key} className={`block ${key === 'street' ? 'sm:col-span-2' : ''}`}>
                  <span className="block text-sm font-ui font-semibold mb-2">{label}</span>
                  <input
                    type="text"
                    value={form.address[key]}
                    onChange={(e) => setForm({ ...form, address: { ...form.address, [key]: e.target.value } })}
                    className="input"
                    autoComplete={autoComplete}
                    data-testid={`me-address-${key}`}
                  />
                </label>
              ))}
            </div>
            {isEnabled('map') && (
              <label className="flex items-center gap-3 min-h-10">
                <input
                  type="checkbox"
                  checked={showOnMap}
                  onChange={(e) => setShowOnMap(e.target.checked)}
                  className="h-5 w-5"
                  data-testid="me-show-on-map"
                />
                <span>Show me on the family map (your city only, never your street)</span>
              </label>
            )}
          </>
        )}
      </section>

      <section className="card p-6 space-y-4" aria-labelledby="my-account">
        <h3 id="my-account" className="text-xl font-display">Your account</h3>
        <div>
          <p className="text-sm font-ui font-semibold">You sign in as</p>
          <p className="text-text/80" data-testid="me-signin-email">{details.account.email}</p>
          <p className="text-sm text-text/60">To sign in with a different address, ask an admin.</p>
        </div>
        {isEnabled('email') && (
          <label className="flex items-center gap-3 min-h-10">
            <input
              type="checkbox"
              checked={mailingList}
              onChange={(e) => setMailingList(e.target.checked)}
              className="h-5 w-5"
              data-testid="me-mailing-list"
            />
            <span>Send me the monthly birthday email</span>
          </label>
        )}
      </section>

      {errors.length > 0 && (
        <div className="p-4 rounded-lg bg-red-100 border border-red-400 text-red-700" role="alert" data-testid="me-errors">
          {errors.map((e) => (
            <p key={e}>{e}</p>
          ))}
        </div>
      )}
      {saved && errors.length === 0 && (
        <p className="text-green-700" role="status" data-testid="me-saved">
          Saved.
        </p>
      )}

      <div className="flex justify-end">
        <button type="submit" className="btn-primary" disabled={saving} data-testid="me-save">
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </form>
  );
}
