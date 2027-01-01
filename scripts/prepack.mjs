import {spawnSync} from 'node:child_process';
// npm pack must never reuse a previous browser artifact after a failed build.
for(const args of [['node_modules/typescript/bin/tsc','-p','tsconfig.host.json'],['node_modules/typescript/bin/tsc','-p','tsconfig.client.json'],['scripts/build.mjs']]){
 const result=spawnSync(process.execPath,args,{stdio:['inherit',process.stderr,process.stderr]});if(result.error)throw result.error;if(result.status!==0)process.exit(result.status??1);
}
