import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PreferencesStore} from '../src/domain/preferences.ts';

test('retired sidebar pin is ignored without rewriting old files or losing active preferences',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'team-preferences-')),file=join(dir,'preferences.json');
 try{
  const original=JSON.stringify({defaultLayout:'rows',motion:'reduced',snapPreview:false,sidebarFollow:false});
  await writeFile(file,original);const store=new PreferencesStore(file);await store.load();
  assert.deepEqual(store.snapshot(),{defaultLayout:'rows',motion:'reduced',snapPreview:false,showOtherPreviews:true});
  assert.equal(await readFile(file,'utf8'),original);
  await store.update({snapPreview:true,showOtherPreviews:false});const reloaded=new PreferencesStore(file);await reloaded.load();
  assert.equal(reloaded.snapshot().snapPreview,true);assert.equal(reloaded.snapshot().showOtherPreviews,false);assert.equal('sidebarFollow' in reloaded.snapshot(),false);assert.equal(reloaded.snapshot().defaultLayout,'rows');
  await assert.rejects(store.update({sidebarFollow:'yes'}),/Invalid/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
