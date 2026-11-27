const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const teacher = (id, email) => ({sourcedId:id, email, role:'teacher', status:'active'});
const enrollment = (id, primary=true) => ({user:{sourcedId:id}, class:{sourcedId:'c'}, role:'teacher', primary, status:'active'});
function harness() {
  const row={sisClassId:'c',sisSchoolId:'s',gcId:'gc',gcOwnerEmail:'override@example.invalid',syncStatus:'created',notes:'keep',archiveResult:'keep history'};
  const table={getRow:()=>row,updateRow:patch=>Object.assign(row,patch)};
  const ctx={console:{log(){},warn(){},error(){}},getSISUrl:()=> 'https://sis.invalid',authenticateWithSIS:()=> 'test',
    SpreadsheetApp:{getActiveSpreadsheet:()=>({getSheetByName:()=>({})})},
    ensureHeaderColumns:()=>({added:0}),clearSISClassCache(){},getSISClassesTable:()=>table,
    logOperation(){},getSyncSetting:()=>'',getSyncedClass:()=>row};
  vm.createContext(ctx);
  for (const file of ['SISTeacherRefresh.js','SISSync.js','AspenClassroomConnector.js','SISMenu.js']) vm.runInContext(fs.readFileSync(file,'utf8'),ctx);
  return {ctx,row,table};
}
function api(ctx, users, enrollments, failure) {
  ctx.UrlFetchApp={fetch(url){
    assert(!url.includes('/students'));
    if(url.includes('/enrollments')) assert(url.includes(encodeURIComponent("role='teacher'")));
    const status = failure || (url.includes('/teachers/') ? 500:200);
    return {getResponseCode:()=>status,getContentText:()=>JSON.stringify(url.includes('/enrollments')?{enrollments}:{users})};
  }};
}
test('unassigned becomes assigned and A becomes B without changing recorded ownership, ID, history or overrides',()=>{
  const {ctx,row}=harness();
  api(ctx,[],[]);ctx.refreshSISTeacherMetadataForClass('c','s');assert.equal(row.sisTeacherLookupStatus,'empty');
  for(const [id,email] of [['a','a@example.invalid'],['b','b@example.invalid']]) {
    api(ctx,[teacher(id,email)],[enrollment(id)]);ctx.refreshSISTeacherMetadataForClass('c','s');assert.equal(row.sisExpectedOwnerEmail,email);
  }
  assert.equal(row.gcOwnerEmail,'override@example.invalid');assert.equal(row.gcId,'gc');assert.equal(row.syncStatus,'created');assert.equal(row.notes,'keep');assert.equal(row.archiveResult,'keep history');
});
test('API failures, malformed response, and unresolved enrollment users preserve last valid snapshot',()=>{
  const {ctx,row}=harness();api(ctx,[teacher('a','a@example.invalid')],[enrollment('a')]);ctx.refreshSISTeacherMetadataForClass('c','s');
  const snapshot=row.sisTeacherSnapshot,checked=row.sisTeacherCheckedAt;
  for(const failure of [403,500]){api(ctx,[],[],failure);ctx.refreshSISTeacherMetadataForClass('c','s');assert.equal(row.sisTeacherLookupStatus,'api_failure');assert.equal(row.sisTeacherSnapshot,snapshot);assert.equal(row.sisTeacherCheckedAt,checked);}
  api(ctx,[],[enrollment('unknown')]);const result=ctx.refreshSISTeacherMetadataForClass('c','s');assert(result.teacherResponseEmpty);assert.equal(row.sisTeacherLookupStatus,'api_failure');assert.equal(row.sisExpectedOwnerEmail,'a@example.invalid');
  ctx.UrlFetchApp={fetch:()=>({getResponseCode:()=>200,getContentText:()=> '{}'})};ctx.refreshSISTeacherMetadataForClass('c','s');assert.equal(row.sisTeacherLookupStatus,'api_failure');assert.equal(row.sisTeacherSnapshot,snapshot);
});
test('missing email and ambiguous primaries differ from unassigned; a unique primary takes precedence',()=>{
  const {ctx}=harness();
  assert.equal(ctx.classifySISTeacherAssignment([teacher('a','')],[enrollment('a')]).status,'missing_email');
  const users=[teacher('b','b@example.invalid'),teacher('a','a@example.invalid')];
  assert.equal(ctx.classifySISTeacherAssignment(users,[enrollment('b',false),enrollment('a')]).ownerEmail,'a@example.invalid');
  const result=ctx.classifySISTeacherAssignment(users,[enrollment('a'),enrollment('b')]);assert.equal(result.status,'ambiguous_primary');assert.equal(result.ownerEmail,'b@example.invalid');assert.equal(result.ownerBasis,'first_listed_primary');assert(result.warning);
  assert.equal(ctx.classifySISTeacherAssignment(users,[enrollment('a',false),enrollment('b',false)]).status,'ambiguous_primary');
});
test('already-created manual creation refreshes metadata but cannot create or rewrite ownership',()=>{
  const {ctx,row}=harness();const assignment=ctx.classifySISTeacherAssignment([teacher('b','b@example.invalid')],[enrollment('b')]);
  ctx.gatherClassroomData=()=>({sisClass:{sourcedId:'c'},teacherAssignment:assignment});ctx.createGoogleClassroom=()=>assert.fail('must not create');
  assert(ctx.createAndLogCourseIfNotAlreadyCreated('c').alreadyExists);assert.equal(row.sisExpectedOwnerEmail,'b@example.invalid');assert.equal(row.gcOwnerEmail,'override@example.invalid');
});
test('scheduled create refreshes created and disabled rows before eligibility checks',()=>{
  const {ctx,row}=harness();const refreshed=[];row.gcId='';ctx.getSISClassesWithFilter=()=>[{sourcedId:'c',school:{sourcedId:'s'}},{sourcedId:'d',school:{sourcedId:'s'}}];
  ctx.getSISClassesTable=()=>({getRow:id=>id==='c'?{gcId:'existing'}:null});
  ctx.refreshSISTeacherMetadataForClass=(id,school)=>{refreshed.push([id,school]);return {status:'assigned'}};
  ctx.applyTermSettingsToParams=()=>({createEnabled:false});ctx.createGoogleClassroom=()=>assert.fail('disabled');
  const result=ctx.scheduledCreateSISSyncClasses();assert.deepEqual(refreshed,[['c','s'],['d','s']]);assert.equal(result.alreadyExists,1);assert.equal(result.skipped,1);
});
test('failed lookup prevents new creation and never writes skipped/unassigned status',()=>{
  const {ctx,row}=harness();row.gcId='';ctx.gatherClassroomData=()=>({sisClass:{sourcedId:'c'},teacherAssignment:{status:'api_failure',error:'HTTP 500'}});
  ctx.applyTermSettingsToParams=()=>({createEnabled:true,params:{}});ctx.recordSISClass=()=>assert.fail('must not record missing teacher');ctx.createGoogleClassroom=()=>assert.fail('must not create');
  assert.throws(()=>ctx.createAndLogCourseIfNotAlreadyCreated('c'),/Teacher lookup failed/);assert.equal(row.syncStatus,'created');
});
test('creation uses fresh mapping, preserves explicit owner override and does not re-fetch for conversion',()=>{
  const {ctx,row}=harness();row.gcId='';let fetches=0,created;
  const assignment=ctx.classifySISTeacherAssignment([teacher('b','b@example.invalid')],[enrollment('b')]);
  ctx.gatherClassroomData=()=>{fetches++;return {sisClass:{sourcedId:'c'},teacherAssignment:assignment,ownerId:'b@example.invalid',name:'Class'}};
  ctx.applyTermSettingsToParams=(_,params)=>({createEnabled:true,params});ctx.recordSISClass=()=>{};
  ctx.createGoogleClassroom=params=>{created=params;return {id:'new'}};
  const result=ctx.createAndLogCourseIfNotAlreadyCreated('c',{ownerId:'intentional@example.invalid'},()=>({}));
  assert.equal(fetches,1);assert.equal(created.ownerId,'intentional@example.invalid');assert.equal(result.classroomId,'new');
});
test('teacher pagination includes every page and rejects a broken teacher filter',()=>{
  const {ctx}=harness();const first=Array.from({length:100},(_,i)=>teacher('t'+i,'t'+i+'@example.invalid'));
  const urls=[];ctx.UrlFetchApp={fetch(url){urls.push(url);const data=url.includes('/enrollments')?{enrollments:[enrollment('t100')]}:{users:url.includes('offset=100')?[teacher('t100','last@example.invalid')]:first};return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(data)}}};
  assert.equal(ctx.lookupSISTeacherAssignment('c','s').ownerEmail,'last@example.invalid');assert(urls.some(u=>u.includes('offset=100')));
  api(ctx,[],[{...enrollment('bad'),role:'student'}]);assert.equal(ctx.lookupSISTeacherAssignment('c','s').status,'api_failure');
});
test('audit reads all Classroom teacher pages, resolves numeric owner ID, and reports differences',()=>{
  const {ctx,row}=harness();let pages=0;
  ctx.Classroom={Courses:{get:()=>({ownerId:'123',courseState:'ACTIVE'}),Teachers:{list:(_,options)=>{pages++;return options.pageToken?{teachers:[{profile:{emailAddress:'extra@example.invalid'}}]}:{teachers:[{profile:{emailAddress:'a@example.invalid'}}],nextPageToken:'next'}}}},UserProfiles:{get:id=>{assert.equal(id,'123');return {emailAddress:'a@example.invalid'}}}};
  const assignment=ctx.classifySISTeacherAssignment([teacher('b','b@example.invalid')],[enrollment('b')]);const result=ctx.auditSISClassroomTeachers(row,assignment);
  assert.equal(pages,2);assert(result.findings.includes('wrong_owner'));assert.equal(result.missingTeachers[0],'b@example.invalid');assert.equal(result.formerOrExtraTeachers.length,2);assert.equal(row.gcOwnerEmail,'override@example.invalid');
});
test('permission failure stays unresolved; failed SIS lookup cannot imply former or missing teachers',()=>{
  const {ctx,row}=harness();ctx.Classroom={Courses:{get:()=>{throw Error('403 forbidden')}}};
  const result=ctx.auditSISClassroomTeachers(row,{status:'api_failure',error:'500',teacherEmails:[]});assert.equal(result.unresolved.length,2);assert(!result.findings.includes('missing_course'));assert.equal(result.formerOrExtraTeachers,undefined);
});
test('daily refresh orders oldest attempts first, ignores term enablement, isolates row writes',()=>{
  const {ctx}=harness(),seen=[];ctx.readSISTeacherClassRows=()=>[{sisClassId:'new',sisTeacherAttemptAt:'2026-11-27'},{sisClassId:'old'}];
  ctx.refreshSISTeacherMetadataForClass=id=>{seen.push(id);if(id==='old')throw Error('write failure');return {status:'assigned'}};
  const result=ctx.scheduledRefreshSISTeacherMetadata();assert.deepEqual(seen,['old','new']);assert.equal(result.writeFailures,1);assert.equal(result.assigned,1);
});
test('column migration expands the physical grid and preserves existing column order',()=>{
  const ctx={};vm.createContext(ctx);vm.runInContext(fs.readFileSync('SISArchive.js','utf8'),ctx);
  const headers=['sisClassId','notes'];let max=2;const sheet={getLastColumn:()=>headers.length,getMaxColumns:()=>max,insertColumnsAfter:(after,count)=>{assert.equal(after,max);max+=count},getRange:(r,c,_,width)=>({getValues:()=>[headers.slice()],setValue:value=>{assert(c<=max);headers[c-1]=value}})};
  assert.equal(ctx.ensureHeaderColumns(sheet,['new','new','notes']).added,1);assert.deepEqual(headers,['sisClassId','notes','new']);assert.equal(max,3);
});
test('missing-email refresh preserves the last complete expected assignment',()=>{
  const {ctx,row}=harness();api(ctx,[teacher('a','a@example.invalid')],[enrollment('a')]);ctx.refreshSISTeacherMetadataForClass('c','s');const snapshot=row.sisTeacherSnapshot;
  api(ctx,[teacher('b','')],[enrollment('b')]);ctx.refreshSISTeacherMetadataForClass('c','s');assert.equal(row.sisTeacherLookupStatus,'missing_email');assert.equal(row.sisExpectedOwnerEmail,'a@example.invalid');assert.equal(row.sisTeacherSnapshot,snapshot);
});
test('a failed preview cannot prevent later rows from refreshing',()=>{
  const {ctx}=harness();const seen=[];ctx.getSISClassesWithFilter=()=>[{sourcedId:'a'},{sourcedId:'b'}];ctx.previewClass=id=>{seen.push(id);if(id==='a')throw Error('lookup failed');return {success:true}};
  const result=ctx.previewClasses();assert.deepEqual(seen,['a','b']);assert.equal(result[0].success,false);assert.equal(result[1].success,true);
});
test('preview and pending/error records cannot erase existing IDs, owners or history',()=>{
  const {ctx,row,table}=harness();vm.runInContext(fs.readFileSync('SISClassesSheet.js','utf8'),ctx);ctx.getSISClassesTable=()=>table;
  row.syncStatus='failed';ctx.recordSISClass({sourcedId:'c'},'preview',{gcOwnerEmail:'new@example.invalid'});assert.equal(row.gcOwnerEmail,'override@example.invalid');assert.equal(row.syncStatus,'failed');
  ctx.recordSISClass({sourcedId:'c'},'failed',{error:'test'});assert.equal(row.gcId,'gc');assert.equal(row.gcOwnerEmail,'override@example.invalid');assert.equal(row.notes,'keep');assert.equal(row.archiveResult,'keep history');
});
test('multiple primaries create for the first listed primary, keep the warning and preserve recorded courses',()=>{
  const {ctx,row}=harness();const assignment=ctx.classifySISTeacherAssignment([teacher('b','b@example.invalid'),teacher('a','a@example.invalid')],[enrollment('a'),enrollment('b')]);
  ctx.gatherClassroomData=()=>({sisClass:{sourcedId:'c'},teacherAssignment:assignment,ownerId:assignment.ownerEmail,name:'Class'});
  let created=0;ctx.createGoogleClassroom=params=>{created++;assert.equal(params.ownerId,'b@example.invalid');return {id:'new'}};
  assert(ctx.createAndLogCourseIfNotAlreadyCreated('c').alreadyExists);assert.equal(created,0);assert.equal(row.gcOwnerEmail,'override@example.invalid');assert.equal(row.sisTeacherLookupStatus,'ambiguous_primary');assert(row.sisTeacherError.includes('first listed'));
  row.gcId='';ctx.applyTermSettingsToParams=()=>({createEnabled:true,params:{}});ctx.recordSISClass=()=>{};
  assert.equal(ctx.createAndLogCourseIfNotAlreadyCreated('c',{},()=>({})).classroomId,'new');assert.equal(created,1);
});
test('a unique primary beats the first non-primary, while ties follow teacher-user order',()=>{
  const {ctx}=harness();const users=[teacher('extra','extra@example.invalid'),teacher('b','b@example.invalid'),teacher('a','a@example.invalid')];
  assert.equal(ctx.classifySISTeacherAssignment(users,[enrollment('a'),enrollment('b',false)]).ownerEmail,'a@example.invalid');
  const tied=ctx.classifySISTeacherAssignment(users,[enrollment('a'),enrollment('b')]);assert.equal(tied.ownerEmail,'b@example.invalid');
  const noPrimary=ctx.classifySISTeacherAssignment(users,[enrollment('a',false),enrollment('b',false)]);assert.equal(noPrimary.ownerEmail,'extra@example.invalid');assert.equal(noPrimary.ownerBasis,'first_listed_teacher');
});
test('audit describes an ambiguous-owner fallback difference without claiming a wrong owner',()=>{
  const {ctx,row}=harness();const assignment=ctx.classifySISTeacherAssignment([teacher('b','b@example.invalid'),teacher('a','a@example.invalid')],[enrollment('a'),enrollment('b')]);
  ctx.Classroom={Courses:{get:()=>({ownerId:'actual'}),Teachers:{list:()=>({teachers:[{profile:{emailAddress:'a@example.invalid'}}]})}},UserProfiles:{get:()=>({emailAddress:'a@example.invalid'})}};
  const result=ctx.auditSISClassroomTeachers(row,assignment);assert(result.findings.includes('owner_differs_from_fallback'));assert(!result.findings.includes('wrong_owner'));assert(result.unresolved.includes('ambiguous_primary'));assert.equal(row.gcOwnerEmail,'override@example.invalid');
});
test('a later enrollment API failure cannot expose a partial teacher as an owner',()=>{
  const {ctx}=harness();ctx.UrlFetchApp={fetch:url=>({getResponseCode:()=>url.includes('/enrollments')?500:200,getContentText:()=>JSON.stringify({users:[teacher('a','a@example.invalid')]})})};
  const result=ctx.lookupSISTeacherAssignment('c','s');assert.equal(result.status,'api_failure');assert.equal(result.owner,null);assert.equal(result.ownerEmail,'');
});
test('primary=true aides remain expected members but cannot displace the teacher owner',()=>{
  const {ctx}=harness();const aide={...teacher('aide','aide@example.invalid'),role:'aide'};
  const result=ctx.classifySISTeacherAssignment([aide,teacher('lead','lead@example.invalid')],[enrollment('aide'),enrollment('lead')]);
  assert.equal(result.status,'assigned');assert.equal(result.ownerEmail,'lead@example.invalid');assert.equal(result.ambiguousPrimary,false);assert.equal(result.primaryIds.length,2);assert.equal(result.ownerPrimaryIds.length,1);assert(result.teacherEmails.includes('aide@example.invalid'));
  api(ctx,[aide,teacher('lead','lead@example.invalid')],[enrollment('aide'),enrollment('lead')]);assert.equal(ctx.lookupSISTeacherAssignment('c','s').ownerEmail,'lead@example.invalid');
});
test('aides do not count in teacher ties or become the fallback owner',()=>{
  const {ctx}=harness();const aide={...teacher('aide','aide@example.invalid'),role:'aide'};
  const tied=ctx.classifySISTeacherAssignment([aide,teacher('b','b@example.invalid'),teacher('a','a@example.invalid')],[enrollment('aide'),enrollment('a'),enrollment('b')]);assert.equal(tied.ownerEmail,'b@example.invalid');assert.equal(tied.ownerBasis,'first_listed_primary');assert.equal(tied.status,'ambiguous_primary');
  const onlyAidePrimary=ctx.classifySISTeacherAssignment([aide,teacher('lead','lead@example.invalid')],[enrollment('aide'),enrollment('lead',false)]);assert.equal(onlyAidePrimary.ownerEmail,'lead@example.invalid');assert.equal(onlyAidePrimary.ownerBasis,'sole_teacher');
});
test('aide-only classes are a distinct no-teacher-owner condition and cannot create automatically',()=>{
  const {ctx,row}=harness();const assignment=ctx.classifySISTeacherAssignment([{...teacher('aide','aide@example.invalid'),role:'aide'}],[enrollment('aide')]);
  assert.equal(assignment.status,'no_teacher_owner');assert.equal(assignment.owner,null);assert.equal(assignment.teacherEmails[0],'aide@example.invalid');
  row.gcId='';ctx.gatherClassroomData=()=>({sisClass:{sourcedId:'c'},teacherAssignment:assignment});ctx.applyTermSettingsToParams=()=>({createEnabled:true,params:{}});ctx.createGoogleClassroom=()=>assert.fail('must not create for an aide');assert.throws(()=>ctx.createAndLogCourseIfNotAlreadyCreated('c'),/no_teacher_owner/);
});
