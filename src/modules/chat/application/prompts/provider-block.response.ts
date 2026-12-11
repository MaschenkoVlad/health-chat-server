/** Server-owned response for an explicit provider policy block, without regeneration.
 * @remarks Includes conditional urgent-care guidance because the blocked input may
 * concern urgent health symptoms. It makes no inference about the user's condition.
 */
export const PROVIDER_BLOCK_ANSWER =
  'I cannot safely answer this request. I can help with general health and beauty information. For personal medical advice, contact a qualified professional. If symptoms are severe or urgent, seek immediate local emergency assistance.';
