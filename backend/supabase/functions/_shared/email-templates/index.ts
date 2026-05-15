// Barrel re-export for every email template. Edge functions should import
// rendering helpers from this single entry point so the underlying file
// layout can be reorganised later without churning every call site.
export {
  renderBrandedEmail,
  escapeHtml,
  appBaseUrl,
  appName,
  COLOR_TOKENS,
  EMAIL_FONT_STACK,
} from './layout.ts';
export type { BrandedEmailInput, BrandedEmailOutput } from './layout.ts';

export { renderInvitationEmail } from './invitation.ts';
export { renderLoginOtpEmail } from './loginOtp.ts';
export { renderMembershipApprovedEmail } from './membershipApproved.ts';
export { renderMembershipRejectedEmail } from './membershipRejected.ts';
export { renderBorrowApprovedEmail } from './borrowApproved.ts';
export { renderBorrowRejectedEmail } from './borrowRejected.ts';
export { renderCatalogSuggestionApprovedEmail } from './catalogSuggestionApproved.ts';
export { renderCatalogSuggestionRejectedEmail } from './catalogSuggestionRejected.ts';
