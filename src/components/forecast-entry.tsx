"use client";
import Link from 'next/link';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
export default function ForecastEntry() {
  const router = useRouter();
  useEffect(() => { router.replace('/employee/?workspace=supply-lab'); }, [router]);
  return <main className="forecast-entry"><h1>Supply forecast</h1><p role="status">Opening the employee forecast…</p><Link href="/employee/?workspace=supply-lab">Continue to the forecast →</Link></main>;
}
