/** Safe application failures mapped by the HTTP exception filter. */
export class AccountError extends Error {
  constructor(
    readonly code:
      | 'UNAUTHENTICATED'
      | 'REGISTRATION_CONFLICT'
      | 'NOT_FOUND'
      | 'CONFLICT'
      | 'INVALID_REQUEST',
  ) {
    super(code);
  }
}
