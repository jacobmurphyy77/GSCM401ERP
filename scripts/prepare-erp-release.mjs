import {readFile,mkdir,writeFile} from 'node:fs/promises';
const root=new URL('../',import.meta.url),directory=new URL('supabase/migrations/',root);
const names=[
  '202611170004_bike_specific_components.sql','202611170005_operations_workflows.sql',
  '202611170006_model_part_pricing.sql','202611170007_purchase_order_dispatch.sql',
  '202611170008_connected_operations.sql','202611170009_inventory_receiving.sql',
  '202611300009_supplier_history_and_cost_trail.sql','202612010010_pos_stripe_payments.sql',
  '202612010011_erp_reconciliation.sql',
];
const sections=await Promise.all(names.map(async name=>{
  const source=await readFile(new URL(name,directory),'utf8');
  return `-- Source: supabase/migrations/${name}\n${source.replace(/^\s*(?:begin|commit);\s*$/gim,'')}`;
}));
await mkdir(new URL('supabase/rollout/',root),{recursive:true});
await writeFile(new URL('supabase/rollout/20261201_erp_upgrade.sql',root),
  '-- Wasatch Cycle Works: complete additive ERP upgrade.\n-- Requires the working foundation, retail parts and Stripe migrations 001-003.\n-- No reset or foundation reseed. The entire upgrade commits together.\n\nbegin;\n\n'+sections.join('\n\n')+"\n\nnotify pgrst, 'reload schema';\ncommit;\nselect 'ERP release ready' as status;\n");
console.log('Prepared atomic ERP upgrade 004-011 for the existing project.');
