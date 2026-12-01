import type { Metadata } from 'next';
import ForecastEntry from '@/src/components/forecast-entry';
export const metadata: Metadata = { title: 'Supply forecast · Wasatch Cycle Works', description: 'Forecast bike demand and review inventory, component shortages and purchasing needs.' };
export default function SupplyChainPage() { return <ForecastEntry/>; }
