/**
 * 96 random bits in hexadecimal. crypto.randomUUID() does not exist on a page served over plain HTTP,
 * such as a phone that opens the development server by its address.
 */
export function createRandomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}
