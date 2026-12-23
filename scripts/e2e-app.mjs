// End-to-end test of a test build with real agents: node scripts/e2e-app.mjs D:\MADS-Free-Test [--no-agents]
// It starts the app in a folder made by build-test-app.mjs, works through the screens as a person would, checks the results in
// the app, the files and the database, restarts it, and closes it. It uses a little of your Claude and Codex plan allowance.
// --install <test folder> first puts that folder's app into this one and leaves the data where it is, as when someone
// installs Pro over Free or the other way round, then checks that nothing saved is lost. Use a separate folder for it:
//   node scripts/e2e-app.mjs D:\MADS-Switch-Test --install D:\MADS-Pro-Test --no-agents   (then Free, then Pro again)
// It never touches an installed MADS. Screenshots and a report go to <folder>\e2e.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const [folder] = process.argv.slice(2), agents = !process.argv.includes('--no-agents'), PORT = 9391;
const has = (dir, e) => dir && fs.existsSync(path.join(dir, `${e}-test.txt`));
const from = process.argv.includes('--install') ? process.argv[process.argv.indexOf('--install') + 1] : undefined;
const edition = ['free', 'pro'].find(e => has(from ?? folder, e));
if (!edition) throw Error('Give a test folder made by scripts/build-test-app.mjs.');
if (from) {
  if (!path.isAbsolute(folder) || fs.existsSync(folder) && fs.readdirSync(folder).length && !has(folder, 'switch')) throw Error(folder + ' is not a switch test folder. Nothing was changed.');
  fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'switch-test.txt'), 'For testing a move between MADS Free and Pro, with made-up projects. Safe to delete.\n');
  fs.rmSync(path.join(folder, 'app'), { recursive: true, force: true }); fs.cpSync(path.join(from, 'app'), path.join(folder, 'app'), { recursive: true });
}
const free = edition === 'free', exe = path.join(folder, 'app', `MADS ${free ? 'Free' : 'Pro'} Test.exe`);
const out = path.join(folder, 'e2e'), work = path.join(folder, 'e2e-files');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work); fs.writeFileSync(path.join(work, 'README.md'), '# Door shop\n\nWe sell doors.\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const problems = [], results = [], refused = new Set(); let refusing = false;
let app, page;

async function open() {
  app = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 90 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.type === 'page' && /^http/.test(t.url)); } catch { /* starting */ }
    if (!target) await sleep(500);
  }
  if (!target) throw Error('The app did not open.');
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
  let n = 0; const waiting = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id);
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    // A screen that asks for something this edition does not have shows an error there, so every refused request counts.
    if (m.method === 'Network.responseReceived' && !refusing && m.params.response.status >= 400 && m.params.response.url.includes('/api/')) refused.add(m.params.response.status + ' ' + new URL(m.params.response.url).pathname);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map(a => a.description ?? a.value).join(' '));
  };
  const send = (method, params = {}) => new Promise(r => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable'); await send('Network.enable');
  page = { ws, send,
    async run(code) {
      const r = (await send('Runtime.evaluate', { expression: `(async()=>{${HELPERS};${code}})()`, awaitPromise: true, returnByValue: true })).result;
      if (r?.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? 'page error');
      return r?.result?.value;
    },
    async type(text) {
      await send('Input.insertText', { text }); await sleep(600);
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : undefined });
    },
    async shot(name) { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(s.result.data, 'base64')); } };
  await waitFor(() => page.run(`return !!document.querySelector('nav')||/Get started|Set up|Welcome/i.test(document.body?.innerText??'')`), 60, 'the first screen');
}
const HELPERS = `const sleep=ms=>new Promise(r=>setTimeout(r,ms)),vis=e=>e.getClientRects().length>0;
const all=(q,r=document)=>[...r.querySelectorAll(q)].filter(vis),label=b=>(b.innerText||b.ariaLabel||'').trim();
const btn=t=>all('button,[role=menuitem],[role=tab],[role=button],a').find(b=>t instanceof RegExp?t.test(label(b))||t.test(b.ariaLabel||''):label(b)===t||b.ariaLabel===t);
const click=async t=>{const b=t instanceof Element?t:btn(t);if(!b)throw Error('no button '+t);b.click();await sleep(400)};
const api=async(p,body,method=body?'POST':'GET')=>{window.__e2e??=(await (await fetch('/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:(await window.studioHost.newSession()).token})})).json()).bearer;
 const r=await fetch(p,{method,headers:{authorization:'Bearer '+window.__e2e,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json().catch(()=>null)}}`;
async function waitFor(check, seconds, what) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) { const v = await check(); if (v) return v; }
  throw Error('Timed out waiting for ' + what);
}
async function close() {
  try { page?.ws.close(); } catch { /* gone */ }
  page = undefined;
  if (app) { const gone = new Promise(r => app.exitCode !== null ? r() : app.once('exit', r)); try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already closed */ } await gone; app = undefined; await sleep(1500); }
}
const db = (sql, ...args) => { const d = new DatabaseSync(path.join(folder, 'data', 'studio.db'), { readOnly: true }); try { return d.prepare(sql).all(...args); } finally { d.close(); } };
const check = (ok, why) => { if (!ok) throw Error(why); };
async function step(name, body) {
  const at = Date.now();
  try { await body(); results.push({ name, ok: true }); console.log(`PASS  ${name} (${Math.round((Date.now() - at) / 1000)} s)`); }
  catch (e) { results.push({ name, ok: false, why: e.message }); console.log(`FAIL  ${name}: ${e.message}`); await page?.shot('failed-' + results.length).catch(() => {}); }
}

/** Every row of what people make in MADS, so a change or a loss shows. */
const saved = () => Object.fromEntries(db("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
  .filter(({ name }) => ['projects', 'conversations', 'messages', 'tasks', 'task_events', 'runs', 'attachments', 'job_runs', 'production_runs', 'work_items'].includes(name))
  .map(({ name }) => [name, db(`SELECT * FROM ${name}`).map(r => JSON.stringify(r))]));
const schedules = () => JSON.stringify(db("SELECT key,value FROM settings WHERE key LIKE 'schedule%' ORDER BY key"));
let moved;
if (from && fs.existsSync(path.join(folder, 'data', 'studio.db'))) moved = { rows: saved(), schedules: schedules() };

const projects = {};
/** A session as the owner makes one: pick the project, press New session, type. Returns its conversation id. */
async function say(project, text) {
  await page.run(`const pick=document.querySelector('nav .proj-name')||document.querySelector('nav [aria-label=Project]'),r=pick.querySelector('.ant-select-selector')||pick;
    if(!pick.innerText.includes(${JSON.stringify(project)})){for(const e of ['mousedown','mouseup','click'])r.dispatchEvent(new MouseEvent(e,{bubbles:true}));await sleep(800);
    const o=all('[role=option],.ant-select-item-option,[role=menuitem],[role=menuitemradio]').find(x=>x.textContent.includes(${JSON.stringify(project)}));if(!o)throw Error('project not listed');o.click();await sleep(1200)}
    const chat=all('nav button').find(b=>label(b)==='Chat');chat?.click();await sleep(300);
    const s=all('nav button').find(b=>/New (session|conversation)/.test(label(b)+(b.ariaLabel||'')+b.title));if(!s)throw Error('no New session button');s.click();await sleep(1200);
    const go=btn('Start session');if(go){go.click();await sleep(1800)}
    const e=all('[contenteditable=true],textarea').at(-1);if(!e)throw Error('no message box');e.focus()`);
  const before = db('SELECT id FROM conversations').length;
  await page.type(text);
  return waitFor(() => db(`SELECT m.conversation_id id FROM messages m WHERE m.sender='owner' AND m.body=? ORDER BY m.rowid DESC LIMIT 1`, text)[0]?.id, 15, 'the message to be sent (' + before + ' sessions)');
}
const runs = c => db('SELECT agent,status,error FROM runs WHERE conversation_id=? ORDER BY rowid', c);
const texts = c => db("SELECT sender,body FROM messages WHERE conversation_id=? AND status='completed' ORDER BY seq", c);
async function quiet(c, seconds = 150) {
  let still = 0;
  await waitFor(() => { still = runs(c).length && runs(c).every(r => !['queued', 'running', 'waiting_approval', 'waiting_handoff'].includes(r.status)) ? still + 1 : 0; return still > 5; }, seconds, 'the agents to finish');
  const bad = runs(c).filter(r => r.status !== 'completed'); check(!bad.length, JSON.stringify(bad));
}

try {
  await step('opens', open);
  await step('has the right features', async () => {
    const { features } = (await page.run(`return (await api('/api/state')).body`));
    check(['board', 'scheduling', 'automation', 'jobs'].every(f => features[f] === (free ? 'off' : 'on')), JSON.stringify(features));
  });
  await step('sets up a chat and a project with files', async () => {
    const made = await page.run(`const st=(await api('/api/state')).body,out={};
      for(const [name,root] of [['E2E chat',''],['E2E files',${JSON.stringify(work)}]]){
        let id=st.projects.find(p=>p.name===name)?.id;
        if(!id){const r=await api('/api/projects',{name,root,folderless:!root});if(r.status!==200)throw Error(JSON.stringify(r));id=r.body.id}
        for(const agent of ['claude','codex'])await api('/api/privacy',{op:'permission',project:id,agent,enabled:true,share:true,files:!!root,web:false,role:''});
        const t=await api('/api/routing',{project:id,patch:{enabled:true,driver:'claude',delegate:true}});if(t.status!==200)throw Error(JSON.stringify(t));
        out[name]=id}
      await api('/api/setup/complete',{done:true});return out`);
    Object.assign(projects, made); check(projects['E2E chat'] && projects['E2E files'], JSON.stringify(made));
    await page.send('Page.reload'); await sleep(5000);
    await page.run(`all('[role=dialog] button').find(b=>/^(Close|Done|Got it|Continue)$/.test(label(b)))?.click()`);
  });
  if (agents) {
    await step('agents are signed in and ready', () => waitFor(() => page.run(`const c=(await api('/api/state')).body.capabilities;return !!(c.claude?.available&&c.codex?.available)`), 60, 'Claude and Codex'));
    await step('lead hands off and gets the answer, without a folder', async () => {
      const c = await say('E2E chat', 'Suggest one name for a pet turtle, then mention your teammate with an @ and ask if they like it. One sentence each.');
      await quiet(c); await page.shot('hand-off');
      check(runs(c).map(r => r.agent).join() === 'claude,codex,claude', JSON.stringify(runs(c)));
    });
    await step('a teammate asks, the answer is clicked, the file changes and the lead hears back', async () => {
      const c = await say('E2E files', 'Mention your teammate Codex with an @ and tell it to do this: first ask me with a question block whether our doors are Navy or Green, and wait for my answer. After I answer, Codex adds the line "Our doors are <color>." to README.md. Then you confirm to me in one sentence.');
      await waitFor(() => page.run(`return all('.qcard .qopt').some(b=>/Green/.test(label(b)))`), 150, 'the question card'); await quiet(c); await page.shot('question');
      check(runs(c).at(-1).agent === 'codex', 'the teammate asked: ' + JSON.stringify(runs(c)));
      const before = runs(c).length;
      await page.run(`await click(all('.qcard .qopt').find(b=>/Green/.test(label(b))))`);
      await waitFor(() => runs(c).length > before, 20, 'the answer to start the teammate'); await quiet(c); await page.shot('answered');
      check(/doors are Green/i.test(fs.readFileSync(path.join(work, 'README.md'), 'utf8')), 'README.md was not changed');
      check(runs(c).at(-1).agent === 'claude', 'the lead did not hear back: ' + JSON.stringify(runs(c)));
      check(!db("SELECT 1 FROM messages WHERE conversation_id=? AND json_extract(provenance,'$.routing.status') IN ('held','active')", c).length, 'the Team is still on hold');
    });
    if (!free) await step('an agent creates a Task Board task', async () => {
      const c = await say('E2E files', '@Claude Create one Task Board task titled "Paint the door green" with status TODO. Do no other work.');
      await quiet(c); check(db("SELECT 1 FROM tasks WHERE title LIKE 'Paint the door green%'").length, texts(c).at(-1).body);
    });
  }
  await step(free ? 'shows no Pro screens or wording' : 'shows the Task Board, schedules and automation', async () => {
    const seen = await page.run(`const nav=document.querySelector('nav').innerText;await click('Settings');await sleep(800);const pages={};
      for(const t of ['General','Appearance','Agents','Team & Roles','Project settings','Project access','Agent Instructions & Memory','Automation','Privacy & Data','Integrations','About']){
        const b=all('main *,.settings *,body *').filter(e=>!e.children.length&&e.textContent.trim()===t&&!e.closest('h1,h2,h3')).at(0);if(!b)continue;b.click();await sleep(400);pages[t]=document.body.innerText}
      return {nav,pages}`);
    await page.shot('settings');
    // A project's saved guidance is the person's own text. One made in Pro may mention the Task Board, and MADS never rewrites it.
    const own = new Set(db("SELECT value FROM settings WHERE key LIKE 'projectMemory:%'").flatMap(r => { try { return String(JSON.parse(r.value).text ?? JSON.parse(r.value)).split('\n'); } catch { return r.value.split('\n'); } }).map(l => l.trim()));
    const text = (seen.nav + '\n' + Object.values(seen.pages).join('\n')).split('\n').filter(l => !l.trim() || !own.has(l.trim())).join('\n'); check(Object.keys(seen.pages).length > 3, 'Settings pages not found: ' + Object.keys(seen.pages));
    const pro = /Task Board|Checklist|Automation|Schedules?\b|unattended|\bjobs?\b/gi, found = [...new Set(text.match(pro) ?? [])];
    fs.writeFileSync(path.join(out, 'screens.txt'), text);
    check(free ? !found.length : /Task Board/.test(text) && /Automation/.test(text), 'found: ' + found.join(', '));
  });
  await step(free ? 'refuses Pro requests' : 'answers Pro requests', async () => {
    refusing = true;
    const codes = await page.run(`const p=${JSON.stringify(projects['E2E files'])};
      return Promise.all(['/api/projects/'+p+'/jobs','/api/projects/'+p+'/schedules'].map(async u=>[u,(await api(u)).status]))`);
    await sleep(300); refusing = false;
    fs.writeFileSync(path.join(out, 'routes.json'), JSON.stringify(codes));
    check(codes.every(([, s]) => free ? s === 404 : s !== 500), JSON.stringify(codes));
  });
  if (from && !free) await step('saves a task and a schedule', async () => {
    const p = projects['E2E files'], made = await page.run(`const a=await api('/api/projects/${p}/board',{title:'Survive the move'});
      const v=(await api('/api/projects/${p}/schedules')).body,b=await api('/api/projects/${p}/schedules',{revision:v.revision,schedules:[...v.schedules.filter(x=>x.id!=='e2e'),{id:'e2e',kind:'weekly',title:'Weekly check',prompt:'Say hello',time:'09:00',days:[1],on:false}]});return [a.status,b.status,JSON.stringify(b.body)]`);
    check(made[0] === 200 && made[1] === 200 && /Weekly check/.test(schedules()), JSON.stringify(made).slice(0, 400));
  });
  if (moved) await step('keeps everything the other edition saved', async () => {
    const now = saved(), lost = Object.entries(moved.rows).flatMap(([t, rows]) => { const have = new Set(now[t]); return rows.filter(r => !have.has(r)).map(r => t + ' ' + r.slice(0, 160)); });
    check(!lost.length, `${lost.length} changed or missing: ` + lost.slice(0, 4).join('\n')); check(!free || schedules() === moved.schedules, 'schedules changed'); check(/Weekly check/.test(moved.schedules) && /Weekly check/.test(schedules()), 'the schedule is gone');
    check(moved.rows.tasks.length, 'the other app had no task to check');
    if (!free) check((await page.run(`return (await api('/api/projects/${projects['E2E files']}/board')).body`)).tasks.length >= moved.rows.tasks.length, 'the Task Board does not show them');
  });
  const kept = db('SELECT id FROM messages').length;
  await step('keeps everything after a restart', async () => {
    await close(); await open(); check(db('SELECT id FROM messages').length >= kept, 'messages are missing');
    check(await page.run(`await sleep(2500);return document.querySelector('nav')?.innerText.includes('Settings')`), 'the main screen did not return'); await page.shot('restarted');
  });
  await step('asks only for what this app has', async () => check(!refused.size, [...refused].slice(0, 8).join('\n')));
  await step('logs no script errors', async () => check(!problems.length, problems.slice(0, 5).join('\n')));
} finally { await close(); }
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ edition, results }, null, 1));
const bad = results.filter(r => !r.ok).length;
console.log(`${results.length - bad} of ${results.length} passed · screenshots in ${out}`);
process.exitCode = bad ? 1 : 0;
