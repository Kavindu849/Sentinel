import {
  renderBrandedEmail,
  escapeHtml,
  appBaseUrl,
  COLOR_TOKENS,
  type BrandedEmailOutput,
} from './layout.ts';

export interface BorrowRejectedEmailInput {
  /** Member's full name. Falls back to "there" if blank. */
  fullName: string | null;
  /** Catalog item title. */
  title: string;
  /** Catalog item author, may be null. */
  author: string | null;
  /** Library that holds the copy. */
  libraryName: string;
  /** Optional rejection reason from staff. */
  reason?: string | null;
}

/**
 * Email sent when a staff member rejects a borrow request. Includes the
 * reason if one was provided so the member knows whether to re-apply
 * later or look for alternatives.
 */
export function renderBorrowRejectedEmail(
  input: BorrowRejectedEmailInput,
): BrandedEmailOutput {
  const greetingName = input.fullName?.trim() || 'there';
  const titleAuthor = input.author
    ? `${input.title} — ${input.author}`
    : input.title;
  const trimmedReason = input.reason?.trim() ?? '';

  const itemHtml = `
    <div style="margin:1rem 0 1.25rem;padding:0.85rem 1rem;background:${COLOR_TOKENS.bluePale};border:1px solid ${COLOR_TOKENS.border};border-radius:4px;">
      <div style="font-size:0.78rem;color:${COLOR_TOKENS.textMuted};letter-spacing:0.08em;text-transform:uppercase;margin-bottom:0.25rem;">Requested item</div>
      <div style="color:${COLOR_TOKENS.blueDark};font-size:1.05rem;font-weight:700;line-height:1.35;">${escapeHtml(input.title)}</div>
      ${input.author ? `<div style="color:${COLOR_TOKENS.textMuted};font-size:0.95rem;margin-top:0.15rem;">${escapeHtml(input.author)}</div>` : ''}
      <div style="color:${COLOR_TOKENS.text};font-size:0.9rem;margin-top:0.4rem;">at ${escapeHtml(input.libraryName)}</div>
    </div>`;

  const itemText = `Requested item: ${titleAuthor} at ${input.libraryName}`;

  const intro: string[] = [
    `Hi ${greetingName},`,
    `Unfortunately, your request to borrow the item below was not approved.`,
  ];
  if (trimmedReason) {
    intro.push(`Reason provided: ${trimmedReason}`);
  }

  return renderBrandedEmail({
    subject: `Update on your borrow request`,
    preheader: `Your borrow request for ${input.title} was not approved.`,
    heading: 'Borrow request update',
    intro,
    rawHtml: itemHtml,
    rawText: itemText,
    cta: { label: 'Browse the catalog', url: `${appBaseUrl()}/app/catalog` },
    body: [
      `You can browse other available items in the catalog or contact ${input.libraryName} directly if you'd like more detail.`,
    ],
    footnote: `Thank you for using the library service.`,
  });
}
