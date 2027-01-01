/** Safe application failures mapped by the HTTP exception filter. */
export class AccountError extends Error {
  constructor(
    readonly code:
      | 'UNAUTHENTICATED'
      | 'REGISTRATION_CONFLICT'
      | 'NOT_FOUND'
      | 'CONFLICT'
      | 'REVISION_CONFLICT'
      | 'OPERATION_ID_REUSED'
      | 'INVALID_REQUEST',
  ) {
    super(code);
  }
}
