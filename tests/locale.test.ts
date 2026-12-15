import test from 'node:test';import assert from 'node:assert/strict';
import type {Context} from '@deepseek-ai/cordis';
import {zh,en,tr,messageText,installLocale} from '../src/client/locale.ts';
test('native locale catalogs preserve every key and interpolation parameter',()=>{
 assert.deepEqual(Object.keys(en).sort(),Object.keys(zh).sort());
 for(const key of Object.keys(zh) as (keyof typeof zh)[]){assert.ok(en[key]);const params=(s:string)=>[...s.matchAll(/\{(p\d+)\}/g)].map(m=>m[1]).sort();assert.deepEqual(params(en[key]),params(zh[key]),key);}
});
test('team locale reads the native language live, translates owned status and releases its dictionary',()=>{
 let active='en',registered=false;
 const dicts={en,zh} as Record<string,Record<string,string>>;
 const locale={register(){assert.equal(registered,false);registered=true;return()=>{registered=false;};},bind(){return(key:string,p:Record<string,unknown>={})=>(dicts[active]?.[key]??dicts.en![key]??key).replace(/\{(\w+)\}/g,(m,n:string)=>n in p?String(p[n]):m);},getSnapshot(){return{active};}};
 const dispose=installLocale({locale} as unknown as Context);
 assert.equal(tr('编辑团队'),'Edit team');
 const saved=tr('当前「{p0}」会话团队',{p0:'My team'});assert.equal(saved,'Current team for “My team”');
 active='zh';assert.equal(messageText(saved),'当前「My team」会话团队');
 assert.equal(messageText('User-defined text'), 'User-defined text');
 active='ja';assert.equal(tr('编辑团队'),'Edit team');
 dispose();assert.equal(registered,false);assert.equal(tr('编辑团队'),'编辑团队');
});
