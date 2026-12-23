import { MadsWordmark } from './logo/MadsLogo.tsx';
import type {evaluateAccess} from '../../broker/src/entitlement.ts';

type Access=ReturnType<typeof evaluateAccess>;
const labels={
  inactive:'Not activated',active:'Subscription active',
  canceled:'Canceled · access continues',expired:'Access expired',
  unavailable:'Store unavailable',unverifiable:'Unable to verify access'
};
export function AccessPanel({access,setup=false}:{access:Access;setup?:boolean}) {
  const {info,channel}=access;
  if(info.status==='owner'||(setup&&access.canStart))return null;
  const uncertain=info.status==='unavailable'||info.status==='unverifiable';
  const date=(value?:string)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():null;
  const dates=[['Next billing',info.status==='active'?date(info.nextBilling):null],['Works offline until',date(info.graceEnds)],['Access ends',date(info.expires)]];
  return <section className="card" aria-label="MADS access">
    <h2><MadsWordmark /> access</h2>
    <p role="status">{channel==='Preview'?'Preview only · no billing':channel} · {labels[info.status]}</p>
    {dates.map(([title,when])=>when&&<p key={title}>{title} · {when}</p>)}
    {info.status==='inactive'&&<p>Chat works without a subscription.</p>}
    {info.status==='active'&&info.graceEnds&&<p>MADS couldn’t confirm your renewal. Pro keeps working for now. Connect to the internet to confirm it.</p>}
    {uncertain&&<p>We can’t reach the store right now. This does not mean your subscription expired. Try again later.</p>}
    {info.status==='canceled'&&<p>Access continues until the store confirms it has ended. Check your store account to make sure no further renewal is scheduled.</p>}
    {info.status==='active'&&!info.graceEnds&&<p>Renews automatically unless canceled.</p>}
    {channel!=='Preview'&&<p>Manage or cancel it in your store account, under Subscriptions.</p>}
    <p>Your Claude and ChatGPT accounts and their usage are separate from MADS. If access ends, you can still review your work, manage connections and save backups. Automatic work stays paused until access returns and you resume it.</p>
  </section>;
}
