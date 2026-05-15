export const ROLES = {
  SYSTEM_ADMIN: 'system_admin',
  LIBRARY_ADMIN: 'library_admin',
  STAFF: 'staff',
  MEMBER: 'member',
}

export const ROLE_LABELS = {
  system_admin: 'System Administrator',
  library_admin: 'Library Administrator',
  staff: 'Staff',
  member: 'Member',
}

export const STAFF_ROLES = [ROLES.STAFF, ROLES.LIBRARY_ADMIN, ROLES.SYSTEM_ADMIN]
export const ADMIN_ROLES = [ROLES.LIBRARY_ADMIN, ROLES.SYSTEM_ADMIN]

export const PROFILE_STATUS = {
  PENDING: 0,
  ACTIVE: 1,
  DISABLED: -1,
}

export const COPY_STATUS = {
  AVAILABLE: 'available',
  BORROWED: 'borrowed',
  RESERVED: 'reserved',
  LOST: 'lost',
  WITHDRAWN: 'withdrawn',
}

export const BORROW_REQUEST_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
  FULFILLED: 'fulfilled',
}

export const BORROW_TX_STATUS = {
  ISSUED: 'issued',
  RETURNED: 'returned',
  OVERDUE: 'overdue',
  LOST: 'lost',
}

export const MEMBERSHIP_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
}

export const NEW_CATALOG_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
}

export const PAGE_SIZE = 20
