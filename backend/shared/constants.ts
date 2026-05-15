export const ROLES = {
  SYSTEM_ADMIN: 'system_admin',
  LIBRARY_ADMIN: 'library_admin',
  STAFF: 'staff',
  MEMBER: 'member',
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

export const PROFILE_STATUS = {
  PENDING: 0,
  ACTIVE: 1,
  DISABLED: -1,
} as const;

export const COPY_STATUS = {
  AVAILABLE: 'available',
  BORROWED: 'borrowed',
  RESERVED: 'reserved',
  LOST: 'lost',
  WITHDRAWN: 'withdrawn',
} as const;

export const AUDIT = {
  TURNSTILE_VERIFIED: 'turnstile_verified',
  MEMBERSHIP_REQUEST_SUBMITTED: 'membership_request_submitted',
  MEMBERSHIP_APPROVED: 'membership_approved',
  MEMBERSHIP_REJECTED: 'membership_rejected',
  STAFF_INVITED: 'staff_invited',
  INVITATION_ACCEPTED: 'invitation_accepted',
  LIBRARY_CREATED: 'library_created',
  BORROW_REQUEST_SUBMITTED: 'borrow_request_submitted',
  BORROW_REQUEST_APPROVED: 'borrow_request_approved',
  BORROW_REQUEST_REJECTED: 'borrow_request_rejected',
  COPY_ISSUED: 'copy_issued',
  COPY_RETURNED: 'copy_returned',
  COPY_LOST: 'copy_lost',
  NEW_CATALOG_REQUEST_SUBMITTED: 'new_catalog_request_submitted',
  NEW_CATALOG_REQUEST_APPROVED: 'new_catalog_request_approved',
} as const;
