import type { Metadata } from 'next';
import SupplyChainLab from '@/src/components/supply-chain-lab';
export const metadata: Metadata = { title: 'Supply-chain lab · Wasatch Cycle Works', description: 'An interactive supply-chain simulator. Adjust demand, materials, assembly capacity and distribution, and follow the impact on customer service and cash.' };
export default function SupplyChainPage() { return <SupplyChainLab/>; }
