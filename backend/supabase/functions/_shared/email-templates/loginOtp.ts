import {
  renderBrandedEmail,
  escapeHtml,
  COLOR_TOKENS,
  type BrandedEmailOutput,
} from './layout.ts';

export interface LoginOtpEmailInput {
  /** Six-digit verification code. */
  code: string;
  /** Friendly recipient name (full_name or fallback to email). */
  recipientName: string;
  /** TTL of the code in minutes. Defaults to 10. */
  expiresInMinutes?: number;
}

/**
 * Email sent by request-email-otp. The 6-digit code is rendered in a big
 * letter-spaced badge so it's unmissable in the inbox preview and easy
 * to read off a phone screen while typing on a laptop.
 */
export function renderLoginOtpEmail(input: LoginOtpEmailInput): BrandedEmailOutput {
  const ttl = input.expiresInMinutes ?? 10;
  const code = input.code;

  // Inline OTP badge — kept here rather than in layout.ts because no other
  // template needs this exact element. Letter-spacing helps the eye chunk
  // the digits while reading.
  const codeHtml = `
    <div style="margin:1rem 0 1.25rem;padding:0.85rem 1rem;background:${COLOR_TOKENS.bluePale};border:1px solid ${COLOR_TOKENS.border};border-radius:4px;text-align:center;">
      <div style="font-size:0.78rem;color:${COLOR_TOKENS.textMuted};letter-spacing:0.08em;text-transform:uppercase;margin-bottom:0.25rem;">Your verification code</div>
      <div style="font-family:'Courier New',Courier,monospace;font-size:2rem;font-weight:700;letter-spacing:0.4rem;color:${COLOR_TOKENS.blueDark};">${escapeHtml(code)}</div>
    </div>`;

  return renderBrandedEmail({
    subject: `Your sign-in code: ${code}`,
    preheader: `Use ${code} to finish signing in. The code expires in ${ttl} minutes.`,
    heading: 'Your sign-in code',
    intro: [
      `Hi ${input.recipientName},`,
      `Use the code below to finish signing in to your account.`,
    ],
    rawHtml: codeHtml,
    rawText: `Verification code: ${code}`,
    body: [
      `The code expires in ${ttl} minutes.`,
    ],
    footnote: `If you didn't try to sign in, you can ignore this email — your account is safe and no action is required.`,
  });
}
