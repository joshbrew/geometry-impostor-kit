import {DEFAULT_MAX_SHEET_PIXELS,geometryImpostorManifest,repackGeometryImpostor} from './geometryImpostor.js';

const channels={albedo:'albedo',normals:'normalMap',depth:'depthMap',emissive:'emissiveMap',materials:'materialMap'};

export function impostorSheetCanvas(pixels, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(width,height);
  const stride = width * 4;
  for (let y = 0; y < height; y++) image.data.set(pixels.subarray(y*stride,(y+1)*stride),(height-1-y)*stride);
  ctx.putImageData(image,0,0);
  return canvas;
}

export function impostorSheetFilename(name,index,pageCount) {
  return pageCount===1?`${name}.png`:`${name}-${String(index+1).padStart(String(pageCount).length, '0')}.png`;
}

export function exportImpostorMetadata(atlas,{origin=[0,0,0],prefix=''}={}) {
  const manifest={...geometryImpostorManifest(atlas),origin};
  for(const page of manifest.pages){
    page.files=Object.fromEntries(Object.entries(channels).filter(([,key])=>atlas.maps?.[key]??!!atlas[key])
      .map(([name])=>[name,prefix+impostorSheetFilename(name,page.index,manifest.pages.length)]));
  }
  return new Blob([JSON.stringify(manifest,null,2)],{type:'application/json'});
}

export async function exportImpostorPage(atlas,index,{outputs=Object.keys(channels)}={}) {
  const page=atlas.bakePage?atlas.plan.pages[index]:(index===0&&atlas.normalMap?atlas:atlas.pages?.[index]);
  if(!page)throw new RangeError('Invalid atlas page index');
  const {width,height}=page;
  const files={};
  const keys=outputs.map(name=>channels[name]);
  // For a large page, rasterize and encode one channel at a time to bound
  // memory independently of the number of maps the caller requests.
  const maps=atlas.bakePage&&width*height<=DEFAULT_MAX_SHEET_PIXELS?atlas.bakePage(index,{outputs:keys}):page;
  for(const name of outputs){
    const key=channels[name];
    const pixels=atlas.bakePage&&width*height>DEFAULT_MAX_SHEET_PIXELS&&atlas.maps[key]?atlas.bakePage(index,{outputs:[key]})[key]:maps[key];
    files[name]=pixels?await new Promise((resolve,reject)=>{
      const canvas=impostorSheetCanvas(pixels,width,height);
      canvas.toBlob(blob=>{
        canvas.width=canvas.height=0;
        blob?resolve(blob):reject(new Error('PNG export failed'));
      },'image/png');
    }):null;
  }
  return files;
}

export async function exportImpostorAtlas(source,{origin=[0,0,0],layout,columns,maxSheetSize,maxSheetPixels,onPage}={}) {
  if(source.bakePage&&(layout!==undefined&&layout!==source.plan.layout||columns!==undefined&&columns!==source.plan.columns||
    maxSheetSize!==undefined&&maxSheetSize!==source.plan.maxSheetSize||maxSheetPixels!==undefined&&maxSheetPixels!==source.plan.maxSheetPixels)){
    throw new Error('Set layout and sheet limits when creating an on-demand bake.');
  }
  const options={layout:layout??(columns===undefined?source.plan?.layout??'angular':'compact'),
    columns:columns??(layout?undefined:source.width/source.tileSize),
    maxSheetSize:maxSheetSize??source.plan?.maxSheetSize,maxSheetPixels:maxSheetPixels??source.plan?.maxSheetPixels};
  const atlas=source.bakePage?source:repackGeometryImpostor(source,options);
  const count=atlas.pages.length,files=Object.fromEntries(Object.keys(channels).map(name=>[name,null]));
  for(let index=0;index<count;index++){
    onPage?.(index,count);
    const page=await exportImpostorPage(atlas,index);
    for(const [name,blob] of Object.entries(page))if(blob){
      if(count===1)files[name]=blob;
      else (files[name]??=[]).push(blob);
    }
  }
  return {...files,manifest:exportImpostorMetadata(atlas,{origin})};
}

const crcTable=Uint32Array.from({length:256},(_,i)=>{
  for(let bit=0;bit<8;bit++) i=(i>>>1)^((i&1)?0xedb88320:0);
  return i;
});

export async function exportImpostorArchive(atlas,options) {
  const result=await exportImpostorAtlas(atlas,options),files=[];
  for(const [name,blob] of Object.entries(result)){
    if(!blob)continue;
    if(name==='manifest')files.push(['manifest.json',blob]);
    else if(Array.isArray(blob))blob.forEach((part,index)=>files.push([impostorSheetFilename(name,index,blob.length),part]));
    else files.push([impostorSheetFilename(name,0,1),blob]);
  }
  return createStoreZip(files);
}

// Store PNGs and other already compressed assets without recompressing.
export async function createStoreZip(files) {
  const local=[],central=[], encoder=new TextEncoder();
  let offset=0,centralSize=0;
  for(const [name,blob] of files) {
    if(!blob) continue;
    if(blob.size>0xffffffff||offset+blob.size>0xffffffff)throw new Error('ZIP exceeds 4 GiB. Download the sheets page by page.');
    const bytes=new Uint8Array(await blob.arrayBuffer()), filename=encoder.encode(name);
    let crc=0xffffffff;
    for(const byte of bytes) crc=crcTable[(crc^byte)&255]^(crc>>>8);
    crc^=0xffffffff;
    const header=new DataView(new ArrayBuffer(30));
    header.setUint32(0,0x04034b50,true); header.setUint16(4,20,true); header.setUint16(12,33,true);
    header.setUint32(14,crc,true); header.setUint32(18,bytes.length,true); header.setUint32(22,bytes.length,true);
    header.setUint16(26,filename.length,true);
    const entry=new DataView(new ArrayBuffer(46));
    entry.setUint32(0,0x02014b50,true); entry.setUint16(4,20,true); entry.setUint16(6,20,true); entry.setUint16(14,33,true);
    entry.setUint32(16,crc,true); entry.setUint32(20,bytes.length,true); entry.setUint32(24,bytes.length,true);
    entry.setUint16(28,filename.length,true); entry.setUint32(42,offset,true);
    local.push(header,filename,blob); central.push(entry,filename);
    offset+=header.byteLength+filename.length+bytes.length;
    centralSize+=entry.byteLength+filename.length;
  }
  const end=new DataView(new ArrayBuffer(22)), count=central.length/2;
  if(offset+centralSize+22>0xffffffff||count>65535)throw new Error('ZIP exceeds its size limit. Download the sheets page by page.');
  end.setUint32(0,0x06054b50,true);end.setUint16(8,count,true);end.setUint16(10,count,true);
  end.setUint32(12,centralSize,true);end.setUint32(16,offset,true);
  return new Blob([...local,...central,end],{type:'application/zip'});
}
