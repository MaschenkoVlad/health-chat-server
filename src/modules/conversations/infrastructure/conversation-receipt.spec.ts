import { operationFingerprint } from './conversation-receipt';

const rename = {
  operationId: '20000000-0000-4000-8000-000000000002',
  kind: 'rename',
  conversationId: '30000000-0000-4000-8000-000000000001',
  expectedRevision: 3,
  title: 'Evening routine',
} as const;

describe('receipt fingerprints', () => {
  it('keeps existing receipts comparable across releases and key reordering', () => {
    const { title, operationId, expectedRevision, conversationId, kind } =
      rename;
    const fingerprint = operationFingerprint(rename);
    expect(fingerprint).toBe(
      'ce1ce5f4ac95c7e97494eda5c9a15bccab736d6ba81ac475c5e8f27537b87ff3',
    );
    expect(
      operationFingerprint({
        title,
        operationId,
        expectedRevision,
        conversationId,
        kind,
      }),
    ).toBe(fingerprint);
  });

  it('distinguishes every semantic argument, including internal whitespace and case', () => {
    const { operationId, conversationId, expectedRevision, title } = rename;
    const remove = {
      kind: 'delete',
      operationId,
      conversationId,
      expectedRevision,
    } as const;
    const fingerprints = [
      operationFingerprint(rename),
      operationFingerprint({ ...rename, title: 'Evening  routine' }),
      operationFingerprint({ ...rename, title: title.toUpperCase() }),
      operationFingerprint({ ...rename, expectedRevision: 4 }),
      operationFingerprint({ ...rename, conversationId: operationId }),
      operationFingerprint({ kind: 'create', operationId, title }),
      operationFingerprint(remove),
      operationFingerprint({ ...remove, conversationId: operationId }),
      operationFingerprint({ ...remove, expectedRevision: 4 }),
    ];
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });
});
