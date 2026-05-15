import {
  renderBrandedEmail,
  escapeHtml,
  appBaseUrl,
  COLOR_TOKENS,
  type BrandedEmailOutput,
} from './layout.ts';

export interface CatalogSuggestionApprovedEmailInput {
  /** Member's full name. Falls back to "there" if blank. */
  fullName: string | null;
  /** Suggested title (as the member typed it). */
  title: string;
  /** Optional author. */
  author: string | null;
  /** Library that approved the suggestion. */
  libraryName: string;
}

/**
 * Email sent when a staff member approves a member's catalog suggestion.
 * The library has now ordered / created the item; the member can request
 * to borrow it from the catalog as soon as a copy lands on the shelf.
 */
export function renderCatalogSuggestionApprovedEmail(
  input: CatalogSuggestionApprovedEmailInput,
): BrandedEmailOutput {
  const greetingName = input.fullName?.trim() || 'there';
  const titleAuthor = input.author
    ? `${input.title} — ${input.author}`
    : input.title;

  const itemHtml = `
    <div style="margin:1rem 0 1.25rem;padding:0.85rem 1rem;background:${COLOR_TOKENS.bluePale};border:1px solid ${COLOR_TOKENS.border};border-radius:4px;">
      <div style="font-size:0.78rem;color:${COLOR_TOKENS.textMuted};letter-spacing:0.08em;text-transform:uppercase;margin-bottom:0.25rem;">Suggested title</div>
      <div style="color:${COLOR_TOKENS.blueDark};font-size:1.05rem;font-weight:700;line-height:1.35;">${escapeHtml(input.title)}</div>
      ${input.author ? `<div style="color:${COLOR_TOKENS.textMuted};font-size:0.95rem;margin-top:0.15rem;">${escapeHtml(input.author)}</div>` : ''}
      <div style="color:${COLOR_TOKENS.text};font-size:0.9rem;margin-top:0.4rem;">at ${escapeHtml(input.libraryName)}</div>
    </div>`;

  const itemText = `Suggested title: ${titleAuthor} at ${input.libraryName}`;

  return renderBrandedEmail({
    subject: 'Your catalog suggestion was approved',
    preheader: `${input.libraryName} has approved your suggestion: ${input.title}.`,
    heading: 'Catalog suggestion approved',
    intro: [
      `Hi ${greetingName},`,
      `Great news — ${input.libraryName} has approved your suggested title and added it to the catalog.`,
    ],
    rawHtml: itemHtml,
    rawText: itemText,
    cta: { label: 'Find it in the catalog', url: `${appBaseUrl()}/app/catalog` },
    body: [
      `Once a physical copy reaches the shelves, you'll be able to request to borrow it from the catalog like any other item.`,
    ],
    footnote: 'Thanks for helping shape the library\'s collection.',
  });
}
