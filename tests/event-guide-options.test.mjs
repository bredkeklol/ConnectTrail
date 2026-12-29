import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../app/event-guide-options.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const module={exports:{}};new Function('module','exports',compiled)(module,module.exports);
const {buildEventGuideOptions}=module.exports;

test('active club participants are available for lead and sweep assignments without attendance labels',()=>{
  assert.deepEqual(buildEventGuideOptions('Yönetici',[],[{name:'Aktif Katılımcı',clubMemberOnly:true,guideEligible:false}]),[
    {name:'Yönetici',member:false},{name:'Aktif Katılımcı',member:true}
  ]);
  assert.equal(buildEventGuideOptions('Yönetici',[],[{name:'Aktif Katılımcı',clubMemberOnly:true,guideEligible:false,userId:'participant-id'}])[1].userId,'participant-id');
  assert.deepEqual(buildEventGuideOptions('Yönetici',[],[{name:'Yönetici',clubMemberOnly:true,guideEligible:false,userId:'owner-id'}]),[
    {name:'Yönetici',member:false,userId:'owner-id'}
  ]);
  assert.deepEqual(buildEventGuideOptions('Yönetici',[],[{name:'katilimci.ornek@gmail.com',userId:'participant-id'}]),[
    {name:'Yönetici',member:false},{name:'Katilimci Ornek',member:true,userId:'participant-id'}
  ]);
});

test('pending and rejected accounts are excluded and duplicate people appear once',()=>{
  const options=buildEventGuideOptions('Yönetici',[{name:'Ayşe',invitationStatus:'accepted'}],[
    {name:'ayşe',clubMemberOnly:true,guideEligible:false},
    {name:'Bekleyen',pending:true,clubMemberOnly:true},
    {name:'Reddedilen',invitationStatus:'rejected',clubMemberOnly:true}
  ]);
  assert.deepEqual(options,[{name:'Yönetici',member:false},{name:'Ayşe',member:false}]);
});
