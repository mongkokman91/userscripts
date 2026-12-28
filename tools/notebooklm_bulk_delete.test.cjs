'use strict';
// Run from repo root: node tools/notebooklm_bulk_delete.test.cjs
// Synthetic DOM only: no browser session, network, notebook data or actual deletion.
const SCRIPT=require('node:fs').readFileSync(require('node:path').join(__dirname,'../scripts/NotebookLM - Bulk Delete Owned Notebooks.user.js'),'utf8');

const vm=require('node:vm'),assert=require('node:assert/strict');
class FakeElement{
 constructor(tag,attrs={},text=''){this.tag=tag;this.attrs=attrs;this.own=text;this.children=[];this.parent=null;this.style={};this.listeners={};this.disabled=false;this.value='';this.open=false;}
 get isConnected(){return !!this.parent || this.tag==='#document'}
 get textContent(){return [this.own,...this.children.map(x=>x.textContent)].filter(Boolean).join(' ')}
 set textContent(v){this.own=String(v);this.children=[]}
 get innerText(){return this.textContent}
 set id(v){this.attrs.id=v} get id(){return this.attrs.id}
 append(...nodes){for(const n of nodes){n.parent=this;this.children.push(n)}}
 remove(){if(this.parent){this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null}}
 setAttribute(k,v){this.attrs[k]=String(v)}
 getAttribute(k){return this.attrs[k]??null}
 getClientRects(){return this.isConnected&&this.style.display!=='none'?[{}]:[]}
 addEventListener(name,fn){(this.listeners[name] ||= []).push(fn)}
 fire(name){(this.listeners[name]||[]).forEach(fn=>fn({preventDefault(){}}))}
 click(){if(!this.disabled)this.fire('click')}
 showModal(){this.open=true;this.attrs.open=''} close(){this.open=false;delete this.attrs.open}
 focus(){}
 matches(s){s=s.trim();if(s==='*')return true;
 const match=/^([a-z][a-z0-9-]*)?(?:\[([a-z-]+)(?:="([^"]+)")?\])?$/i.exec(s);
 if(!match)return false;let [,tag,key,value]=match;
 return (!tag||this.tag===tag)&&(!key||(key in this.attrs&&(value===undefined||this.attrs[key]===value)));
 }
 descendants(){return this.children.flatMap(c=>[c,...c.descendants()])}
 querySelectorAll(q){const terms=q.split(',').map(s=>s.trim());return this.descendants().filter(el=>terms.some(s=>s.startsWith(':scope > ')?el.parent===this&&el.matches(s.slice(9)):el.matches(s)))}
 closest(q){let n=this;while(n){if(q.split(',').some(s=>n.matches(s)))return n;n=n.parent}return null}
 compareDocumentPosition(other){let root=this;while(root.parent)root=root.parent;const nodes=root.descendants();return nodes.indexOf(this)<nodes.indexOf(other)?4:2}
}
const e=(tag,attrs={},text='')=>new FakeElement(tag,attrs,text);
function fixture(){
 const doc=e('#document'),body=e('body');doc.body=body;doc.createElement=tag=>e(tag);doc.append(body);
 const acc=e('button',{'aria-label':'Google Account: Fixture (fixture@example.invalid)'},'account');
 body.append(acc,e('h2',{},'Recent notebooks'));
 const table=e('table');body.append(table);
 const header=()=>{const row=e('tr');['Title','Sources','Created','Visibility','Role','Actions'].forEach(x=>row.append(e('th',{},x)));return row};
 table.append(header());
 function row(tbl,title,id,role,vis){
  const tr=e('tr');const a=e('a',{href:'/notebook/'+id},title);const titleCell=e('td');titleCell.append(a);
  const visibility=e('td');visibility.append(e('span',{'aria-label':vis},vis==='Private'?'Private':'icon'));
  const action=e('button',{'aria-label':'Project actions'},'...');const actionCell=e('td');actionCell.append(action);
  tr.append(titleCell,e('td',{},'1'),e('td',{},'Today'),visibility,e('td',{},role),actionCell);tbl.append(tr);return action;
 }
 const action=row(table,'One private','11111111-1111-1111-1111-111111111111','Owner','Indicator that this project is private');
 row(table,'Shared owner','22222222-2222-2222-2222-222222222222','Owner','Shared');
 row(table,'Viewer only','33333333-3333-3333-3333-333333333333','Viewer','Private');
 row(table,'Unknown owner','44444444-4444-4444-4444-444444444444','Owner','?');
 body.append(e('h2',{},'Featured notebooks'));
 const featured=e('table');body.append(featured);featured.append(header());row(featured,'Featured owner','55555555-5555-5555-5555-555555555555','Owner','Private');
 let mode='rename', clicks=[], alerts=[],confirmations=[],allow=false,previewMenu;
 action.addEventListener('click',()=>{clicks.push('action');const menu=e('div',{role:'menu'});const item=e('button',{role:'menuitem'},mode==='rename'?'Rename':'Delete');menu.append(item);body.append(menu);
 item.addEventListener('click',()=>{clicks.push('mock-menu');menu.remove();const dialog=e('div',{role:'dialog'});dialog.append(e('h2',{},'Delete notebook?'),e('p',{},'This will be permanently deleted.'));const button=e('button',{},'Delete');button.addEventListener('click',()=>clicks.push('FORBIDDEN-MOCK-CONFIRM'));dialog.append(button);body.append(dialog);});
 });
 const window={alert:m=>alerts.push(m),confirm:m=>{confirmations.push(m);return allow;}};
 const ctx={document:doc,location:{href:'https://notebook.google.com/'},window,Node:{DOCUMENT_POSITION_FOLLOWING:4},getComputedStyle:x=>x.style,URL,setTimeout,GM_registerMenuCommand:(name,fn)=>{previewMenu=fn}};
 return {ctx,doc,acc,clicks,alerts,confirmations,allow:v=>allow=v,mode:v=>mode=v,open:()=>previewMenu()};
}
function panel(f){return f.doc.descendants().find(x=>x.id==='notebooklm-bulk-delete-preview')}
function button(p,t){return p.querySelectorAll('button').find(x=>x.textContent===t)}
function input(p,v){const i=p.querySelectorAll('input')[0];i.value=v;i.fire('input');}
async function run(){
 let f=fixture();vm.runInNewContext(SCRIPT,f.ctx);
 assert.equal(f.clicks.length,0);console.log('PASS no auto-run; entry point registers only');
 let task=f.open(), p=panel(f);assert.ok(p);
 assert.equal(p.querySelectorAll('ol')[0].children.length,1);assert.match(p.querySelectorAll('ol')[0].textContent,/One private/);
 assert.equal(p.querySelectorAll('details')[0].querySelectorAll('li').length,3);assert.doesNotMatch(p.textContent,/Featured owner/);console.log('PASS eligible private owner only; excludes shared/viewer/unknown/featured');
 const proceed=button(p,'Review final warning');assert.equal(proceed.disabled,true);input(p,'DELETE ALL');assert.equal(proceed.disabled,true);
 input(p,'DELETE 1 OWNED NOTEBOOKS');assert.equal(proceed.disabled,false);button(p,'Cancel').click();await task;assert.deepEqual(f.clicks,[]);
 console.log('PASS type exact phrase or cancel');
 task=f.open();p=panel(f);input(p,'DELETE 1 OWNED NOTEBOOKS');button(p,'Review final warning').click();await task;
 assert.match(f.confirmations.at(-1),/FINAL WARNING/);assert.deepEqual(f.clicks,[]);console.log('PASS declining final warning makes no actions');
 task=f.open();p=panel(f);input(p,'DELETE 1 OWNED NOTEBOOKS');f.acc.setAttribute('aria-label','Google Account: Changed');f.allow(true);button(p,'Review final warning').click();await task;
 assert.match(f.alerts.at(-1),/Account or notebook list changed/);assert.deepEqual(f.clicks,[]);console.log('PASS account change stops');
 f.acc.setAttribute('aria-label','Google Account: Fixture (fixture@example.invalid)');task=f.open();p=panel(f);input(p,'DELETE 1 OWNED NOTEBOOKS');button(p,'Review final warning').click();await task;
 assert.deepEqual(f.clicks,['action']);assert.match(f.alerts.at(-1),/native Delete control/);console.log('PASS menu mismatch stops');
 f.doc.querySelectorAll('[role="menu"]')[0].remove();f.mode('unknown-dialog');f.clicks.length=0;task=f.open();p=panel(f);input(p,'DELETE 1 OWNED NOTEBOOKS');button(p,'Review final warning').click();await task;
 assert.deepEqual(f.clicks,['action','mock-menu']);assert.match(f.alerts.at(-1),/does not identify/);console.log('PASS unnamed mock dialog cannot be confirmed');
 assert.match(SCRIPT,/^\/\/ @version\s+1\.0\.0$/m);const up=SCRIPT.match(/^\/\/ @updateURL\s+(\S+)/m)[1],dl=SCRIPT.match(/^\/\/ @downloadURL\s+(\S+)/m)[1];assert.equal(up,dl);
 assert.match(up,/raw\.githubusercontent\.com\/mongkokman91\/userscripts\/main\/scripts\//);console.log('PASS version and update URL');
}
run().catch(e=>{console.error(e);process.exit(1)});
