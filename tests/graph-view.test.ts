import test from 'node:test';
import assert from 'node:assert/strict';
import {fitCamera,graphPoint,zoomCamera,inspectorBounds,inspectorWidth,readInspectorWidth,writeInspectorWidth,INSPECTOR_KEY} from '../src/client/graph-view.ts';

test('graph camera allows signed panning even when all nodes fit the viewport',()=>{
 const fit=fitCamera({width:1000,height:700},{width:600,height:330});
 assert.equal(fit.zoom,1);
 const moved={...fit,x:fit.x-450,y:fit.y+180};
 const world=graphPoint({x:moved.x+80,y:moved.y+40},moved);
 assert.deepEqual(world,{x:80,y:40});
});
test('zoom keeps the world point under the focus fixed after panning',()=>{
 const camera={x:-130,y:240,zoom:.65},focus={x:300,y:180};
 const before=graphPoint(focus,camera),after=graphPoint(focus,zoomCamera(camera,1.3,focus));
 assert.ok(Math.abs(before.x-after.x)<1e-8&&Math.abs(before.y-after.y)<1e-8);
 assert.equal(zoomCamera(camera,0,focus).zoom,.1);
});
test('inspector adapts to available space without changing preferred width',()=>{
 const preferred=510;
 assert.equal(inspectorWidth(preferred,720),464);
 assert.equal(inspectorWidth(preferred,1200),510);
 assert.equal(inspectorBounds(650).stacked,true);
 assert.equal(inspectorBounds(900).stacked,false);
 assert.equal(inspectorWidth(10000,1800),640);
});
test('inspector preference survives remount and rejects unavailable or malformed storage',()=>{
 const entries=new Map<string,string>(),storage={getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,v:string)=>{entries.set(key,v);}};
 assert.equal(readInspectorWidth(storage),340);
 writeInspectorWidth(storage,420);assert.equal(readInspectorWidth(storage),420);
 for(const invalid of ['NaN','Infinity','{}','0','100000','']){entries.set(INSPECTOR_KEY,invalid);assert.equal(readInspectorWidth(storage),340);}
 assert.equal(readInspectorWidth({getItem(){throw Error('Blocked');}}),340);
 assert.doesNotThrow(()=>writeInspectorWidth({setItem(){throw Error('Blocked');}},400));
});
