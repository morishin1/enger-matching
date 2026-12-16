import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mailFetch } from '../src/lib/mail-archive.ts';
test('mail archive restores only authorised rows, checks integrity and bypasses writes', async () => {
  const original = globalThis.fetch;
  const body = '原文\n改行 <script>xx</script>';
  const pack = JSON.stringify([{id:'1',body,body_html:'<b>件名</b>'},{id:'2',body:'別の原文',body_html:null}]);
  const hash = createHash('sha256').update(pack).digest('hex');
  let reads=0, damaged=false, forbidden=false, missing=false, last;
  const get=mailFetch('https://fixture.invalid','test');
  const url='https://fixture.invalid/rest/v1/inbox_emails?select=subject,body';
  try{
    globalThis.fetch=async (input,init)=>{
      last=String(input);
      if(last.includes('/storage/')){
        reads++;
        assert.equal(init.cache,'no-store');
        assert.equal(last,'https://fixture.invalid/storage/v1/object/authenticated/enger-inbox-cold-v1/'+hash+'.gz');
        return new Response(gzipSync(damaged?'[]':pack));
      }
      if(forbidden)return new Response(null,{status:403});
      return Response.json([{id:missing?'3':'1',subject:'件名',body:null,body_archive:hash},{id:'9',subject:'新着',body:'新しい本文',body_archive:null}],{headers:{'Content-Range':'0-1/2'}});
    };
    const res=await get(url);
    assert.equal(res.headers.get('content-range'),'0-1/2');
    assert.deepEqual(await res.json(),[{subject:'件名',body},{subject:'新着',body:'新しい本文'}]);
    assert.equal(reads,1);
    await get(url,{method:'POST'});assert.equal(last,url);
    await get(url.split('?')[0]+'?select=subject');assert.equal(reads,1);
    forbidden=true;assert.equal((await get(url)).status,403);assert.equal(reads,1);
    forbidden=false;missing=true;assert.equal((await get(url)).status,503);
    missing=false;damaged=true;assert.equal((await get(url)).status,503);
  }finally{globalThis.fetch=original}
});
