export const SYNTHETIC: Record<'cbe' | 'telebirr', { lines: string[]; reference: string; amountMinor: number; qr: string | null }>;
export function receiptImage(o?: { provider?: 'cbe' | 'telebirr'; format?: 'png' | 'jpeg' | 'webp'; scale?: number; rotate?: number; qr?: string | null; lines?: string[] }): Promise<Uint8Array>;
export function receiptPdf(o?: { provider?: 'cbe' | 'telebirr'; mode?: 'text' | 'scanned' | 'encrypted' | 'pages' | 'bomb'; pages?: number; mb?: number }): Promise<Uint8Array>;
/** A raster-only one-page PDF (no text layer) from JPEG bytes. */
export function imagePdf(jpeg: Uint8Array): Uint8Array;
