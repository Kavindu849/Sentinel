import { renderBrandedEmail, type BrandedEmailOutput } from './layout.ts';

export interface MembershipRejectedEmailInput {
  /** Recipient name. Falls back to "there" inside the template if blank. */
  fullName: string | null;
  /** Library the applicant applied to. */
  libraryName: string;
  /** Optional staff-provided reason. Trimmed, may be empty. */
  reason?: string | null;
}

/**
 * Email sent by reject-membership. We include the reason if staff
 * provided one so the applicant knows what to address before re-applying.
 */
export function renderMembershipRejectedEmail(
  input: MembershipRejectedEmailInput,
): BrandedEmailOutput {
  const greetingName = input.fullName?.trim() || 'there';
  const trimmedReason = input.reason?.trim() ?? '';

  const intro: string[] = [
    `Hi ${greetingName},`,
    `Thank you for your interest in joining ${input.libraryName}. After review, we're unable to approve your membership application at this time.`,
  ];
  if (trimmedReason) {
    intro.push(`Reason provided: ${trimmedReason}`);
  }

  return renderBrandedEmail({
    subject: `Update on your ${input.libraryName} membership application`,
    preheader: `Your membership application was not approved.`,
    heading: 'Membership application update',
    intro,
    body: [
      `If you believe this was a mistake or you'd like to address the reason above and re-apply, please contact ${input.libraryName} directly.`,
    ],
    footnote: `Thank you for your interest in our library service.`,
  });
}
