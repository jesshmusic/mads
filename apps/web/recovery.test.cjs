const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function desktop(){
  const app=Object.assign(new EventEmitter(),{setPath(){},getPath(){return __dirname},requestSingleInstanceLock(){return true},whenReady:()=>new Promise(()=>{}),quit(){app.quitCalled=true}});
  const windows=[];
  class BrowserWindow extends EventEmitter {
    constructor(){super();windows.push(this);this.webContents=Object.assign(new EventEmitter(),{setWindowOpenHandler(){}});this.shows=0;this.focused=0}
    loadURL(){} isMinimized(){return this.minimized} restore(){this.minimized=false}
    isVisible(){return this.visible} isDestroyed(){return false}
    show(){this.visible=++this.shows>1} focus(){this.focused++}
  }
  const actions={},context={process:{argv:['node','--mads-background'],env:{}},__dirname,URL,require:id=>id==='electron'?{app,BrowserWindow,screen:{getPrimaryDisplay:()=>({workAreaSize:{width:2560,height:1400}})},ipcMain:{handle:(key,fn)=>actions[key]=fn}}:require(id)};
  const script=fs.readFileSync(path.join(__dirname,'../desktop/main.cjs'),'utf8');
  vm.runInNewContext('(function(){'+script+'\nport=3000;})();',context);
  return {app,windows,actions,open:(data={},argv=[])=>app.emit('second-instance',null,argv,'',data)};
}
test('Background launches stay silent; owner activation shows and restores one window',()=>{
  const {windows,open,actions}=desktop();
  open({background:true});assert.equal(windows.length,0);
  open();const w=windows[0];w.emit('ready-to-show');assert.equal(w.visible,true);
  w.minimized=true;open({background:true});assert.equal(w.minimized,true);
  open();assert.equal(w.minimized,false);assert.equal(w.focused,2);assert.equal(windows.length,1);
  assert.throws(()=>actions['studio:reveal']({senderFrame:{url:'https://example.org/'}}),/refused/);
  actions['studio:reveal']({senderFrame:{url:'http://127.0.0.1:3000/'}});
  assert.equal(w.focused,3);
});
