/** Customers are identified by email: trimmed and matched case-insensitively. */
export const normaliseEmail = (email: string): string => email.trim().toLowerCase();
