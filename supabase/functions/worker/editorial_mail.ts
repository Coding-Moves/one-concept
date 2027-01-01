export type MailBatch = {
  id: string;
  recipient_email: string;
  subject: string;
  body: string;
};

export type MailConfig = {
  enabled: boolean;
  environment: string;
  testRecipients: ReadonlySet<string>;
  dashboardOrigin: string;
  allowedOrigins: ReadonlySet<string>;
  from: string;
  resendApiKey?: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
};

export type MailOutcome = {
  state: 'sent' | 'pending' | 'failed';
  code: string | null;
};

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const RESEND_URL = 'https://api.resend.com/emails';
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ALLOWED_SUBJECTS = new Set([
  'One Concept: assigned lessons to review',
  'One Concept: low lesson supply alert',
]);

function hasResend(config: MailConfig): boolean {
  return typeof config.resendApiKey === 'string' && config.resendApiKey.trim().length > 0;
}

function hasGmail(config: MailConfig): boolean {
  return Boolean(config.clientId && config.clientSecret && config.refreshToken);
}

export function mailSetupStatus(config: MailConfig): string {
  if (!config.enabled) return 'disabled';
  try {
    const url = new URL(config.dashboardOrigin);
    if (url.protocol !== 'https:' || url.username || url.password || url.search ||
        url.hash || url.pathname !== '/' ||
        config.dashboardOrigin.replace(/\/$/, '') !== url.origin ||
        !config.allowedOrigins.has(url.origin)) {
      return 'dashboard_setup_required';
    }
  } catch { return 'dashboard_setup_required'; }
  if ((!hasResend(config) && !hasGmail(config)) || !EMAIL.test(config.from)) {
    return 'sender_setup_required';
  }
  if (config.environment !== 'production' && config.testRecipients.size === 0) {
    return 'test_recipients_required';
  }
  return 'ready';
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.slice(offset, offset + 8192));
  }
  return btoa(binary);
}

function encoded(value: string): string {
  return base64(new TextEncoder().encode(value));
}

function htmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] ?? char);
}

function reviewLink(line: string, origin: string): boolean {
  try {
    const url = new URL(line);
    const params = url.searchParams;
    if (url.origin !== origin || url.pathname !== '/' || url.hash) return false;
    if (Array.from(params.keys()).length === 1 && params.get('view') === 'queue') return true;
    return Array.from(params.keys()).length === 3 &&
      params.get('view') === 'review' && params.get('kind') === 'revisions' &&
      UUID.test(params.get('id') ?? '');
  } catch { return false; }
}

function renderHtml(body: string, origin: string, liveLinks = true, subject = ''): string {
  let number = 0;
  const isLowSupply = subject === 'One Concept: low lesson supply alert';
  const heading = isLowSupply
    ? 'Topics running low on lessons'
    : 'Lessons ready for your review';
  const buttonLabel = (index: number) =>
    isLowSupply ? 'Open review queue' : `Open assigned lesson ${index}`;
  const footerNote = isLowSupply
    ? 'Topic counts update automatically as lessons are drafted, reviewed, and published.'
    : 'Assignments can change after this email is sent. The review workspace always shows their current status.';
  const content = body.split(/\r?\n/).filter(Boolean).map(line => {
    const safe = htmlEscape(line);
    if (!liveLinks || !reviewLink(line, origin)) {
      return `<p style="margin:0 0 12px;color:#526078;font-size:15px;line-height:1.6;">${safe}</p>`;
    }
    number++;
    return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:12px 0 22px;">` +
      `<tr><td align="center" bgcolor="#4F46E5" style="border-radius:6px;">` +
      `<a href="${safe}" style="display:inline-block;padding:12px 20px;border:1px solid #4F46E5;border-radius:6px;background:#4F46E5;color:#FFFFFF;font-size:15px;font-weight:bold;line-height:1.4;text-decoration:none;">${buttonLabel(number)}</a>` +
      `</td></tr></table>`;
  }).join('\n');
  const iconUrl = `${htmlEscape(origin)}/one-concept-icon.png`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
    `<body style="margin:0;padding:0;background-color:#F3F5FA;">` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F3F5FA" style="font-family:Arial,Helvetica,sans-serif;">` +
    `<tr><td align="center" style="padding:32px 16px;">` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#FFFFFF" style="max-width:560px;table-layout:fixed;border:1px solid #E2E8F0;">` +
    `<tr><td bgcolor="#171923" style="padding:28px 30px;">` +
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>` +
    `<td width="48" valign="middle" style="width:48px;"><img src="${iconUrl}" width="48" height="48" alt="One Concept" style="display:block;width:48px;height:48px;border:0;border-radius:12px;"></td>` +
    `<td valign="middle" style="padding-left:16px;">` +
    `<p style="margin:0;color:#FFFFFF;font-size:25px;font-weight:bold;letter-spacing:-0.7px;line-height:1.2;">One Concept.</p>` +
    `<p style="margin:5px 0 0;color:#CBD5E1;font-size:12px;line-height:1.4;">by <a href="https://codingmoves.com/products/" style="color:#CBD5E1;text-decoration:underline;">Coding Moves</a></p>` +
    `</td></tr></table></td></tr>` +
    `<tr><td style="padding:32px 30px 34px;">` +
    `<h1 style="margin:0 0 18px;color:#171923;font-size:26px;font-weight:bold;letter-spacing:-0.5px;line-height:1.25;">${heading}</h1>` +
    `${content}</td></tr>` +
    `<tr><td bgcolor="#F8FAFC" style="padding:24px 30px;border-top:1px solid #E2E8F0;">` +
    `<p style="margin:0;color:#64748B;font-size:13px;line-height:1.6;">${footerNote}</p>` +
    `</td></tr></table></td></tr></table></body></html>`;
}

function rawMessage(batch: MailBatch, config: MailConfig): string {
  const boundary = `one-concept-${batch.id}`;
  const domain = config.from.split('@')[1];
  const staging = config.environment !== 'production';
  const body = staging
    ? `STAGING DELIVERY TEST. No action needed; review links below are inactive.\n\n${batch.body}`
    : batch.body;
  const mime = [
    `From: ${config.from}`, `To: ${batch.recipient_email}`, `Subject: ${batch.subject}`,
    `Message-ID: <${batch.id}@${domain}>`, 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '', encoded(body),
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    encoded(renderHtml(body, config.dashboardOrigin.replace(/\/$/, ''), !staging, batch.subject)),
    `--${boundary}--`, '',
  ].join('\r\n');
  return base64(new TextEncoder().encode(mime)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sendViaResend(
  fetcher: typeof fetch, batch: MailBatch, config: MailConfig,
): Promise<MailOutcome> {
  const staging = config.environment !== 'production';
  const body = staging
    ? `STAGING DELIVERY TEST. No action needed; review links below are inactive.\n\n${batch.body}`
    : batch.body;
  const html = renderHtml(body, config.dashboardOrigin.replace(/\/$/, ''), !staging, batch.subject);
  try {
    const response = await fetcher(RESEND_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.resendApiKey}`,
        'content-type': 'application/json',
        'Idempotency-Key': `editorial-batch-${batch.id}`,
      },
      body: JSON.stringify({
        from: config.from,
        to: [batch.recipient_email],
        subject: batch.subject,
        text: body,
        html,
      }),
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    if (response.ok) {
      const payload: unknown = await response.json();
      return typeof payload === 'object' && payload !== null &&
        typeof (payload as Record<string, unknown>).id === 'string' &&
        (payload as Record<string, string>).id.length > 0
        ? { state: 'sent', code: null } : { state: 'failed', code: 'delivery_unknown' };
    }
    if (response.status === 429) return { state: 'pending', code: 'provider_temporary' };
    if (response.status === 401 || response.status === 403) {
      return { state: 'failed', code: 'sender_authorization' };
    }
    return response.status >= 500
      ? { state: 'failed', code: 'delivery_unknown' }
      : { state: 'failed', code: 'provider_rejected' };
  } catch {
    return { state: 'failed', code: 'delivery_unknown' };
  }
}

export async function sendEditorialMail(
  fetcher: typeof fetch, batch: MailBatch, config: MailConfig,
): Promise<MailOutcome> {
  if (mailSetupStatus(config) !== 'ready' || !UUID.test(batch.id) ||
      !EMAIL.test(batch.recipient_email) || !ALLOWED_SUBJECTS.has(batch.subject) ||
      batch.body.length > 50000) return { state: 'failed', code: 'setup_blocked' };
  if (config.environment !== 'production' &&
      !config.testRecipients.has(batch.recipient_email.toLowerCase())) {
    return { state: 'failed', code: 'staging_blocked' };
  }
  if (hasResend(config)) return sendViaResend(fetcher, batch, config);

  let access: string;
  try {
    const tokenResponse = await fetcher(TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: config.clientId,
        client_secret: config.clientSecret, refresh_token: config.refreshToken }),
      signal: AbortSignal.timeout(10000), redirect: 'error',
    });
    if (!tokenResponse.ok) return tokenResponse.status === 429 || tokenResponse.status >= 500
      ? { state: 'pending', code: 'provider_temporary' }
      : { state: 'failed', code: 'sender_authorization' };
    const payload: unknown = await tokenResponse.json();
    access = typeof payload === 'object' && payload !== null &&
      typeof (payload as Record<string, unknown>).access_token === 'string'
      ? (payload as Record<string, string>).access_token : '';
    if (!access) return { state: 'failed', code: 'sender_authorization' };
  } catch { return { state: 'pending', code: 'provider_temporary' }; }

  try {
    const response = await fetcher(SEND_URL, {
      method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
      body: JSON.stringify({ raw: rawMessage(batch, config) }),
      signal: AbortSignal.timeout(10000), redirect: 'error',
    });
    if (response.ok) {
      const payload: unknown = await response.json();
      return typeof payload === 'object' && payload !== null &&
        typeof (payload as Record<string, unknown>).id === 'string' &&
        (payload as Record<string, string>).id.length > 0
        ? { state: 'sent', code: null } : { state: 'failed', code: 'delivery_unknown' };
    }
    let temporary = response.status === 429;
    if (response.status === 403) {
      try {
        const payload = await response.json() as { error?: { errors?: Array<{ reason?: string }> } };
        temporary = (payload.error?.errors ?? []).some(item =>
          ['rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded'].includes(item.reason ?? ''));
      } catch { /* An unreadable 403 is a rejection. */ }
    }
    return response.status >= 500 ? { state: 'failed', code: 'delivery_unknown' }
      : temporary ? { state: 'pending', code: 'provider_temporary' }
      : { state: 'failed', code: 'provider_rejected' };
  } catch { return { state: 'failed', code: 'delivery_unknown' }; }
}
