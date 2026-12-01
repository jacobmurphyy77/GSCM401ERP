import type { Metadata } from 'next';
import PhoneBarcodeScanner from '@/src/components/phone-barcode-scanner';
export const metadata: Metadata = { title: 'Phone scanner · Wasatch Cycle Works', robots: { index: false, follow: false } };
export default function PhoneScannerPage() { return <PhoneBarcodeScanner/>; }
