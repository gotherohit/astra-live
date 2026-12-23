/** Settings a request also works without. Newer models rename or refuse some of them. */
const OPTIONAL = ['temperature', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'reasoning_effort', 'reasoning', 'include'];
const RENAMED: Record<string, string> = { max_tokens: 'max_completion_tokens' };

/** The same request without the setting that the model refused; null when that was not the problem. */
export function adaptRequest(body: Record<string, unknown>, status: number, error: string): Record<string, unknown> | null {
  if (status !== 400) return null;
  const message = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(error)?.[1] ?? error;
  if (!/unsupported|not supported|does not support|deprecated|unknown|unrecognized|not permitted|omit/i.test(message)) return null;
  const refused = OPTIONAL.find((name) => name in body && new RegExp(`(?:^|[^\\w])${name}(?:$|[^\\w])`).test(message));
  if (!refused) return null;
  const { [refused]: value, ...rest } = body;
  const newName = RENAMED[refused];
  // Claude requires max_tokens and has no other name for it.
  return newName && message.includes(newName) ? { ...rest, [newName]: value } : refused === 'max_tokens' ? null : rest;
}
