// Run with scripts/preview.mjs on its default port, or pass the same --port=5197 to both.
// Exercise the preview in Chrome. Intercept team changes and sends, never create a real run.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const port = Number(process.argv.find(a => a.startsWith('--port='))?.split('=')[1] ?? 5183);
assert(Number.isInteger(port) && port >= 5183 && port <= 5199);
const origin = 'http://127.0.0.1:' + port;
const exe = process.env.MADS_REGRESSION_CHROME;
const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  const sent = [];
  let scenario = 'multi';
  let review = null;
  let runStatus = 'RUNNING';
  let team = { agents: ['claude', 'gpt'], roles: { claude: 'Lead, Researcher' } };
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/state') {
      const response = await route.fetch(), state = await response.json();
      if (scenario === 'welcome') {
        return route.fulfill({ response, json: { ...state, projects: [], conversations: [] } });
      }
      if (scenario !== 'multi') {
        const request = state.pendingApprovals[0];
        state.pendingQuestions = [];
        state.activeRuns = state.activeRuns.filter(r => r.id === request.runId);
        if (scenario === 'parallel') state.activeRuns.push({ ...state.activeRuns[0], id: 'other-gpt' });
      }
      const dev = state.conversations.find(c => c.title === 'Development review');
      dev.team = team;
      dev.driver = team.roles.codex?.includes('Lead') ? 'codex' : 'claude';
      return route.fulfill({ response, json: state });
    }
    if (url.pathname === '/api/production' && runStatus !== 'RUNNING') {
      const status = runStatus;
      const response = await route.fetch(), data = await response.json();
      for (const run of data.runs) {
        run.status = status;
        if (status === 'WAITING_FOR_ALLOWANCE') {
          run.events.unshift({ type:'allowance', detail:'Claude weekly limit reached. Resets at 6:00 PM.' });
        }
        if (status === 'COMPLETED_WITH_BLOCKERS') {
          delete run.state;
          run.work = [];
          run.report = 'EXP-3 needs a decision on optional fields.';
        }
      }
      return route.fulfill({ response, json:data });
    }
    if (review && request.method() === 'GET' && url.pathname.endsWith('/messages')) {
      const phase = review;
      const response = await route.fetch(), data = await response.json();
      const run = data.runs?.find(r => r.agent === 'codex' && r.status === 'running');
      if (run) {
        run.modelSelection = { ...run.modelSelection, capability:'review' };
        if (phase === 'complete') {
          run.status = 'completed';
          run.ended_at = new Date().toISOString();
          const output = data.messages.find(m => m.id === run.output_message_id);
          output.status = 'completed';
          output.body = JSON.stringify({ verdict:'changes', item:'CSV export', blocking:['Add column headers.'] });
        }
      }
      return route.fulfill({ response, json:data });
    }
    if (scenario !== 'multi' && url.pathname.endsWith('/messages')) {
      const response = await route.fetch(), data = await response.json();
      const output = data.messages.find(m => m.sender === 'gpt' && m.status === 'streaming');
      if (output) {
        data.messages = data.messages.filter(m => m.status !== 'streaming' || m === output);
        if (data.runs) data.runs = data.runs.filter(r => r.id === output.run_id);
        if (scenario === 'parallel') {
          data.messages.push({ ...output, id:'other-reply', seq: data.messages.at(-1).seq + 1, run_id:'other-gpt' });
          if (data.runs) data.runs.push({ ...data.runs[0], id:'other-gpt', output_message_id:'other-reply' });
        }
      }
      return route.fulfill({ response, json:data });
    }
    if (scenario !== 'multi' && url.pathname.endsWith('/work')) {
      const response = await route.fetch(), data = await response.json();
      data.forYou = data.forYou.filter(i => i.id.startsWith('as_approval_'));
      data.working = data.working.filter(i => i.assignee === 'gpt');
      if (scenario === 'parallel') data.working.push({ ...data.working[0], id:'as_run_other-gpt', title:'Independent review' });
      return route.fulfill({ response, json:data });
    }
    if (request.method() === 'POST' && url.pathname.endsWith('/team')) {
      team = request.postDataJSON();
      return route.fulfill({ json: {} });
    }
    if (request.method() === 'POST' && url.searchParams.get('queue') === 'send') {
      sent.push(request.postDataJSON());
      return route.fulfill({ json: {} });
    }
    return route.continue();
  });
  await page.goto(origin);
  assert.equal(await page.locator('meta[name="mads-preview"]').count(), 1);
  const session = title => page.locator('button.conv').filter({ hasText: title }).first();
  const stream = page.locator('.stream');
  const visibleInChat = async selector => page.waitForFunction(selector => {
    const box = document.querySelector('.stream')?.getBoundingClientRect();
    const target = document.querySelector(selector)?.getBoundingClientRect();
    return box && target && target.top < box.bottom && target.bottom > box.top;
  }, selector);
  await session('Live:').click();
  await page.locator('.access-req').waitFor();
  const desk = agent => page.locator('.ws-desk:has(.ws-agent-' + agent + ')');
  await stream.getByText('Closed · Start with CSV?', {exact:true}).waitFor();
  assert.equal(await stream.locator('.qcard').count(), 1);
  await desk('claude').getByText('Working', {exact:true}).waitFor();
  await desk('claude').getByText('1 decision pending').waitFor();
  await page.locator('.chat-topic').getByText(/Run active · 2 decisions pending/).waitFor();
  await page.locator('.prod-run').getByText('2 decisions pending').waitFor();
  await page.locator('.msg.gpt').getByText('Waiting for permission').waitFor();
  assert.equal(await page.locator('.msg.gpt.st-streaming .spinner,.msg.gpt.st-streaming .thinking').count(), 0);
  assert.match(await page.locator('.needs-filter').getAttribute('aria-label'), /2 sessions need you/);
  await stream.evaluate(el => { el.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector('.access-req').getBoundingClientRect().top >= document.querySelector('.stream').getBoundingClientRect().bottom);
  await page.locator('.ws-desk').filter({ hasText: 'Waiting for permission' }).locator('.ws-needed').click();
  await visibleInChat('.access-req');
  await desk('claude').getByRole('button', {name:/1 decision pending.*Claude asks/}).click();
  await visibleInChat('.qcard');
  assert.equal(await page.locator('.ws-desk .access-req').count(), 0);
  console.log('PASS offscreen access request and separate question in the same session');

  await session('Development review').click();
  await page.getByText('1 run in another session', { exact: true }).waitFor();
  await page.locator('.run-session').first().click();
  await page.locator('.prod-run').getByText('This session').waitFor();
  await page.locator('.rail .nav').getByText('Activity', {exact:true}).click();
  await page.getByText('3 decisions waiting').waitFor();
  await page.locator('.work-row').filter({hasText:'Implement CSV'}).getByText(/Working · 1 decision pending/).waitFor();
  await page.locator('.decision-row').filter({hasText:'hidden columns'}).getByRole('button').click();
  await visibleInChat('.qcard');
  await page.locator('.rail .nav').getByText('Activity', {exact:true}).click();
  await page.locator('.decision-row').getByRole('button', {name:/Review/}).first().click();
  await visibleInChat('.access-req');
  console.log('PASS project scope and message-specific Activity links');

  await session('Development review').click();
  await page.locator('.session-team').click();
  const dialog = page.locator('.new-chat');
  await dialog.getByRole('checkbox', {name:/Codex/}).check();
  await dialog.getByRole('radio', {name:/Codex leads/}).check();
  await dialog.getByRole('button', {name:'Save', exact:true}).click();
  await page.locator('.session-team').filter({hasText:'Codex leads'}).waitFor();
  assert.equal(team.roles.claude, 'Researcher');
  assert.equal(team.roles.codex, 'Lead');
  const editor = page.locator('.cm-content').first();
  await editor.fill('@Claude Please check my summary.');
  await page.getByText('To Claude', { exact:true }).waitFor();
  await session('Choose the export').click();
  await session('Development review').locator('.draft-label').waitFor();
  await page.reload();
  await session('Development review').locator('.draft-label').waitFor();
  await page.keyboard.press('Control+k');
  await page.locator('.switcher-search input').fill('Development review');
  await page.locator('#switcher-results .draft-label').first().click();
  await page.getByText('To Claude', { exact:true }).waitFor();
  await editor.press('Enter');
  await session('Development review').locator('.draft-label').waitFor({state:'detached'});
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].recipients, ['claude']);
  console.log('PASS add Codex as lead, restore draft in search, address Claude and clear the marker on send');
  for (scenario of ['blocked', 'parallel']) {
    await page.reload();
    await session('Live:').click();
    await desk('gpt').getByText(scenario === 'blocked' ? 'Needs you' : 'Working', {exact:true}).waitFor();
    await page.locator('.msg.gpt').getByText('Waiting for permission').waitFor();
    if (scenario === 'parallel') await page.locator('.msg.gpt').getByText('Working · 1 decision pending').waitFor();
    assert.equal(await page.locator('.msg.gpt.st-streaming .working').count(), scenario === 'blocked' ? 0 : 1);
    await page.locator('.prod-run').getByText('1 decision pending').waitFor();
    await page.locator('.prod-run').getByText(scenario === 'blocked' ? 'Awaiting input' : 'Run active', {exact:true}).waitFor();
    await page.locator('.chat-topic').getByText(scenario === 'blocked' ? /Waiting for permission/ : /Run active · 1 decision pending/).waitFor();
    await page.locator('.rail .nav').getByText('Activity', {exact:true}).click();
    await page.getByText('1 decision waiting').waitFor();
    assert.equal(await page.locator('.work-row.Running').count(), scenario === 'blocked' ? 0 : 1);
    console.log('PASS matching permission wait and independent turn across surfaces', scenario);
  }
  scenario = 'multi';
  await page.setViewportSize({ width:900, height:600 });
  for (const textSize of [115, 130, 150]) {
    await page.evaluate(textSize => localStorage.setItem('studio-view', JSON.stringify({ textSize, motion:'reduced' })), textSize);
    await page.reload();
    await session('Live:').click();
    await desk('claude').getByRole('button', {name:/Answer question.*Claude asks/}).waitFor();
    await desk('gpt').getByRole('button', {name:/Review access.*GPT requests/}).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const overflow = await page.locator('.ws-body').evaluate(el => el.scrollHeight - el.clientHeight);
    assert.equal(overflow, 0, 'Compact workstations overflow at ' + textSize + '%');
    const toggle = page.locator('.ws-toggle-details');
    await toggle.click();
    await desk('claude').locator('.ws-desk-title').waitFor();
    await toggle.click();
    await desk('claude').locator('.ws-desk-title').waitFor({state:'hidden'});
    console.log('PASS compact decisions and expandable workstation at', textSize + '%');
  }
  const workstations = page.getByRole('tab', {name:/^Workstations/});
  const reviews = page.getByRole('tab', {name:/^Reviews/});
  const updateReview = async phase => {
    review = phase;
    await page.evaluate(() => window.dispatchEvent(new Event('mads-board')));
  };
  const deskTop = () => desk('claude').evaluate(el =>
    el.getBoundingClientRect().top - el.closest('.ws-body').getBoundingClientRect().top);
  const top = await deskTop();
  assert.equal(await desk('claude').locator('.ws-agent-claude').first().evaluate(el => getComputedStyle(el).fontWeight), '400');
  assert.equal(await reviews.count(), 0);
  await updateReview('active');
  await reviews.waitFor();
  assert.equal(await reviews.getAttribute('aria-description'), '1 in progress');
  assert.equal(await workstations.getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('.ws-review').count(), 0);
  assert.equal(await deskTop(), top);
  assert.equal(await page.locator('.ws-tabs').evaluate(el => el.scrollWidth - el.clientWidth), 0);
  await workstations.press('End');
  await page.locator('.ws-review').getByText('Review started').waitFor();
  await updateReview('complete');
  await page.locator('.ws-returned').getByText('Add column headers.').waitFor();
  assert.equal(await reviews.getAttribute('aria-description'), '1 needs changes');
  assert.ok(await reviews.locator('.ws-outcome-changes').evaluate(el =>
    el.getBoundingClientRect().width > 0 && getComputedStyle(el).paddingLeft === '0px'));
  await updateReview(null);
  await reviews.waitFor({state:'detached'});
  await updateReview('complete');
  await reviews.waitFor();
  assert.equal(await workstations.getAttribute('aria-selected'), 'true');
  assert.equal(await deskTop(), top);
  await updateReview(null);
  await reviews.waitFor({state:'detached'});
  console.log('PASS review arrival, keyboard access, completion and removal without displacing desks');
  const changeRun = async status => {
    runStatus = status;
    await page.evaluate(() => window.dispatchEvent(new Event('mads-board')));
  };
  await changeRun('WAITING_FOR_ALLOWANCE');
  const notice = page.locator('.ws-runhead');
  await notice.getByText(/Claude weekly limit/).waitFor();
  assert.ok(await notice.evaluate(el => {
    const action = el.querySelector('button').getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return action.bottom <= box.bottom && action.top >= box.top && action.right <= box.right;
  }));
  await page.setViewportSize({ width:1440, height:900 });
  await page.evaluate(() => localStorage.setItem('studio-view', JSON.stringify({ textSize:100, motion:'reduced' })));
  runStatus = 'PAUSED';
  await page.reload();
  await session('Live:').click();
  await notice.getByText(/Paused/).waitFor();
  if (!await page.locator('.inspector').isVisible()) await page.getByRole('button', {name:'Show activity sidebar'}).click();
  await page.locator('.prod-run .run-status.PAUSED').filter({hasText:'Paused'}).waitFor();
  assert.match(await page.locator('.chat-topic').innerText(), /Paused/);
  await changeRun('COMPLETED_WITH_BLOCKERS');
  await page.getByRole('button', {name:'View blockers'}).click();
  await page.locator('.run-report').getByText(/EXP-3 needs a decision/).waitFor();
  assert.doesNotMatch(await page.locator('.chat-topic').innerText(), /Run active|Paused/);
  assert.equal(await notice.count(), 0);
  await page.keyboard.press('Escape');
  runStatus = 'RUNNING';
  await page.setViewportSize({ width:900, height:600 });
  await page.evaluate(() => localStorage.setItem('studio-view', JSON.stringify({ textSize:150, motion:'reduced' })));
  console.log('PASS contained allowance action, shared pause status and completed blocker report');
  scenario = 'welcome';
  await page.reload();
  const welcome = page.getByRole('heading', {name:'Welcome to MADS', exact:true});
  const wordmark = welcome.locator('.mads-wordmark svg');
  await wordmark.waitFor();
  assert.equal(await welcome.evaluate(el => getComputedStyle(el).fontWeight), '300');
  assert.equal(await wordmark.locator('circle').count(), 3);
  assert.equal(await wordmark.getAttribute('aria-hidden'), 'true');
  assert.ok(await welcome.evaluate(el => el.scrollWidth <= el.clientWidth));
  console.log('PASS welcome heading retains its name and dotted wordmark at 150%');
} finally {
  await browser.close();
}
