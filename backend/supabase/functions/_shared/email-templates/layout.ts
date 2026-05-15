// Shared HTML/text shell for every transactional email we send through SMTP.
// Visual style mirrors the website's gov-blue theme defined in
// frontend/src/styles.css so the emails look like an extension of the app.
//
// Usage:
//   import { renderBrandedEmail } from '../_shared/email-templates/index.ts';
//   const { subject, text, html } = renderBrandedEmail({ ... });
//   await sendEmail({ to, subject, text, html });
//
// Implementation notes:
// - Inline styles only. Email clients (Gmail, Outlook, Apple Mail) strip
//   <style> tags and class selectors, so anything visual must be on the
//   element itself.
// - The plain-text counterpart is generated alongside the HTML so spam
//   filters see both, and clients without HTML support still get the
//   message.
// - The preheader is a 0px-height hidden div at the very top of the body
//   that inboxes use as the row-preview line. Without it the preview
//   would be the first visible line ("Hi,...") which is rarely useful.

const COLORS = {
  blue: '#0b3d91',
  blueDark: '#062a66',
  bluePale: '#e6edf7',
  gold: '#b8860b',
  text: '#1f2937',
  textMuted: '#4b5563',
  border: '#cbd5e1',
  bg: '#f8fafc',
  bgAlt: '#ffffff',
} as const;

const FONT_STACK =
  "'Segoe UI', Tahoma, 'Helvetica Neue', Arial, sans-serif";

const APP_BASE_URL = (() => {
  try {
    return Deno.env.get('APP_BASE_URL') ?? 'http://localhost:5173';
  } catch {
    return 'http://localhost:5173';
  }
})();

const APP_NAME = 'Municipal Library';

/** HTML-escape a string so it's safe to drop into email body text. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface BrandedEmailInput {
  /** Subject line — passed through to the caller; the layout doesn't render it but accepts it for symmetry. */
  subject: string;
  /** Hidden inbox-preview text shown in the row before the user opens the email. */
  preheader?: string;
  /** Big H1 inside the body card. */
  heading: string;
  /** One paragraph or an array of paragraphs rendered before the CTA. Each entry is a single paragraph. */
  intro: string | string[];
  /** Optional call-to-action button. Rendered as an inline-block <a>. */
  cta?: { label: string; url: string };
  /** Optional additional paragraphs rendered after the CTA. Same shape as intro. */
  body?: string | string[];
  /** Optional small print rendered under the body card (e.g. "If you didn't try to sign in..."). */
  footnote?: string;
  /** Optional pre-rendered HTML to inject in the card (for things like an OTP-code badge). Caller is responsible for escaping. */
  rawHtml?: string;
  /** Plain-text counterpart of `rawHtml` so the text version stays useful when rawHtml is provided. */
  rawText?: string;
}

export interface BrandedEmailOutput {
  subject: string;
  html: string;
  text: string;
}

function asArray(v: string | string[] | undefined): string[] {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

function renderParagraphsHtml(paragraphs: string[]): string {
  return paragraphs
    .map((p) => `<p style="margin:0 0 1rem;color:${COLORS.text};font-size:1rem;line-height:1.55;">${escapeHtml(p)}</p>`)
    .join('');
}

function renderParagraphsText(paragraphs: string[]): string {
  return paragraphs.join('\n\n');
}

/**
 * Render a fully-branded transactional email. Returns `{ subject, html, text }`
 * suitable for passing straight into sendEmail().
 */
export function renderBrandedEmail(input: BrandedEmailInput): BrandedEmailOutput {
  const intro = asArray(input.intro);
  const body = asArray(input.body);

  const ctaHtml = input.cta
    ? `
        <p style="margin:1.25rem 0;">
          <a href="${input.cta.url}" style="display:inline-block;padding:0.7rem 1.25rem;background:${COLORS.blue};color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-family:${FONT_STACK};">${escapeHtml(input.cta.label)}</a>
        </p>
        <p style="margin:0 0 1rem;color:${COLORS.textMuted};font-size:0.85rem;line-height:1.5;">If the button above doesn't work, copy and paste this link into your browser:<br><a href="${input.cta.url}" style="color:${COLORS.blue};word-break:break-all;">${escapeHtml(input.cta.url)}</a></p>`
    : '';

  const preheader = input.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;color:transparent;visibility:hidden;opacity:0;">${escapeHtml(input.preheader)}</div>`
    : '';

  const footnote = input.footnote
    ? `<p style="margin:1.5rem 0 0;color:${COLORS.textMuted};font-size:0.85rem;line-height:1.5;">${escapeHtml(input.footnote)}</p>`
    : '';

  const rawHtml = input.rawHtml ?? '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(input.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.bg};font-family:${FONT_STACK};color:${COLORS.text};">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.bg};">
  <tr>
    <td align="center" style="padding:1.5rem 1rem;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="background:${COLORS.blue};border-bottom:4px solid ${COLORS.gold};padding:1rem 1.25rem;border-radius:4px 4px 0 0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="vertical-align:middle;width:52px;">
                  <div style="width:44px;height:44px;border:2px solid ${COLORS.gold};border-radius:50%;text-align:center;line-height:40px;color:#ffffff;font-size:0.85rem;font-weight:700;letter-spacing:0.05em;background:rgba(255,255,255,0.08);">ML</div>
                </td>
                <td style="vertical-align:middle;padding-left:0.75rem;">
                  <div style="color:#ffffff;font-size:1.1rem;font-weight:700;line-height:1.1;">${escapeHtml(APP_NAME)}</div>
                  <div style="color:rgba(255,255,255,0.85);font-size:0.85rem;line-height:1.1;">Network of public libraries</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="background:${COLORS.bgAlt};border:1px solid ${COLORS.border};border-top:none;padding:1.75rem 1.5rem;border-radius:0 0 4px 4px;">
            <h1 style="margin:0 0 1rem;color:${COLORS.blueDark};font-size:1.4rem;line-height:1.2;font-family:${FONT_STACK};">${escapeHtml(input.heading)}</h1>
            ${renderParagraphsHtml(intro)}
            ${rawHtml}
            ${ctaHtml}
            ${renderParagraphsHtml(body)}
            ${footnote}
          </td>
        </tr>
        <tr>
          <td style="background:${COLORS.blueDark};color:#e5e7eb;font-size:0.8rem;padding:0.85rem 1.25rem;border-radius:0 0 4px 4px;text-align:center;font-family:${FONT_STACK};">
            <div>You're receiving this email because you have an account or pending request with ${escapeHtml(APP_NAME)}.</div>
            <div style="margin-top:0.4rem;"><a href="${APP_BASE_URL}" style="color:#ffffff;text-decoration:underline;">${escapeHtml(APP_BASE_URL)}</a></div>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  const textParts: string[] = [];
  textParts.push(`${APP_NAME}`);
  textParts.push('='.repeat(APP_NAME.length));
  textParts.push('');
  textParts.push(input.heading);
  if (intro.length) textParts.push(renderParagraphsText(intro));
  if (input.rawText) textParts.push(input.rawText);
  if (input.cta) {
    textParts.push(`${input.cta.label}:`);
    textParts.push(input.cta.url);
  }
  if (body.length) textParts.push(renderParagraphsText(body));
  if (input.footnote) textParts.push(input.footnote);
  textParts.push('');
  textParts.push(`— ${APP_NAME}`);
  textParts.push(APP_BASE_URL);
  const text = textParts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';

  // Post-process: strip trailing whitespace from every line and collapse
  // runs of blank lines. The HTML template literal above contains
  // indented placeholders like `${ctaHtml}` and `${footnote}` that, when
  // empty, leave lines containing only whitespace. denomailer's SMTP
  // transport encodes such lines as quoted-printable `=20` sequences,
  // and some receivers (Gmail Web in particular) render the marker
  // literally instead of decoding it back to a space, which surfaces as
  // visible `=20` text in the email body. Trimming end-of-line
  // whitespace before handing the body to denomailer eliminates the
  // artifact at the source.
  const cleanedHtml = html
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');

  return { subject: input.subject, html: cleanedHtml, text };
}

/** Where the deployed site lives. Useful for templates that need to build deep links. */
export function appBaseUrl(): string {
  return APP_BASE_URL;
}

export function appName(): string {
  return APP_NAME;
}

/** Helpers re-used by per-template modules that want a styled inline highlight. */
export const COLOR_TOKENS = COLORS;
export const EMAIL_FONT_STACK = FONT_STACK;
