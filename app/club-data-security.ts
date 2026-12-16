const encoder=new TextEncoder();
const decoder=new TextDecoder();

function keyBytes(value:string){
  if(!/^[0-9a-f]{64}$/i.test(value))throw new Error("CLUB_DATA_ENCRYPTION_KEY must contain 32 bytes as 64 hexadecimal characters");
  return Uint8Array.from(value.match(/.{2}/g)!,pair=>Number.parseInt(pair,16));
}

function base64UrlEncode(value:Uint8Array){
  let binary="";
  for(let offset=0;offset<value.length;offset+=0x8000)binary+=String.fromCharCode(...value.subarray(offset,offset+0x8000));
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
}

function base64UrlDecode(value:string){
  const standard=value.replace(/-/g,"+").replace(/_/g,"/");
  const binary=atob(standard+"=".repeat((4-standard.length%4)%4));
  return Uint8Array.from(binary,character=>character.charCodeAt(0));
}

async function cryptoKey(secret:string,usage:KeyUsage[]){
  return crypto.subtle.importKey("raw",keyBytes(secret),{name:"AES-GCM"},false,usage);
}

export async function encryptClubIdentity(value:string,secret:string){
  const normalized=value.trim();
  if(!normalized)return "";
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await cryptoKey(secret,["encrypt"]);
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,encoder.encode(normalized));
  const combined=new Uint8Array(iv.length+encrypted.byteLength);
  combined.set(iv);combined.set(new Uint8Array(encrypted),iv.length);
  return `enc:v1:${base64UrlEncode(combined)}`;
}

export async function decryptClubIdentity(value:string,secret:string){
  if(!value)return "";
  if(!value.startsWith("enc:v1:"))return "";
  const combined=base64UrlDecode(value.slice(7));
  if(combined.length<29)throw new Error("Invalid encrypted club identity");
  const iv=combined.slice(0,12),ciphertext=combined.slice(12);
  const key=await cryptoKey(secret,["decrypt"]);
  const decrypted=await crypto.subtle.decrypt({name:"AES-GCM",iv},key,ciphertext);
  return decoder.decode(decrypted);
}

export function parseProfilePhoto(value:string){
  const match=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=_-]+)$/.exec(value);
  if(!match)throw new Error("Geçerli bir profil fotoğrafı seçin.");
  if(match[2].length>7*1024*1024)throw new Error("Profil fotoğrafı en fazla 5 MB olabilir.");
  const base64=match[2].replace(/-/g,"+").replace(/_/g,"/");
  const binary=atob(base64+"=".repeat((4-base64.length%4)%4));
  if(binary.length>5*1024*1024)throw new Error("Profil fotoğrafı en fazla 5 MB olabilir.");
  const bytes=Uint8Array.from(binary,character=>character.charCodeAt(0));
  return {contentType:match[1],bytes};
}
