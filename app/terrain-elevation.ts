export type TerrainPoint={lat:number;lon:number;ele?:number};

type TerrainTile={pixels:Uint8Array; width:number; height:number; channels:number};

// Mapzen's public Terrarium tiles encode metres in RGB. PNG decoding stays on the
// server so the route API can provide elevations without a site-specific token.
export async function decodeTerrariumPng(buffer:ArrayBuffer):Promise<TerrainTile>{
  const bytes=new Uint8Array(buffer);
  if(bytes.length<33||bytes.some((byte,index)=>index<8&&byte!==[137,80,78,71,13,10,26,10][index]))throw new Error("Invalid terrain PNG");
  const view=new DataView(buffer);
  let offset=8,width=0,height=0,channels=0;
  const idat:Uint8Array[]=[];
  while(offset+12<=bytes.length){
    const length=view.getUint32(offset);offset+=4;
    if(length>bytes.length-offset-8)throw new Error("Invalid PNG chunk");
    const type=String.fromCharCode(...bytes.subarray(offset,offset+4));offset+=4;
    if(type==="IHDR"){
      width=view.getUint32(offset);height=view.getUint32(offset+4);
      channels=bytes[offset+9]===2?3:bytes[offset+9]===6?4:0;
      if(width!==256||height!==256||bytes[offset+8]!==8||!channels||bytes[offset+10]!==0||bytes[offset+11]!==0||bytes[offset+12]!==0)throw new Error("Unsupported terrain PNG");
    }
    if(type==="IDAT")idat.push(bytes.slice(offset,offset+length));
    offset+=length+4;
    if(type==="IEND")break;
  }
  if(!channels||!idat.length)throw new Error("Missing terrain pixels");
  const compressed=new Uint8Array(idat.reduce((size,chunk)=>size+chunk.length,0));
  let cursor=0;
  for(const chunk of idat){compressed.set(chunk,cursor);cursor+=chunk.length}
  const stream=new Blob([compressed.buffer]).stream().pipeThrough(new DecompressionStream("deflate"));
  const stride=width*channels;
  const expectedLength=height*(stride+1);
  const reader=stream.getReader();
  const chunks:Uint8Array[]=[];
  let totalLength=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    if(!value)continue;
    totalLength+=value.byteLength;
    if(totalLength>expectedLength){await reader.cancel().catch(()=>undefined);throw new Error("Invalid terrain pixels");}
    chunks.push(value);
  }
  if(totalLength!==expectedLength)throw new Error("Invalid terrain pixels");
  const inflated=new Uint8Array(totalLength);
  let writeOffset=0;
  for(const chunk of chunks){inflated.set(chunk,writeOffset);writeOffset+=chunk.byteLength;}
  const pixels=new Uint8Array(height*stride);
  for(let y=0;y<height;y++){
    const filter=inflated[y*(stride+1)];
    if(filter>4)throw new Error("Invalid terrain filter");
    for(let x=0;x<stride;x++){
      const left=x>=channels?pixels[y*stride+x-channels]:0;
      const up=y?pixels[(y-1)*stride+x]:0;
      const upperLeft=y&&x>=channels?pixels[(y-1)*stride+x-channels]:0;
      let predictor=0;
      if(filter===1)predictor=left;
      if(filter===2)predictor=up;
      if(filter===3)predictor=Math.floor((left+up)/2);
      if(filter===4){const p=left+up-upperLeft,a=Math.abs(p-left),b=Math.abs(p-up),c=Math.abs(p-upperLeft);predictor=a<=b&&a<=c?left:b<=c?up:upperLeft}
      pixels[y*stride+x]=(inflated[y*(stride+1)+1+x]+predictor)&255;
    }
  }
  return {pixels,width,height,channels};
}

async function cachedFetch(url: string, cacheOrigin?: string) {
  const cacheStorage = typeof caches !== "undefined" ? caches as CacheStorage & { default?: Cache } : null;
  const cache = cacheStorage?.default;
  const cacheKey = cache && cacheOrigin ? new Request(`${cacheOrigin}/__connecttrail/terrain/${encodeURIComponent(url)}`, { method: "GET" }) : null;
  if (cache && cacheKey) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch { /* önbellek okunamazsa ağdan devam */ }
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (cache && cacheKey && response.ok) {
    try {
      const headers = new Headers();
      const contentType = response.headers.get("content-type");
      if (contentType) headers.set("content-type", contentType);
      headers.set("cache-control", "public, max-age=86400");
      await cache.put(cacheKey, new Response(response.clone().body, { status: 200, headers }));
    } catch { /* önbellek yazılamazsa yanıt yine döner */ }
  }
  return response;
}

async function mapzenElevations(points:TerrainPoint[],cacheOrigin?:string):Promise<Array<number|null>>{
  const zoom=12,scale=2**zoom;
  const locations=points.map(point=>{
    const x=(point.lon+180)/360*scale;
    const latitude=Math.max(-85,Math.min(85,point.lat))*Math.PI/180;
    const y=(1-Math.asinh(Math.tan(latitude))/Math.PI)/2*scale;
    return {tileX:Math.floor(x),tileY:Math.floor(y),pixelX:Math.min(255,Math.floor((x%1)*256)),pixelY:Math.min(255,Math.floor((y%1)*256))};
  });
  const tiles=new Map<string,Promise<TerrainTile|null>>();
  const values=await Promise.all(locations.map(async location=>{
    const key=`${location.tileX}/${location.tileY}`;
    if(!tiles.has(key))tiles.set(key,(async()=>{
      for(const origin of ["https://s3.amazonaws.com/elevation-tiles-prod","https://elevation-tiles-prod.s3.amazonaws.com"]){
        try{
          const response=await cachedFetch(`${origin}/terrarium/${zoom}/${key}.png`,cacheOrigin);
          if(response.ok)return await decodeTerrariumPng(await response.arrayBuffer());
        }catch{}
      }
      throw new Error("Terrain tile unavailable");
    })().catch(()=>null));
    const tile=await tiles.get(key)!;
    if(!tile)return null;
    const index=(location.pixelY*tile.width+location.pixelX)*tile.channels;
    const elevation=tile.pixels[index]*256+tile.pixels[index+1]+tile.pixels[index+2]/256-32768;
    if(!Number.isFinite(elevation)||Math.abs(elevation)>10000)return null;
    return elevation;
  }));
  return values;
}

async function mapboxElevations(points:TerrainPoint[],accessToken:string,cacheOrigin?:string):Promise<number[]>{
  return Promise.all(points.map(async point=>{
    const url=new URL(`https://api.mapbox.com/v4/mapbox.mapbox-terrain-v2/tilequery/${point.lon},${point.lat}.json`);
    url.searchParams.set("access_token",accessToken);
    url.searchParams.set("layers","contour");
    url.searchParams.set("limit","1");
    const response=await cachedFetch(url.href,cacheOrigin);
    if(!response.ok)throw new Error("Terrain query failed");
    const data=await response.json() as {features?:Array<{properties?:{ele?:number}}>};
    const elevation=data.features?.[0]?.properties?.ele;
    if(typeof elevation!=="number"||!Number.isFinite(elevation))throw new Error("Terrain elevation unavailable");
    return elevation;
  }));
}

export async function enrichTerrainElevation(points:TerrainPoint[],accessToken?:string,cacheOrigin?:string):Promise<TerrainPoint[]>{
  if(points.length<2)return points;
  const sampleCount=Math.min(32,points.length);
  const indexes=Array.from({length:sampleCount},(_,index)=>Math.round(index*(points.length-1)/(sampleCount-1)));
  try{
    const samples=indexes.map(index=>points[index]);
    let elevations:Array<number|null>;
    if(accessToken){try{elevations=await mapboxElevations(samples,accessToken,cacheOrigin)}catch{elevations=await mapzenElevations(samples,cacheOrigin)}}
    else elevations=await mapzenElevations(samples,cacheOrigin);
    const known=indexes.flatMap((routeIndex,sampleIndex)=>{
      const elevation=elevations[sampleIndex];
      return elevation===null?[]:[{index:routeIndex,elevation}];
    });
    if(known.length<2)return points;
    let segment=0;
    return points.map((point,index)=>{
      while(segment<known.length-2&&index>known[segment+1].index)segment++;
      const start=known[segment],end=known[Math.min(segment+1,known.length-1)];
      const ratio=Math.max(0,Math.min(1,end.index===start.index?0:(index-start.index)/(end.index-start.index)));
      return {...point,ele:Math.round(start.elevation+(end.elevation-start.elevation)*ratio)};
    });
  }catch{return points}
}
