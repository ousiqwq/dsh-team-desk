import { build } from 'esbuild';
import { mkdir,writeFile } from 'node:fs/promises';
await mkdir('dist',{recursive:true});
const host={bundle:true,platform:'node',format:'esm',packages:'external',target:'node26',sourcemap:false};
await build({...host,entryPoints:['src/index.ts'],outfile:'dist/index.js'});
await build({...host,entryPoints:['src/host-support/managed-sessions.ts'],outfile:'dist/managed-sessions.js'});
const browser={bundle:true,platform:'browser',format:'cjs',packages:'external',target:'es2022',jsx:'automatic',write:false};
const verifier=await build({...host,stdin:{contents:"export {tdVerifiedTask} from './src/host-support/title-receipt.ts'",resolveDir:process.cwd(),loader:'ts'},write:false,treeShaking:true,format:'esm'});
const verifierSource=verifier.outputFiles[0].text.replace(/export \{[^}]*\};\s*$/,'');
await writeFile('dist/title-receipt.js',verifierSource);
const titleInput=await build({...host,format:'cjs',write:false,entryPoints:['src/host-support/session-title-input.ts']});
await writeFile('dist/title-input-support.js',`const ManagedTitleInput=(()=>{const module={exports:{}};const exports=module.exports;\n${titleInput.outputFiles[0].text}\nreturn module.exports;})();\n`);
const result=await build({...browser,entryPoints:['src/client/index.tsx']});
if(/require\(["']node:/.test(result.outputFiles[0].text))throw Error('Node-only dependency leaked into client bundle');
await writeFile('dist/client.js',`window.__ModuleLoader__.load({id:'dsh-plugin-team-desk',factory:require=>{const module={exports:{}};const exports=module.exports;\n${result.outputFiles[0].text}\nreturn module.exports;}});\n`);
const support=await build({...browser,entryPoints:['src/host-support/workspace.tsx']});
await writeFile('dist/workspace-support.js',`const ManagedWorkspaceSupport=(()=>{const module={exports:{}};const exports=module.exports;\n${support.outputFiles[0].text}\nreturn module.exports;})();\n`);
const sidebar=await build({...browser,entryPoints:['src/host-support/sidebar-context.ts']});
await writeFile('dist/sidebar-context.js',`const ManagedSidebarSupport=(()=>{const module={exports:{}};const exports=module.exports;\n${sidebar.outputFiles[0].text}\nreturn module.exports;})();\n`);
const presets=await build({...browser,entryPoints:['src/host-support/preset-controls.ts']});
await writeFile('dist/preset-controls.js',`const ManagedPresetSupport=(()=>{const module={exports:{}};const exports=module.exports;\n${presets.outputFiles[0].text}\nreturn module.exports;})();\n`);
const drops=await build({...browser,entryPoints:['src/host-support/attachment-drop.ts']});
await writeFile('dist/attachment-drop.js',`const ManagedDropSupport=(()=>{const module={exports:{}};const exports=module.exports;\n${drops.outputFiles[0].text}\nreturn module.exports;})();\n`);

// A standalone TypeScript adapter, pinned to the same verifier used by Team Desk.
await build({...host,entryPoints:['scripts/host/adapt.ts'],outfile:'dist/adapt-host.mjs',
  define:{TITLE_VERIFIER:JSON.stringify(verifierSource)}});
