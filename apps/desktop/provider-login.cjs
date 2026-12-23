'use strict';
// The renderer supplies only an ID. Keep credentials, stdout and interactive prompts inside the vendor's CLI.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const commands = new Map([
  ['codex', ['codex', ['login'], '@openai/codex']],
  ['copilot', ['copilot', ['login','--web-flow'], '@github/copilot']],
  ['antigravity', ['agy', ['login']]],
  ['opencode', ['opencode', ['acp','--login'], 'opencode-ai']],
  ['kiro', ['kiro-cli', ['login']]],
  ['cline', ['cline', ['auth'], 'cline']],
  ['continue', ['cn', ['login'], '@continuedev/cli']],
  ['vibe', ['vibe', ['--setup']]],
  ['junie', ['junie', []]],
]);

function resolveLogin(id,dirs,nodeExe) {
  const spec=commands.get(id);
  if(!spec)return;
  const [name,args,pkg]=spec;
  for(const dir of dirs) {
    if(!dir||!path.isAbsolute(dir)||dir.startsWith('\\\\'))continue;
    const file=path.join(dir,name+'.exe');
    try { if(fs.statSync(file).isFile())return [file,...args]; }catch{}
    // npm command shims are shell scripts. Resolve only an installed official package's own JS entry point.
    if(!pkg||!nodeExe||!path.isAbsolute(nodeExe))continue;
    try {
      const base=path.join(dir,'node_modules',pkg);
      const meta=JSON.parse(fs.readFileSync(path.join(base,'package.json'),'utf8'));
      if(meta.name!==pkg)continue;
      const entry=typeof meta.bin==='string'?meta.bin:meta.bin[name];
      const script=fs.realpathSync(path.resolve(base,entry));
      if(!script.startsWith(fs.realpathSync(base)+path.sep)||!/\.[cm]?js$/i.test(script)||!fs.statSync(script).isFile())continue;
      return [nodeExe,script,...args];
    }catch{}
  }
}

function loginEnv(source) {
  return Object.fromEntries(Object.entries(source).filter(([key])=>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(x86\))?|USERPROFILE|USERNAME|HOMEDRIVE|HOMEPATH|TEMP|TMP|LANG|HOME)$/i.test(key)));
}

// Start-Process gives terminal-based logins their own interactive console. Its fixed script
// takes no arbitrary commands, arguments, working directory or URLs from the renderer.
const launchScript = [
  "$ErrorActionPreference='Stop'",
  '$exe=$env:MADS_LOGIN_EXE',
  '$argv=$env:MADS_LOGIN_ARGS',
  'Remove-Item Env:MADS_LOGIN_EXE,Env:MADS_LOGIN_ARGS',
  '$opts=@{FilePath=$exe;Wait=$true;PassThru=$true}',
  'if($argv){$opts.ArgumentList=$argv}',
  '$p=Start-Process @opts',
  'exit $p.ExitCode'
].join('\n');

let active=false;
async function login(id,nodeExe,env=process.env,run=spawn,approve){
  if(!commands.has(id))return 'unsupported';
  if(active)return 'busy';
  const home=env.USERPROFILE||env.HOME||'';
  const dirs=[path.join(home,'.local','bin'),path.join(home,'.opencode','bin'),path.join(home,'.junie','bin'),
    path.join(home,'.antigravity','bin'),path.join(env.APPDATA||'','npm'),...(env.PATH||'').split(path.delimiter)];
  const command=resolveLogin(id,dirs,nodeExe);
  if(!command)return 'missing';
  const [exe,...args]=command;
  if(!env.SystemRoot||command.some(a=>/["\r\n]/.test(a)))return 'unsupported';
  const windowsPS=path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  active=true;
  let cwd;
  try{
    if(approve && !await approve(command))return 'cancelled';
    if(!approve && run===spawn)return 'unsupported';
    cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mads-login-'));
    return await new Promise(resolve=>{
      const child=run(windowsPS,['-NoProfile','-NonInteractive','-Command',launchScript],
        {cwd,windowsHide:true,shell:false,stdio:'ignore',env:{...loginEnv(env),MADS_LOGIN_EXE:exe,
          MADS_LOGIN_ARGS:args.map(a=>'"'+a+'"').join(' ')}});
      // Stop waiting without terminating the user's interactive application.
      const timer=setTimeout(()=>{child.unref();resolve('timeout')},300_000);
      child.once('error',()=>{clearTimeout(timer);resolve('failed')});
      child.once('exit',code=>{clearTimeout(timer);resolve(code===0?'finished':'failed')});
    });
  }catch{return 'failed'}
  finally{
    active=false;
    if(cwd)try{fs.rmdirSync(cwd)}catch{} // Only remove an empty temp folder.
  }
}
module.exports={login,resolveLogin,loginEnv};
