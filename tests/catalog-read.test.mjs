import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/lib/catalog-read.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {retryCatalogRead}=await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`);

test('catalog reads recover from the observed aborted database transaction',async()=>{
  let calls=0;
  const result=await retryCatalogRead(async()=>++calls<3?{data:null,error:{code:'25P02'},status:500}:{data:[{id:'part'}],error:null,status:200},{retryDelayMs:0});
  assert.equal(calls,3);assert.deepEqual(result.data,[{id:'part'}]);assert.equal(result.error,null);
});
test('catalog permission errors are returned without repeated requests',async()=>{
  let calls=0;
  const result=await retryCatalogRead(async()=>{calls++;return{data:null,error:{code:'42501'},status:403};},{retryDelayMs:0});
  assert.equal(calls,1);assert.equal(result.status,403);
});
test('persistent catalog failures stop after three reads and preserve the error',async()=>{
  let calls=0;
  const result=await retryCatalogRead(async()=>{calls++;return{data:null,error:{code:'25P02',message:'aborted'},status:500};},{retryDelayMs:0});
  assert.equal(calls,3);assert.equal(result.error.code,'25P02');assert.equal(result.data,null);
});
test('network exceptions do not leave catalog loading promises rejected',async()=>{
  let calls=0;
  const result=await retryCatalogRead(async()=>{calls++;throw new TypeError('Failed to fetch');},{retryDelayMs:0});
  assert.equal(calls,3);assert.equal(result.status,0);assert.equal(result.error.code,'FETCH_ERROR');
});
test('stalled catalog reads receive a timeout signal and stop after the retry bound',async()=>{
  let calls=0;
  const result=await retryCatalogRead(signal=>new Promise((resolve,reject)=>{calls++;signal.addEventListener('abort',()=>reject(new DOMException('Timed out','AbortError')));}),{attempts:2,timeoutMs:2,retryDelayMs:0});
  assert.equal(calls,2);assert.equal(result.error.code,'FETCH_ERROR');
});
