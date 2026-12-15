import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeOptions} from '../src/domain/coordination.ts';
test('normal replies reach the active step while new work and explicit turn placement stay queued',()=>{
 assert.equal(normalizeOptions({replyTo:'incoming-id'}).delivery,'next-step');
 assert.equal(normalizeOptions({kind:'request'}).delivery,'next-turn');
 assert.equal(normalizeOptions({replyTo:'incoming-id',delivery:'next-turn'}).delivery,'next-turn');
});
