import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source=fs.readFileSync("app/event-guide-assignment.ts","utf8");
const module={exports:{}};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports});
const {eventStaffRole,isAssignedLeadGuide,eventParticipantResponses,attendanceCheckParticipants}=module.exports;

test("assigned lead identity works even when profile name casing or spacing differs",()=>{
  const event={leadGuide:"EFE KOPAR",leadGuideUserId:"guide-1",sweepGuide:"Artçı",sweepGuideUserId:"sweep-1"};
  assert.equal(isAssignedLeadGuide(event,"Efe  Kopar","guide-1"),true);
  assert.equal(eventStaffRole(event,"başka ad","guide-1"),"Ana Rehber");
  assert.equal(eventStaffRole(event," Efe   Kopar "),"Ana Rehber");
  assert.equal(isAssignedLeadGuide(event,"Başka kişi","other-user"),false);
});

test("attendance checklist includes every approved joining attendee, including a previously marked absence",()=>{
  const event={leadGuide:"Efe Kopar",leadGuideUserId:"guide-1",sweepGuide:"Artçı",sweepGuideUserId:"sweep-1",responses:[
    {name:"Efe Kopar",userId:"guide-1",status:"joining",approved:true},
    {name:"Artçı",userId:"sweep-1",status:"joining",approved:true},
    {name:"Ayşe Yılmaz",userId:"member-1",status:"joining",approved:true,absent:true},
    {name:"Mehmet Kaya",userId:"member-2",status:"joining",approved:true},
    {name:"Düşünen Üye",userId:"member-3",status:"thinking",approved:false},
    {name:"Onaysız Üye",userId:"member-4",status:"joining",approved:false},
  ]};
  assert.deepEqual(Array.from(attendanceCheckParticipants(event),item=>item.name),["Ayşe Yılmaz","Mehmet Kaya"]);
});

test("event attendee totals exclude guide responses and count a duplicated account once",()=>{
  const event={leadGuide:"Efe Kopar",leadGuideUserId:"guide-1",sweepGuide:"Artçı",sweepGuideUserId:"sweep-1",responses:[
    {name:"Efe Kopar",userId:"guide-1",status:"joining",approved:true},
    {name:"Artçı",userId:"sweep-1",status:"joining",approved:true},
    {name:"Ayşe Yılmaz",userId:"member-1",status:"joining",approved:true},
    {name:"Mehmet Kaya",userId:"member-2",status:"joining",approved:true},
    {name:"Zeynep Demir",userId:"member-3",status:"joining",approved:true},
    {name:"Zeynep Demir",userId:"member-3",status:"joining",approved:true},
  ]};
  const participants=eventParticipantResponses(event);
  assert.equal(participants.filter(row=>row.status==="joining").length,3);
  assert.equal(participants.filter(row=>row.approved).length,3);
});
