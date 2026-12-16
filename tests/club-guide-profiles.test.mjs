import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";

const bundle=await build({entryPoints:["app/club-guide-profiles.ts"],bundle:true,platform:"node",format:"esm",write:false});
const {mergeClubGuideProfiles}=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("a participant's current profile photo appears on the matching club guide",()=>{
  const guides=[{name:"Efe",phone:"+90 541 622 3365",email:"efe@example.com",photo:"",profileSynced:true}];
  const members=[{name:"Efe Kopar",phone:"+90 (541) 622-3365",email:"EFE@example.com",photo:"/api/member-profile/photo?photoFor=member_profile"}];
  const rows=mergeClubGuideProfiles(guides,members);
  assert.equal(rows.length,1);
  assert.equal(rows[0].photo,members[0].photo);
  assert.equal(rows[0].name,guides[0].name);
});

test("unmatched participants remain listed once and existing guide photo is retained without a member photo",()=>{
  const guides=[{name:"Rehber",phone:"+90 555 111 2233",photo:"/api/club-data?photoFor=guide"}];
  const members=[{name:"Katılımcı",phone:"+90 555 444 5566",photo:""}];
  const rows=mergeClubGuideProfiles(guides,members);
  assert.equal(rows.length,2);
  assert.equal(rows[0].photo,guides[0].photo);
  assert.equal(rows[1].name,members[0].name);
});
