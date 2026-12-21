export const MAX_LOGO_BYTES = 1024 * 1024;

/** Only raster data produced by the upload flow or an existing HTTPS image. */
export function validAgencyLogo(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  if (value.startsWith('data:')) {
    if (value.length > MAX_LOGO_BYTES * 4 / 3 + 64) return false;
    const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || match[2].length % 4 !== 0) return false;
    const data = Buffer.from(match[2], 'base64');
    if (data.length > MAX_LOGO_BYTES || data.toString('base64') !== match[2]) return false;
    if (match[1] === 'png') return data.length >= 24 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    if (match[1] === 'jpeg') return data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    if (match[1] === 'gif') return data.length >= 13 && ['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6));
    return data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
  }
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}
