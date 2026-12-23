export type Store = 'Microsoft Store' | 'Apple StoreKit';
export type StoreState = 'inactive' | 'active' | 'canceled' | 'expired' | 'unverifiable' | 'unavailable';
export type StoreSnapshot = {
  status: StoreState;
  nextBilling?:string;
  expires?:string;
  /** The renewal could not be confirmed; Pro stays on until then. */
  graceEnds?:string;
};
export type AccessSource = {channel:'Development'} | {
  channel:Store | 'Preview';
  read:()=>StoreSnapshot;
  manage?:()=>Promise<void>;
  restore?:()=>Promise<void>;
  refresh?:()=>Promise<void>;
};
export const privateBuild = Object.freeze({channel:'Development'} as const);
export function storeBuild(channel:Store):AccessSource {
  return {channel,read:()=>({status:'unavailable'})};
}
export function mockAccess(initial:StoreSnapshot) {
  let snapshot=initial;
  return {channel:'Preview' as const,read:()=>snapshot,set:(next:StoreSnapshot)=>{snapshot=next;}};
}
export function evaluateAccess(source:AccessSource) {
  const owner=source.channel==='Development';
  let info:StoreSnapshot | {status:'owner'}={status:'owner'};
  if(!owner) {
    try { info=source.read(); }
    catch { info={status:'unavailable'}; }
  }
  const canStart=owner || info.status==='active' || info.status==='canceled';
  return {channel:source.channel, info, canStart, wholeWorkspace:owner,
    canReadHistory:true, canExport:true, canConnect:true, interactiveChat:true};
}
