import { SMTPClient } from 'denomailer';

/**
 * Strip CR/LF (and stray nulls) from a string used in an SMTP header. Without
 * this, an attacker who can influence a `subject` value (e.g. via a library
 * name or member-supplied text that flows into a template) could inject
 * additional headers or even split the message via header-injection.
 */
function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n\u0000]+/g, ' ').trim();
}

/**
 * Minimal SMTP send wrapper.
 *
 * If SMTP_HOST/SMTP_USER/SMTP_PASSWORD/SMTP_FROM are configured, the message
 * is delivered via that provider. Otherwise the call resolves successfully
 * after logging *metadata only* — never the message body. The body would
 * frequently contain MFA codes or password-reset links, which we don't want
 * spilling into function-log retention if a deployment forgets to wire SMTP.
 * Set DEV_LOG_EMAIL_BODIES=true in a sandbox project to opt back in to
 * full-body logging for local debugging.
 */
export async function sendEmail(opts: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<void> {
  const host = Deno.env.get('SMTP_HOST');
  const port = Number(Deno.env.get('SMTP_PORT') ?? '587');
  const user = Deno.env.get('SMTP_USER');
  const password = Deno.env.get('SMTP_PASSWORD');
  const from = Deno.env.get('SMTP_FROM');
  const subject = sanitizeHeader(opts.subject);

  if (!host || !user || !password || !from) {
    const allowBodyLogging = Deno.env.get('DEV_LOG_EMAIL_BODIES') === 'true';
    if (allowBodyLogging) {
      console.warn(
        '[email] SMTP not configured — falling back to console delivery (DEV_LOG_EMAIL_BODIES=true).',
        `\n  to:      ${opts.to}`,
        `\n  subject: ${subject}`,
        `\n  body:\n${opts.text}`,
      );
    } else {
      console.warn(
        '[email] SMTP not configured — message NOT sent. Configure SMTP_* env vars',
        `or set DEV_LOG_EMAIL_BODIES=true to log message bodies (dev only).`,
        `\n  to:      ${opts.to}`,
        `\n  subject: ${subject}`,
      );
    }
    return;
  }

  const client = new SMTPClient({
    connection: {
      hostname: host,
      port,
      // Most modern transactional providers expose STARTTLS on 587 and TLS
      // on 465. denomailer auto-negotiates STARTTLS when tls=false on 587.
      tls: port === 465,
      auth: { username: user, password },
    },
  });

  try {
    await client.send({
      from,
      to: opts.to,
      subject,
      content: opts.text,
      html: opts.html,
    });
  } finally {
    await client.close();
  }
}
