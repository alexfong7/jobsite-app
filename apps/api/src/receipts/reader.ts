/**
 * Optional receipt reading (founder decision 4: a paid add-on behind an adapter).
 *
 * Receipt capture, review and printing work fully without this. A reader only offers
 * suggestions (vendor, date, total) that a person accepts or ignores at review. To add a
 * provider later, implement ReceiptReader and select it with RECEIPT_READER; nothing else changes.
 * No provider is connected: none has been approved.
 */
export interface ExtractedReceipt {
  vendor?: string;
  receiptDate?: string;   // YYYY-MM-DD
  totalCents?: number;
  taxCents?: number;
  confidence?: number;    // 0..1
  provider: string;
}

export interface ReceiptReader {
  readonly name: string;
  readonly enabled: boolean;
  read(image: Buffer, contentType: string): Promise<ExtractedReceipt | null>;
}

export const noReader: ReceiptReader = { name: 'none', enabled: false, read: async () => null };

export function createReceiptReader(name = process.env.RECEIPT_READER || 'none'): ReceiptReader {
  if (name === 'none') return noReader;
  throw new Error(`Unknown RECEIPT_READER "${name}". No receipt reading provider is configured in this build.`);
}
