# Email templates

Branded HTML/plain-text templates for every transactional email the system sends.
The shared visual shell mirrors the website's gov-blue theme defined in
`frontend/src/styles.css`, so emails look like an extension of the app.

## Layout

```
email-templates/
  layout.ts                shared HTML/text shell (header crest, body card, CTA button, footer)
  invitation.ts            staff invitation
  loginOtp.ts              login MFA 6-digit code
  membershipApproved.ts    applicant onboarded with their access code
  membershipRejected.ts    applicant rejected (with optional reason)
  borrowApproved.ts        book ready to collect
  borrowRejected.ts        borrow request declined (with optional reason)
  passwordReset.html       paste-in template for the Supabase dashboard
  index.ts                 barrel re-export
```

## How to use

Each `*.ts` template module exports a single render function that takes a
typed input and returns `{ subject, text, html }`:

```ts
import { renderInvitationEmail } from '../_shared/email-templates/index.ts';
import { sendEmail } from '../_shared/email.ts';

const { subject, text, html } = renderInvitationEmail({
  acceptUrl: 'https://app.example.com/accept-invite?token=...',
  organisation: 'Colombo Public Library',
  roleLabel: 'Staff',
});

await sendEmail({ to: 'recipient@example.com', subject, text, html });
```

`renderBrandedEmail` (in `layout.ts`) is the shared wrapper. New templates
should be thin shims that pick the heading/intro/CTA copy and delegate
all rendering to `renderBrandedEmail`.

## Where each template is wired

| Template                      | Edge function                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| `renderInvitationEmail`       | `invite-staff/index.ts`                                                                  |
| `renderLoginOtpEmail`         | `request-email-otp/index.ts`                                                             |
| `renderMembershipApprovedEmail` | `approve-membership/index.ts`                                                          |
| `renderMembershipRejectedEmail` | `reject-membership/index.ts`                                                           |
| `renderBorrowApprovedEmail`   | `approve-borrow-request/index.ts` (when `action === 'approve'`)                          |
| `renderBorrowRejectedEmail`   | `approve-borrow-request/index.ts` (when `action === 'reject'`)                           |

## Password reset (Supabase-managed)

The password-recovery email is sent by Supabase Auth itself when the
front-end calls `supabase.auth.resetPasswordForEmail(...)`. We can't
replace the body from an edge function — instead, the branded HTML lives
in `passwordReset.html` and must be pasted into the Supabase dashboard:

1. Open Supabase dashboard → Authentication → Email Templates → **Reset Password**.
2. Switch the body to **HTML** (or **HTML source**) view.
3. Paste the contents of [`passwordReset.html`](./passwordReset.html).
4. Subject line: `Reset your Municipal Library password`.
5. Save.

The template uses Supabase's standard substitution tokens — `{{ .ConfirmationURL }}`,
`{{ .Email }}`, `{{ .SiteURL }}` — which Supabase substitutes server-side
before the email is sent. Don't escape these.

## Previewing locally

Templates are pure functions, so the easiest way to preview is to write a
tiny Deno script:

```ts
import { renderInvitationEmail } from './invitation.ts';

const { subject, html } = renderInvitationEmail({
  acceptUrl: 'http://localhost:5173/accept-invite?token=preview',
  organisation: 'Colombo Public Library',
  roleLabel: 'Library Administrator',
});

console.log(subject);
await Deno.writeTextFile('/tmp/preview.html', html);
```

…then open `/tmp/preview.html` in a browser.

## Editing tips

- All visual styling must be **inline** on the element (`style="..."`).
  Email clients strip `<style>` tags and class selectors.
- Use `escapeHtml()` from `layout.ts` for any user-supplied content
  before interpolating it into HTML — never trust `full_name`, `reason`, etc.
- Keep the plain-text counterpart in sync with the HTML — many spam
  filters compare them, and screen readers prefer the text/plain part.
- Re-use the colour tokens (`COLOR_TOKENS`) and font stack
  (`EMAIL_FONT_STACK`) from `layout.ts` so visuals stay consistent.

## Switching from SMTP to Supabase-managed delivery later

If you'd rather have Supabase Auth's mailer send these (for example by
adopting `auth.admin.inviteUserByEmail` or moving the OTP into a Supabase
"magic link"), the HTML in each template module can be pasted into the
matching template slot in the Supabase dashboard's Authentication →
Email Templates UI, with Supabase's own `{{ . }}` substitution tokens
swapped in for the placeholder values.
