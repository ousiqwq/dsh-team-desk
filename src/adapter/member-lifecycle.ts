import type {} from '@deepseek-ai/cordis';

declare module '@deepseek-ai/cordis' {
  interface Context {
    teamDeskLifecycle:{
      withDeletion<T>(ids:readonly string[],run:()=>Promise<T>):Promise<T>;
      withBatch<T>(workspace:readonly string[],candidates:readonly string[],run:()=>Promise<T>):Promise<T>;
      withGroup<T>(id:string,run:(ids:string[])=>Promise<T>):Promise<T>;
    };
  }
}
