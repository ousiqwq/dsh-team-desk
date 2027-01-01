import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile,readdir} from 'node:fs/promises';import {validatePreset} from '../src/domain/preset-library.ts';
test('packaged examples are valid presets with concrete directions and policy rules',async()=>{
 const names=await readdir('examples/presets');for(const required of ['free-collaboration.json','parallel-git.json','native-team-bridge.json'])assert.ok(names.includes(required));for(const name of names){const p=JSON.parse(await readFile('examples/presets/'+name,'utf8'));validatePreset(p);assert.ok(p.members.every((m:{key:string})=>!m.key.startsWith('session-')));}
});
test('plugin package includes the architecture reference and every supported chapter',async()=>{
 const pkg=JSON.parse(await readFile('package.json','utf8'));assert.ok(pkg.files.includes('docs/DEVELOPER-GUIDE.zh-CN.md'));assert.ok(pkg.files.includes('examples/presets'));
 const guide=await readFile('docs/DEVELOPER-GUIDE.zh-CN.md','utf8');for(let i=1;i<=22;i++)assert.ok(guide.includes('## '+i+'. '));assert.deepEqual([...guide.matchAll(/^## (\d+)\./gm)].map(m=>Number(m[1])),Array.from({length:22},(_,i)=>i+1));for(const name of ['team_members','team_send_message','team_wait','team_read_messages','team_ack_message','team_shared','team_reference','team_protocol','team_resource','team_task','team_control','team_native','team_delegate','return-delegation'])assert.ok(guide.includes(name));
});
