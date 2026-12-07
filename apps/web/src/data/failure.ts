/** What a callable said went wrong, in its own words where it gave any. */
export function failureMessage(error: unknown, fallback: string): string {
  // The SDK tacks the HTTP status on the end, as in "That date is not valid. [400]".
  const message = (error as { message?: string } | null)?.message?.replace(/\s*\[\d{3}\]$/, '');
  // "internal" is what the SDK reports when the function itself fell over.
  return message && message.toLowerCase() !== 'internal' ? message : fallback;
}
