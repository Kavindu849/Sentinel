import {
  renderBrandedEmail,
  escapeHtml,
  appBaseUrl,
  COLOR_TOKENS,
  type BrandedEmailOutput,
} from './layout.ts';

export interface BorrowApprovedEmailInput {
  /** Member's full name. Falls back to "there" if blank. */
  fullName: string | null;
  /** Catalog item title. */
  title: string;
  /** Catalog item author, may be null for reference items etc. */
  author: string | null;
  /** Library that holds the copy. */
  libraryName: string;
}

/**
 * Email sent when a staff member approves a borrow request. The member
 * still needs to physically collect the copy from the library — staff
 * will issue a copy and the borrow_transactions row gets created at that
 * point. This email tells the member their reservation is ready.
 */
export function renderBorrowApprovedEmail(
  input: BorrowApprovedEmailInput,
): BrandedEmailOutput {
  const greetingName = input.fullName?.trim() || 'there';
  const titleAuthor = input.author
    ? `${input.title} — ${input.author}`
    : input.title;

  const itemHtml = `
    <div style="margin:1rem 0 1.25rem;padding:0.85rem 1rem;background:${COLOR_TOKENS.bluePale};border:1px solid ${COLOR_TOKENS.border};border-radius:4px;">
      <div style="font-size:0.78rem;color:${COLOR_TOKENS.textMuted};letter-spacing:0.08em;text-transform:uppercase;margin-bottom:0.25rem;">Reserved for you</div>
      <div style="color:${COLOR_TOKENS.blueDark};font-size:1.05rem;font-weight:700;line-height:1.35;">${escapeHtml(input.title)}</div>
      ${input.author ? `<div style="color:${COLOR_TOKENS.textMuted};font-size:0.95rem;margin-top:0.15rem;">${escapeHtml(input.author)}</div>` : ''}
      <div style="color:${COLOR_TOKENS.text};font-size:0.9rem;margin-top:0.4rem;">at ${escapeHtml(input.libraryName)}</div>
    </div>`;

  const itemText = `Reserved for you: ${titleAuthor} at ${input.libraryName}`;

  return renderBrandedEmail({
    subject: `Your borrow request was approved`,
    preheader: `${input.title} is ready to collect at ${input.libraryName}.`,
    heading: 'Your borrow request was approved',
    intro: [
      `Hi ${greetingName},`,
      `Good news — your request to borrow the item below has been approved.`,
    ],
    rawHtml: itemHtml,
    rawText: itemText,
    cta: { label: 'View my borrows', url: `${appBaseUrl()}/app/my-borrows` },
    body: [
      `Please visit ${input.libraryName} to collect your copy. Bring your library access code with you so staff can issue the copy under your account.`,
    ],
    footnote: `If you no longer need this item, you can cancel your reservation by replying to this email or contacting the library directly.`,
  });
}
