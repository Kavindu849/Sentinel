import { renderBrandedEmail, type BrandedEmailOutput } from './layout.ts';

export interface InvitationEmailInput {
  /** Fully-qualified URL to /accept-invite with the token query param. */
  acceptUrl: string;
  /** Library name, or "Municipal Library" for system-admin invitations. */
  organisation: string;
  /** Human-readable role: "Staff", "Library Administrator", "System Administrator". */
  roleLabel: string;
}

/**
 * Email sent by the invite-staff edge function. Recipient sets their
 * password by clicking the CTA, which lands on /accept-invite?token=...
 */
export function renderInvitationEmail(input: InvitationEmailInput): BrandedEmailOutput {
  return renderBrandedEmail({
    subject: `You've been invited to join ${input.organisation}`,
    preheader: `Set your password to activate your ${input.roleLabel} account.`,
    heading: `You've been invited to join ${input.organisation}`,
    intro: [
      `You've been invited to join ${input.organisation} as ${input.roleLabel}.`,
      `Click the button below to set your password and activate your account.`,
    ],
    cta: { label: 'Accept invitation', url: input.acceptUrl },
    body: [
      `This invitation expires in 7 days. After it expires the administrator who invited you will need to send a fresh link.`,
    ],
    footnote: `If you weren't expecting this email, you can safely ignore it — your inbox will not receive any further messages.`,
  });
}
