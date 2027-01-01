/** Preserve exact permission sets, including an explicit empty set. */
export function conditionValue(values:readonly string[]|undefined):string {
  return values===undefined?'*':values.length?values.join(','):'none';
}
export function conditionValues(value:string):string[]|undefined {
  return value==='*'?undefined:value==='none'?[]:value.split(',');
}

/** 0.4.1 resolves parent/default routes itself. Legacy profiles still require a manual route. */
export function needsManualModel(value:Readonly<Record<string,unknown>>):boolean {
  return value.enabled===true && typeof value.allowParentModel!=='boolean'
    && !(Array.isArray(value.allowedModels)&&value.allowedModels.length>0);
}

/** Keep native-only options such as allowParentModel and defaultModel out of our writes. */
export function nativeFormKeys(model:boolean,value:Readonly<Record<string,unknown>>):string[] {
  return (model?['enabled','allowedModels']:['maxDepth','maxActiveSubagents']).filter(key=>value[key]!==undefined);
}

/** Mirror DSH's integer bounds. Clearing a draft must not silently set the depth to zero. */
export function parseNativeLimit(value:unknown,min:0|1):number|undefined {
  if(typeof value==='string'&&!/^[0-9]+$/.test(value.trim()))return undefined;
  if(typeof value!=='number'&&typeof value!=='string')return undefined;
  const parsed=Number(value);
  return Number.isSafeInteger(parsed)&&parsed>=min?parsed:undefined;
}
