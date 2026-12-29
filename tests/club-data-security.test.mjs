import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundle=await build({entryPoints:["app/club-data-security.ts"],bundle:true,platform:"node",format:"esm",write:false});
const {decryptClubIdentity,encryptClubIdentity,parseProfilePhoto}=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

test("club identity is encrypted at rest and decrypts only with its secret key",async()=>{
  const secret="3f".repeat(32);const identity="12345678901";
  const ciphertext=await encryptClubIdentity(identity,secret);
  assert.notEqual(ciphertext,identity);
  assert.equal(ciphertext.startsWith("enc:v1:"),true);
  assert.equal(await decryptClubIdentity(ciphertext,secret),identity);
  await assert.rejects(decryptClubIdentity(ciphertext,"a4".repeat(32)));
});

test("profile photo parser accepts supported images and rejects other formats",()=>{
  const jpeg=Buffer.from([0xFF,0xD8,0xFF,0xE0,0x00,0x10,0x4A,0x46]).toString("base64");
  const parsed=parseProfilePhoto(`data:image/jpeg;base64,${jpeg}`);
  assert.equal(parsed.contentType,"image/jpeg");
  assert.deepEqual(Array.from(parsed.bytes.subarray(0,4)),[0xFF,0xD8,0xFF,0xE0]);
  assert.throws(()=>parseProfilePhoto("data:image/jpeg;base64,SGVsbG8="),/Geçerli bir profil fotoğrafı/);
  assert.throws(()=>parseProfilePhoto("data:image/svg+xml;base64,PHN2Zz4="),/Geçerli bir profil fotoğrafı/);
});
