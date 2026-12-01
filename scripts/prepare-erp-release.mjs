import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
const root=new URL('../',import.meta.url),directory=new URL('supabase/migrations/',root);
const names=(await readdir(directory)).filter(name=>/^2026\d{4}00(?:0[4-9]|1[01])_.*\.sql$/.test(name)).sort();
if(names.length!==8)throw new Error('The ERP release must contain migrations 004 through 011.');
const sections=await Promise.all(names.map(async name=>{
  const source=await readFile(new URL(name,directory),'utf8');
  return `-- Source: supabase/migrations/${name}\n${source.replace(/^\s*(?:begin|commit);\s*$/gim,'')}`;
}));
await mkdir(new URL('supabase/rollout/',root),{recursive:true});
await writeFile(new URL('supabase/rollout/20261201_erp_upgrade.sql',root),
  '-- Wasatch Cycle Works: complete additive ERP upgrade.\n-- Requires the working foundation, retail parts and Stripe migrations 001-003.\n-- No reset or foundation reseed. The entire upgrade commits together.\n\nbegin;\n\n'+sections.join('\n\n')+"\n\nnotify pgrst, 'reload schema';\ncommit;\nselect 'ERP release ready' as status;\n");
console.log('Prepared atomic ERP upgrade 004-011 for the existing project.');
