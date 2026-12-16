import {getIdentity,identityFailure} from '../../../server-identity';
export async function POST(request:Request){try{const identity=await getIdentity(request);return Response.json({ok:true},{headers:{'set-cookie':`ct_session=${encodeURIComponent(identity.authorization.slice(7))}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=3600`,'cache-control':'no-store'}})}catch(error){return identityFailure(error)}}
export async function DELETE(){return Response.json({ok:true},{headers:{'set-cookie':'ct_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0','cache-control':'no-store'}})}
