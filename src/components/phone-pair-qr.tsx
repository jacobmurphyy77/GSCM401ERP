"use client";
import { useEffect, useState } from 'react';
/** Generated locally: pairing secrets never go to a third-party QR/image service. */
export function PhonePairQR({ value }: { value: string }) {
  const [qr, setQR] = useState<{ size: number; path: string } | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void import('@zxing/library').then(({ QRCodeWriter, BarcodeFormat, EncodeHintType }) => {
      const matrix = new QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 0, 0, new Map([[EncodeHintType.MARGIN, 4]]));
      let path = '';
      for (let y = 0; y < matrix.getHeight(); y++) for (let x = 0; x < matrix.getWidth();) {
        if (!matrix.get(x, y)) { x++; continue; } const first = x; while (x < matrix.getWidth() && matrix.get(x, y)) x++;
        path += `M${first} ${y}h${x - first}v1h-${x - first}z`;
      }
      if (current) setQR({ size: matrix.getWidth(), path });
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [value]);
  return qr ? <svg className="phone-pair-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="QR code to connect your phone scanner" shapeRendering="crispEdges"><rect width={qr.size} height={qr.size} fill="white"/><path d={qr.path} fill="#101820"/></svg> : <p role="status">{failed ? 'QR could not be generated. Use Copy phone link instead.' : 'Generating pairing QR…'}</p>;
}
