import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/lib/phone-scanner.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {PHONE_SCAN_TTL,createScanPair,scanPairLink,readScanPair,scanCipher,ScanInbox}=await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`);
test('pairing grants expire and live only in the URL fragment for root and project hosts',()=>{
 const now=Date.now(),pair=createScanPair(now);assert.equal(pair.expires-now,PHONE_SCAN_TTL);
 for(const base of ['', '/GSCM401ERP']){const link=new URL(scanPairLink(pair,'https://example.test',base));assert.equal(link.pathname,base+'/phone-scanner/');assert.equal(link.search,'');assert.deepEqual(readScanPair(link.hash,now),pair);}
 assert.throws(()=>readScanPair('',now));assert.throws(()=>readScanPair(new URL(scanPairLink(pair,'https://example.test')).hash,pair.expires));
 const changed={...pair,expires:now+PHONE_SCAN_TTL*3};assert.throws(()=>readScanPair(new URL(scanPairLink(changed,'https://example.test')).hash,now));
});
test('relay messages are encrypted and cannot be forged, read with another key or relayed into another room',async()=>{
 const pair=createScanPair(),cipher=await scanCipher(pair),message={kind:'scan',from:crypto.randomUUID(),to:crypto.randomUUID(),id:crypto.randomUUID(),barcode:'100000000001'};
 const sealed=await cipher.seal(message);assert(!JSON.stringify(sealed).includes(message.barcode));assert.deepEqual(await cipher.open(sealed),message);
 const different=await scanCipher(createScanPair());assert.equal(await different.open(sealed),null);
 const otherRoom=await scanCipher({...pair,room:crypto.randomUUID()});assert.equal(await otherRoom.open(sealed),null);
 assert.equal(await cipher.open({...sealed,data:sealed.data.slice(0,-4)+'AAAA'}),null);assert.equal(await cipher.open({v:1,iv:'bad',data:'x'.repeat(5000)}),null);
 const malformed=await cipher.seal({...message,barcode:'x'.repeat(129)});assert.equal(await cipher.open(malformed),null);
});
test('lost acknowledgements and concurrent retries apply one barcode exactly once',async()=>{
 const inbox=new ScanInbox(),id=crypto.randomUUID();let units=0;
 const apply=async barcode=>{assert.equal(barcode,'00123');await new Promise(resolve=>setTimeout(resolve,10));units++};
 const results=await Promise.all(Array.from({length:8},()=>inbox.accept(id,'00123',apply)));assert.equal(units,1);assert(results.every(result=>result.ok));
 assert.equal((await inbox.accept(id,'DIFFERENT',apply)).ok,false);assert.equal(units,1);
 await inbox.accept(crypto.randomUUID(),'00123',apply);assert.equal(units,2);
});
test('rejected scans stay rejected on retry and separate scans run in order',async()=>{
 const inbox=new ScanInbox(),id=crypto.randomUUID();let calls=0;
 const reject=()=>{calls++;throw new Error('Inventory-only label is not sellable.')};
 assert.equal((await inbox.accept(id,'old-part',reject)).ok,false);assert.equal((await inbox.accept(id,'old-part',reject)).text,'Inventory-only label is not sellable.');assert.equal(calls,1);
 const sequence=[];await Promise.all([inbox.accept(crypto.randomUUID(),'first',async()=>{await new Promise(r=>setTimeout(r,5));sequence.push(1)}),inbox.accept(crypto.randomUUID(),'second',()=>{sequence.push(2)})]);assert.deepEqual(sequence,[1,2]);
 assert.equal((await inbox.accept('bad-id','00123',()=>{throw new Error('must not run')})).ok,false);
});
