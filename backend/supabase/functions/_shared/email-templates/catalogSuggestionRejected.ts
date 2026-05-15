import {
  renderBrandedEmail,
  escapeHtml,
  appBaseUrl,
  COLOR_TOKENS,
  type BrandedEmailOutput,
} from './layout.ts';

export interface CatalogSuggestionRejectedEmailInput {
  /** Member's full name. Falls back to "there" if blank. */
  fullName: string | null;
  /** Suggested title. */
  title: string;
  /** Optional author. */
  author: string | null;
  /** Library that reviewed the suggestion. */
  libraryName: string;
  /** Optional rejection reason from staff. */
  reason?: string | null;
}

/**
 * Email sent when a staff member rejects a member's catalog suggestion.
 * Includes the reason if one was provided so the member knows whether to
 * suggest something else or seek the title elsewhere.
 */
export function renderCatalogSuggestionRejectedEmail(
  input: CatalogSuggestionRejectedEmailInput,
): BrandedEmailOutput {
  const greetingName = input.fullName?.trim() || 'there';
  const titleAuthor = input.author
    ? `${input.title} — ${input.author}`
    : input.title;
  const trimmedReason = input.reason?.trim() ?? '';

  const itemHtml = `
    <div style="margin:1rem 0 1.25rem;padding:0.85rem 1rem;background:${COLOR_TOKENS.bluePale};border:1px solid ${COLOR_TOKENS.border};border-radius:4px;">
      <div style="font-size:0.78rem;color:${COLOR_TOKENS.textMuted};letter-spacing:0.08em;text-transform:uppercase;margin-bottom:0.25rem;">Suggested title</div>
      <div style="color:${COLOR_TOKENS.blueDark};font-size:1.05rem;font-weight:700;line-height:1.35;">${escapeHtml(input.title)}</div>
      ${input.author ? `<div style="color:${COLOR_TOKENS.textMuted};font-size:0.95rem;margin-top:0.15rem;">${escapeHtml(input.author)}</div>` : ''}
      <div style="color:${COLOR_TOKENS.text};font-size:0.9rem;margin-top:0.4rem;">reviewed by ${escapeHtml(input.libraryName)}</div>
    </div>`;

  const itemText = `Suggested title: ${titleAuthor} (reviewed by ${input.libraryName})`;

  const intro: string[] = [
    `Hi ${greetingName},`,
    `Thanks for suggesting a new title. After review, ${input.libraryName} won't be adding this one to the catalog right now.`,
  ];
  if (trimmedReason) {
    intro.push(`Reason provided: ${trimmedReason}`);
  }

  return renderBrandedEmail({
    subject: 'Update on your catalog suggestion',
    preheader: `Your suggestion for ${input.title} was not added to the catalog.`,
    heading: 'Catalog suggestion update',
    intro,
    rawHtml: itemHtml,
    rawText: itemText,
    cta: { label: 'Browse the catalog', url: `${appBaseUrl()}/app/catalog` },
    body: [
      `You're welcome to suggest other titles any time — every suggestion helps the library understand member interest.`,
    ],
    footnote: 'Thank you for using the library service.',
  });
}
