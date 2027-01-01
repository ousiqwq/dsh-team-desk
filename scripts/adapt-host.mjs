import {adapt,inventory} from '../dist/adapt-host.mjs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
export {adapt,targets} from '../dist/adapt-host.mjs';
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    if(process.argv[2]==="--inventory"){console.log(await inventory(...process.argv.slice(3)));}
    else{const result=await adapt(...process.argv.slice(2));
    for(const row of result)console.log(row.status,row.name,row.before,row.after);
    if(result.some(row=>row.status==='pending'))process.exitCode=2;}
  }catch(error){
    console.error(error.message);
    process.exitCode=1;
  }
}
