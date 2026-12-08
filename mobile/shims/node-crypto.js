// The parts of node:crypto that shared code touches. Passwords aren't used in the phone app.
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export function randomBytes(n) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return { toString: (enc) => (enc === 'hex' ? hex(b) : btoa(String.fromCharCode(...b))) };
}
export function scryptSync() { throw new Error('Passwords are not used in the phone app.'); }
export function timingSafeEqual(a, b) { return a.length === b.length && a.every((x, i) => x === b[i]); }
export function createHash() { throw new Error('Not available in the phone app.'); }
export default { randomBytes, scryptSync, timingSafeEqual, createHash };
