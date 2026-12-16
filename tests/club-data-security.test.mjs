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
  const parsed=parseProfilePhoto("data:image/jpeg;base64,SGVsbG8=");
  assert.equal(parsed.contentType,"image/jpeg");
  assert.equal(new TextDecoder().decode(parsed.bytes),"Hello");
  assert.throws(()=>parseProfilePhoto("data:image/svg+xml;base64,PHN2Zz4="),/Geçerli bir profil fotoğrafı/);
});
