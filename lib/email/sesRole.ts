/**
 * Amazon SES as a role the site signs in to with Vercel's short-lived identity
 * token, so no mail password and no access key is stored anywhere.
 *
 *   SES_ROLE_ARN  the role. Its trust policy names one Vercel project.
 *   SES_REGION    the SES region; otherwise read from SMTP_HOST.
 *
 * A sign-in lasts a quarter of an hour and is kept until shortly before it
 * ends. The message is sent through SES's API, signed by lib/email/sesApi.ts.
 * docs/keyless.md sets the role up.
 */
import { regionFromSmtpHost, sesAccessFromEnv, sesReader, sigV4, type AwsCredentials, type SesAccess } from './sesApi.ts';

export interface SesRole {
  arn: string;
  region: string;
}

const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,128}$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
const SESSION_SECONDS = 900;
/** Sign in again this long before the old sign-in ends, so no send starts on one about to expire. */
const REFRESH_MARGIN_MS = 2 * 60_000;
const SIGN_IN_TIMEOUT_MS = 5000;
const SEND_TIMEOUT_MS = 20_000;

/** The role when it is set, null when it is not; throws when it is set wrong. */
export function sesRoleFromEnv(env: Record<string, string | undefined>): SesRole | null {
  const arn = env.SES_ROLE_ARN?.trim();
  if (!arn) return null;
  if (!ROLE_ARN.test(arn)) throw new Error('SES_ROLE_ARN must look like arn:aws:iam::<account>:role/<name>');
  const region = env.SES_REGION?.trim() || regionFromSmtpHost(env.SMTP_HOST);
  if (!region || !REGION.test(region)) throw new Error('SES_ROLE_ARN needs SES_REGION, for example us-east-1');
  return { arn, region };
}

export interface RoleDeps {
  fetch?: typeof fetch;
  token?: () => Promise<string>;
  now?: () => Date;
}

const vercelToken = async () => (await import('@vercel/oidc')).getVercelOidcToken();

let cached: { arn: string; credentials: AwsCredentials; endsAt: number } | null = null;

/** Forgets the kept sign-in; for tests. */
export function resetRoleCredentials(): void {
  cached = null;
}

interface SignInAnswer {
  AssumeRoleWithWebIdentityResponse?: {
    AssumeRoleWithWebIdentityResult?: {
      Credentials?: { AccessKeyId?: string; SecretAccessKey?: string; SessionToken?: string; Expiration?: number | string };
    };
  };
  Error?: { Code?: string };
}

/** Credentials for the role. An error names what Amazon answered, never the token. */
export async function roleCredentials(role: SesRole, deps: RoleDeps = {}): Promise<AwsCredentials> {
  const now = (deps.now ?? (() => new Date()))().getTime();
  if (cached && cached.arn === role.arn && cached.endsAt - REFRESH_MARGIN_MS > now) return cached.credentials;

  const body = new URLSearchParams({
    Action: 'AssumeRoleWithWebIdentity',
    Version: '2011-06-15',
    RoleArn: role.arn,
    RoleSessionName: 'family-directory',
    DurationSeconds: String(SESSION_SECONDS),
    WebIdentityToken: await (deps.token ?? vercelToken)(),
  });
  const res = await (deps.fetch ?? fetch)(`https://sts.${role.region}.amazonaws.com/`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(SIGN_IN_TIMEOUT_MS),
  });
  const answer = (await res.json().catch(() => ({}))) as SignInAnswer;
  const given = answer.AssumeRoleWithWebIdentityResponse?.AssumeRoleWithWebIdentityResult?.Credentials;
  if (!res.ok || !given?.AccessKeyId || !given.SecretAccessKey || !given.SessionToken) {
    throw new Error(`Amazon refused the sign-in as SES_ROLE_ARN: ${answer.Error?.Code ?? `HTTP ${res.status}`}`);
  }
  const credentials: AwsCredentials = {
    accessKeyId: given.AccessKeyId,
    secretAccessKey: given.SecretAccessKey,
    sessionToken: given.SessionToken,
  };
  // Seconds since 1970 in the JSON answer; a date in text is read too.
  const ends = typeof given.Expiration === 'number' ? given.Expiration * 1000 : Date.parse(given.Expiration ?? '');
  cached = { arn: role.arn, credentials, endsAt: Number.isFinite(ends) ? ends : now + SESSION_SECONDS * 1000 };
  return credentials;
}

/** The SES reader the environment allows: as the role when it is set, else with the read-only key. */
export function sesAccess(env: Record<string, string | undefined>, deps: RoleDeps = {}): SesAccess {
  const role = sesRoleFromEnv(env);
  if (!role) return sesAccessFromEnv(env, deps.fetch);
  return { reader: sesReader({ region: role.region, credentials: () => roleCredentials(role, deps), fetch: deps.fetch }), region: role.region };
}

/** Sends one built message through SES as the role. */
export async function sendAsRole(
  role: SesRole,
  message: { from: string; to: string[]; raw: Buffer },
  deps: RoleDeps = {}
): Promise<{ messageId: string }> {
  const credentials = await roleCredentials(role, deps);
  const signed = sigV4({
    method: 'POST',
    host: `email.${role.region}.amazonaws.com`,
    path: '/v2/email/outbound-emails',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      FromEmailAddress: message.from,
      Destination: { ToAddresses: message.to },
      Content: { Raw: { Data: message.raw.toString('base64') } },
    }),
    region: role.region,
    service: 'ses',
    ...credentials,
    now: (deps.now ?? (() => new Date()))(),
  });
  const res = await (deps.fetch ?? fetch)(signed.url, {
    method: 'POST',
    headers: signed.headers,
    body: signed.body,
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!res.ok) {
    // The type only: Amazon's message can carry the account's number.
    const type = (res.headers.get('x-amzn-errortype') ?? '').split(':')[0];
    throw new Error(`Amazon SES refused the message: ${type || `HTTP ${res.status}`}`);
  }
  const answer = (await res.json()) as { MessageId?: string };
  return { messageId: answer.MessageId ?? '' };
}
