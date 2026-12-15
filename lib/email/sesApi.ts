/**
 * A read-only window on Amazon SES's v2 API, for the test send's delivery
 * check (lib/email/deliveryCheck.ts): the account-level suppression list,
 * an identity's DKIM state, and whether the account is out of the sandbox.
 * With SES_ROLE_ARN set the role reads them (lib/email/sesRole.ts) and the
 * key below is not needed.
 *
 * Without the role the app SENDS through SES's SMTP interface (lib/email/smtp.ts). The SMTP
 * password is derived one-way from an IAM secret key, so it cannot sign an
 * API call. This needs its own key, and only reads:
 *   SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY  an IAM user allowed
 *     ses:ListSuppressedDestinations, ses:GetEmailIdentity, ses:GetAccount
 *   SES_REGION  optional; otherwise read from SMTP_HOST
 *     (email-smtp.<region>.amazonaws.com)
 * Not the AWS_* names: Vercel reserves those for its own runtime.
 * Without them the check says the suppression list was not checked.
 *
 * Requests are signed here with Signature Version 4 (node:crypto) rather
 * than pulling in the AWS SDK for three GET calls. sigV4 is tested against
 * AWS's published example in tests/unit/mailer-delivery-check.test.ts.
 *
 * Pure apart from the injected fetch, so tests/unit can run it.
 */

import { createHash, createHmac } from 'node:crypto';

/** encodeURIComponent, plus the four characters it leaves that SigV4 wants encoded. */
export function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const sha256Hex = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();

export interface SigV4Request {
  method: string;
  host: string;
  /** The path as sent: each segment already encoded once. */
  path: string;
  /** Raw (unencoded) query parameters. */
  query?: Array<[string, string]>;
  /** Extra headers to sign and send (host and x-amz-date are added). */
  headers?: Record<string, string>;
  body?: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** With a role's short-lived credentials: sent and signed like any header. */
  sessionToken?: string;
  now: Date;
}

/** A key's two halves, with the third part a signed-in role adds. */
export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/** The URL, headers and body of a request signed with AWS Signature Version 4. */
export function sigV4(req: SigV4Request): { url: string; headers: Record<string, string>; body?: string; signature: string } {
  const amzDate = req.now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const date = amzDate.slice(0, 8);
  const query = (req.query ?? [])
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  // Every service but S3 encodes the (already encoded) path segments again.
  const canonicalPath = req.path.split('/').map(rfc3986).join('/') || '/';
  const headers: Record<string, string> = { host: req.host, 'x-amz-date': amzDate };
  if (req.sessionToken) headers['x-amz-security-token'] = req.sessionToken;
  for (const [name, value] of Object.entries(req.headers ?? {})) headers[name.toLowerCase()] = value;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [req.method, canonicalPath, query, canonicalHeaders, signedHeaders, sha256Hex(req.body ?? '')].join('\n');
  const scope = `${date}/${req.region}/${req.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${req.secretAccessKey}`, date), req.region), req.service), 'aws4_request');
  const signature = createHmac('sha256', key).update(stringToSign, 'utf8').digest('hex');
  const sent: Record<string, string> = { ...headers };
  delete sent.host; // fetch sets it from the URL, to the same value
  sent.authorization = `AWS4-HMAC-SHA256 Credential=${req.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { url: `https://${req.host}${req.path}${query ? `?${query}` : ''}`, headers: sent, body: req.body, signature };
}

/** Why an SES call did not answer: no permission, a key AWS refused, or anything else. */
export class SesApiError extends Error {
  kind: 'denied' | 'bad-key' | 'failed';
  constructor(kind: 'denied' | 'bad-key' | 'failed', message: string) {
    super(message);
    this.name = 'SesApiError';
    this.kind = kind;
  }
}

export interface SuppressedAddress {
  email: string;
  /** BOUNCE or COMPLAINT. */
  reason: string;
}

export interface SesIdentity {
  /** SUCCESS, PENDING, FAILED, TEMPORARY_FAILURE or NOT_STARTED. */
  dkimStatus?: string;
  dkimSigning?: boolean;
  verified?: boolean;
  /** A custom MAIL FROM domain set up and verified, so SPF lines up with the From domain. */
  mailFromVerified?: boolean;
}

export interface SesAccount {
  /** False: still in the sandbox, which delivers only to verified addresses. */
  productionAccess: boolean;
  sendingEnabled: boolean;
}

/** What the delivery check reads from SES. */
export interface SesReader {
  /** The account's suppression list, paged until done, `maxPages`, or `deadline` (epoch ms). */
  listSuppressed(deadline: number): Promise<{ addresses: SuppressedAddress[]; complete: boolean }>;
  /** null when SES has no such identity. */
  getIdentity(identity: string): Promise<SesIdentity | null>;
  getAccount(): Promise<SesAccount>;
}

export type SesAccess =
  | { reader: SesReader; region: string }
  /** not-ses: SMTP is not SES and no key is set. no-key: SES over SMTP, no API key. */
  | { missing: 'not-ses' | 'no-key' | 'no-region' };

/** "us-east-1" from "email-smtp.us-east-1.amazonaws.com". */
export function regionFromSmtpHost(host: string | undefined): string | null {
  const match = /^email-smtp(?:-fips)?\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com$/i.exec((host ?? '').trim());
  return match ? match[1].toLowerCase() : null;
}

const ERROR_KINDS: Array<[RegExp, SesApiError['kind']]> = [
  [/AccessDenied/i, 'denied'],
  [/UnrecognizedClient|InvalidClientTokenId|SignatureDoesNotMatch|InvalidSignature|MissingAuthenticationToken|ExpiredToken|IncompleteSignature/i, 'bad-key'],
];

const REQUEST_TIMEOUT_MS = 3000;

export function sesReader(options: {
  region: string;
  /** A key, or a role signed in to when it is needed. */
  credentials: AwsCredentials | (() => Promise<AwsCredentials>);
  fetch?: typeof fetch;
  now?: () => Date;
  maxPages?: number;
}): SesReader {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const host = `email.${options.region}.amazonaws.com`;

  /** The parsed body, or null for a 404 / NotFoundException. Throws SesApiError otherwise. */
  async function get(path: string, query: Array<[string, string]> = []): Promise<Record<string, unknown> | null> {
    let credentials: AwsCredentials;
    try {
      credentials = typeof options.credentials === 'function' ? await options.credentials() : options.credentials;
    } catch (error) {
      throw new SesApiError('bad-key', error instanceof Error ? error.message : 'sign-in');
    }
    const signed = sigV4({ method: 'GET', host, path, query, region: options.region, service: 'ses', ...credentials, now: now() });
    let res: Response;
    try {
      res = await doFetch(signed.url, { method: 'GET', headers: signed.headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      throw new SesApiError('failed', error instanceof Error ? error.name : 'network');
    }
    if (res.ok) return (await res.json()) as Record<string, unknown>;
    // The error type only: the message can carry the account's ARN.
    let type = (res.headers.get('x-amzn-errortype') ?? '').split(':')[0];
    if (!type) {
      try {
        const body = (await res.json()) as { __type?: unknown; code?: unknown };
        type = String(body.__type ?? body.code ?? '');
      } catch {
        type = '';
      }
    }
    if (res.status === 404 || /NotFound/i.test(type)) return null;
    const kind = ERROR_KINDS.find(([pattern]) => pattern.test(type))?.[1] ?? 'failed';
    throw new SesApiError(kind, type || `HTTP ${res.status}`);
  }

  return {
    async listSuppressed(deadline) {
      const addresses: SuppressedAddress[] = [];
      let token: string | undefined;
      for (let page = 0; page < (options.maxPages ?? 5); page++) {
        if (Date.now() >= deadline) return { addresses, complete: false };
        const query: Array<[string, string]> = [['PageSize', '1000']];
        if (token) query.push(['NextToken', token]);
        const body = await get('/v2/email/suppression/addresses', query);
        const items = Array.isArray(body?.SuppressedDestinationSummaries) ? body.SuppressedDestinationSummaries : [];
        for (const item of items as Array<{ EmailAddress?: unknown; Reason?: unknown }>) {
          if (typeof item?.EmailAddress === 'string') {
            addresses.push({ email: item.EmailAddress.trim().toLowerCase(), reason: String(item.Reason ?? '') });
          }
        }
        token = typeof body?.NextToken === 'string' && body.NextToken ? body.NextToken : undefined;
        if (!token) return { addresses, complete: true };
      }
      return { addresses, complete: false };
    },
    async getIdentity(identity) {
      const body = await get(`/v2/email/identities/${rfc3986(identity)}`);
      if (!body) return null;
      const dkim = (body.DkimAttributes ?? {}) as { Status?: unknown; SigningEnabled?: unknown };
      const mailFrom = (body.MailFromAttributes ?? {}) as { MailFromDomainStatus?: unknown };
      return {
        dkimStatus: typeof dkim.Status === 'string' ? dkim.Status : undefined,
        dkimSigning: typeof dkim.SigningEnabled === 'boolean' ? dkim.SigningEnabled : undefined,
        verified: typeof body.VerifiedForSendingStatus === 'boolean' ? body.VerifiedForSendingStatus : undefined,
        mailFromVerified: mailFrom.MailFromDomainStatus === 'SUCCESS',
      };
    },
    async getAccount() {
      const body = (await get('/v2/email/account')) ?? {};
      return { productionAccess: body.ProductionAccessEnabled === true, sendingEnabled: body.SendingEnabled !== false };
    },
  };
}

/** The SES reader the environment allows, or why there is none. */
export function sesAccessFromEnv(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): SesAccess {
  const accessKeyId = env.SES_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.SES_SECRET_ACCESS_KEY?.trim();
  const smtpRegion = regionFromSmtpHost(env.SMTP_HOST);
  if (!accessKeyId || !secretAccessKey) return { missing: smtpRegion ? 'no-key' : 'not-ses' };
  const region = env.SES_REGION?.trim() || smtpRegion;
  if (!region) return { missing: 'no-region' };
  return { reader: sesReader({ region, credentials: { accessKeyId, secretAccessKey }, fetch: fetchImpl }), region };
}
