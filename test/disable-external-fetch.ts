// Unit tests mock ports/SDKs or explicitly replace this with in-memory fetch.
// An accidentally unmocked provider request must fail locally, never leave CI.
globalThis.fetch = jest.fn(() =>
  Promise.reject(new Error('External fetch is disabled in unit tests.')),
);
