const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
class Sheet {
  constructor(name, rows, parent) { this.name=name; this.rows=structuredClone(rows); this.parent=parent; this.maxRows=Math.max(1000,rows.length); this.cols=Math.max(26,...rows.map(r=>r.length)); }
  setFrozenRows(){} setColumnWidth(){} setColumnWidths(){}
  getName(){return this.name} setName(n){this.name=n;return this} getParent(){return this.parent}
  getLastRow(){let n=this.rows.length;while(n&&!this.rows[n-1]?.some(v=>v!==''))n--;return n}
  getLastColumn(){return Math.max(0,...this.rows.map(r=>r.length))} getMaxRows(){return this.maxRows} getMaxColumns(){return this.cols}
  insertRowsAfter(_,n){this.maxRows+=n} insertColumnsAfter(_,n){this.cols+=n}
  deleteRows(start,n){this.rows.splice(start-1,n);this.maxRows-=n;if(this.afterDelete)this.afterDelete()}
  deleteColumns(_,n){this.cols-=n}
  getRange(r,c,n=1,w=1){const s=this;return {
    getValues(){return Array.from({length:n},(_,i)=>Array.from({length:w},(_,j)=>s.rows[r+i-1]?.[c+j-1]??''))},
    getValue(){return this.getValues()[0][0]},setFontWeight(){return this},setBackground(){return this},setWrap(){return this},
    setValues(rows){rows.forEach((row,i)=>row.forEach((v,j)=>{s.rows[r+i-1]??=[];s.rows[r+i-1][c+j-1]=typeof v==='string'&&v.startsWith("'=")?v.slice(1):v}));return this},
    setValue(v){return this.setValues([[v]])},clearContent(){return this.setValues(Array.from({length:n},()=>Array(w).fill('')))}
  }}
}
class Book {
  constructor(id){this.id=id;this.sheets=[]} getId(){return this.id}getName(){return 'Roster'}getUrl(){return 'https://example.invalid/'+this.id}
  getSheets(){return this.sheets}getSheetByName(n){return this.sheets.find(s=>s.name===n)}
  insertSheet(n){let s=new Sheet(n,[],this);this.sheets.push(s);return s}
}
function harness(){
 const live=new Book('live'),books=new Map([['live',live]]),properties=new Map(),logs=[];
 const ctx={console:{log:v=>logs.push(v),error:v=>logs.push(v)},Map,Set,Date,JSON,Number,String,
  Utilities:{DigestAlgorithm:{SHA_256:'sha256'},computeDigest:(_,s)=>[...crypto.createHash('sha256').update(s).digest()],formatDate:()=> '2026-11'},
  PropertiesService:{getDocumentProperties:()=>({getProperty:k=>properties.get(k)||null,setProperty:(k,v)=>properties.set(k,v),deleteProperty:k=>{if(ctx.failMarker&&k==='rosterHistoryArchivePending'){ctx.failMarker=false;throw Error('interrupted after delete')}properties.delete(k)}})},
  SpreadsheetApp:{getActiveSpreadsheet:()=>live,getActive:()=>({toast(){}}),openById:id=>books.get(id),flush(){},create:()=>{let b=new Book('archive'+books.size);b.insertSheet('Sheet1');books.set(b.id,b);return b}},
  DriveApp:{getFileById:()=>({moveTo(){},getEditors:()=>[],getViewers:()=>[],getOwner:()=>null,getParents:()=>({hasNext:()=>true,next:()=>({createFolder:()=>({getId:()=> 'folder',getEditors:()=>[],getViewers:()=>[]})})})}),getFolderById:()=>({getEditors:()=>[],getViewers:()=>[]})},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}}),getDocumentLock:()=>({waitLock(){},releaseLock(){}})},Classroom:{Courses:{Students:{list(){throw Error('supply fixture')}}}}
 };
 vm.createContext(ctx);for(const f of ['RosterStorage.js','RosterRetention.js','RosterInfo.js'])vm.runInContext(fs.readFileSync(f,'utf8'),ctx);
 function sheet(name,rows){let s=new Sheet(name,rows,live);live.sheets.push(s);return s}
 return {ctx,live,books,properties,sheet};
}
const old='2020-01-01T00:00:00.000Z',recent=new Date().toISOString();
function historyFixture(){const h=harness();h.source=h.sheet('Sync History',[
 ['timestamp','action','status','sisClassId','classroomId','batchId','infoJson','error'],
 [old,'old1','','','','','','=literal'],[old,'old2','','','','','',''],[recent,'keep','','','','','','']]);return h}
test('archives expired history and repeats without duplicating archives', () => {
 const h=historyFixture();assert.equal(h.ctx.rotateRosterSyncHistory_().archived,2);assert.equal(h.source.getLastRow(),2);
 assert.equal(h.ctx.rotateRosterSyncHistory_().archived,0);assert.equal(h.books.size,2);
});
test('retries an interruption before source deletion at the same archive range', () => {
 const h=historyFixture();const original=h.source.deleteRows.bind(h.source);let fail=true;
 h.source.deleteRows=(...args)=>{if(fail){fail=false;throw Error('before delete')}return original(...args)};
 assert.throws(()=>h.ctx.rotateRosterSyncHistory_(),/before delete/);assert.equal(h.source.getLastRow(),4);
 h.ctx.rotateRosterSyncHistory_();assert.equal(h.source.getLastRow(),2);assert.equal(h.books.get('archive1').getSheetByName('Sync History').getLastRow(),3);
});
test('recovers an interruption after source deletion', () => {
 const h=historyFixture();h.ctx.failMarker=true;assert.throws(()=>h.ctx.rotateRosterSyncHistory_(),/interrupted after delete/);
 h.ctx.rotateRosterSyncHistory_();assert.equal(h.source.getLastRow(),2);assert(!h.properties.has('rosterHistoryArchivePending'));
});
test('recovers deletion of the entire expired history', () => {
 const h=historyFixture();h.source.rows.pop();h.ctx.failMarker=true;assert.throws(()=>h.ctx.rotateRosterSyncHistory_(),/interrupted after delete/);
 h.ctx.rotateRosterSyncHistory_();assert.equal(h.source.getLastRow(),1);
});
test('enforces count and age retention and rejects invalid timestamps', () => {
 const h=historyFixture();assert.equal(h.ctx.historyRowsToArchive_(Array.from({length:20007},()=>[recent]),Date.now()),7);
 assert.throws(()=>h.ctx.historyRowsToArchive_([['bad timestamp']],Date.now()),/Invalid/);
});
function studentFixture(){const h=harness();h.students=h.sheet('Students',[
 ['courseId','userId','email','name','profile'],['course1','student1','old','Old','{}'],['course1','removed','gone','Gone','{}']]);
 h.courses=h.sheet('Courses',[['id','fetchedStudents'],['course1','']]);return h}
test('refreshes all roster pages and repeated refreshes do not duplicate members', () => {
 const h=studentFixture();let calls=0;h.ctx.Classroom.Courses.Students.list=(_,o)=>{calls++;return o.pageToken?{students:[{userId:'student2',profile:{emailAddress:'two',name:{fullName:'Two'}}}]}:{students:[{userId:'student1',profile:{emailAddress:'one',name:{fullName:'One'}}}],nextPageToken:'page2'}};
 const summary=h.ctx.fetchAllTheStudents();assert.equal(summary.refreshed,1);assert.equal(summary.memberships,2);assert.equal(calls,2);
 h.courses.rows[1][1]='';h.ctx.fetchAllTheStudents();assert.equal(h.students.getLastRow(),4);assert.equal(h.students.rows.filter(row=>row[1]==='student1').length,1);
});
test('preserves roster data when a course API call fails', () => {
 const h=studentFixture();h.ctx.Classroom.Courses.Students.list=()=>{throw Error('API failed')};
 assert.throws(()=>h.ctx.fetchAllTheStudents(),/failed for 1 courses/);assert.equal(h.students.rows[2][1],'removed');assert.match(h.courses.rows[1][1],/^ERROR:/);
});
test('preserves absent memberships when a later page fails', () => {
 const h=studentFixture();h.ctx.Classroom.Courses.Students.list=(_,o)=>{if(o.pageToken)throw Error('page2 failed');return {students:[{userId:'student1',profile:{emailAddress:'one',name:{fullName:'One'}}}],nextPageToken:'page2'}};
 assert.throws(()=>h.ctx.fetchAllTheStudents(),/failed for 1 courses/);assert.equal(h.students.rows[2][1],'removed');assert.equal(h.students.rows[1][2],'one');
});
test('archives a snapshot before compacting duplicate memberships', () => {
 const h=studentFixture();h.students.rows.push(['course1','student1','new','New','{}']);
 const summary=h.ctx.compactStudentRoster_();assert.equal(summary.removed,1);assert.equal(h.students.rows[1][2],'new');
});

test('keeps live history when archive readback is corrupted', () => {
 const h=historyFixture();
 h.ctx.SpreadsheetApp.flush=()=>{
   const archive=h.books.get('archive1')?.getSheetByName('Sync History');
   if(archive?.rows[1])archive.rows[1][1]='corrupted copy';
 };
 assert.throws(()=>h.ctx.rotateRosterSyncHistory_(),/Archive readback mismatch/);
 assert.equal(h.source.getLastRow(),4);
 assert.equal(h.source.rows[1][1],'old1');
});
