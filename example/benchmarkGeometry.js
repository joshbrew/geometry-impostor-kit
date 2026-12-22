import {CreateBoxVertexData} from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import {VertexData} from '@babylonjs/core/Meshes/mesh.vertexData.js';
import {RawTexture2DArray} from '@babylonjs/core/Materials/Textures/rawTexture2DArray.js';
import {Constants} from '@babylonjs/core/Engines/constants.js';
import {createGeometryImpostorBake,selectGeometryImpostorView} from '../src/geometryImpostor.js';

export function numberedCube() {
  const size=128,canvas=document.createElement('canvas');canvas.width=size*3;canvas.height=size*2;
  const ctx=canvas.getContext('2d');
  const faces=[['#e47463','+X'],['#5dbf86','-X'],['#e5bf55','+Y'],['#997bda','-Y'],['#50a4d9','+Z'],['#e289b1','-Z']];
  faces.forEach(([color,label],i)=>{
    const x=i%3*size,y=Math.floor(i/3)*size;
    ctx.fillStyle=color;ctx.fillRect(x,y,size,size);
    ctx.fillStyle='#17232d';ctx.fillRect(x+4,y+4,size-8,3);ctx.fillRect(x+4,y+size-7,size-8,3);
    ctx.font='bold 66px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(i+1),x+size/2,y+size*.49);
    ctx.font='bold 17px system-ui';ctx.fillText(label,x+size/2,y+size*.82);
    ctx.fillRect(x+9,y+12,20,9);
  });
  const {positions,indices,normals,uvs}=CreateBoxVertexData({size:2});
  for(let i=0;i<positions.length/3;i++){
    const axis=normals[i*3]!==0?0:normals[i*3+1]!==0?1:2,face=axis*2+Number(normals[i*3+axis]<0);
    uvs[i*2]=(face%3+(1+uvs[i*2]*(size-2))/size)/3;
    uvs[i*2+1]=(Math.floor(face/3)+(1+(1-uvs[i*2+1])*(size-2))/size)/2;
  }
  return {positions,indices,normals,uvs,albedoTexture:{width:canvas.width,height:canvas.height,pixels:ctx.getImageData(0,0,canvas.width,canvas.height).data,wrapU:0,wrapV:0}};
}

export function prepareBenchmarkMesh(geometry,scene) {
  const positions=[],normals=[],indices=[],colors=[],uvs=[],surface=[];
  const white={width:1,height:1,pixels:Uint8Array.of(255,255,255,255)},layers=[],layerByPixels=new Map();
  let textured=false,masked=false;
  let radius=0;
  for(const part of geometry.parts??[geometry]){
    const count=part.positions.length/3,offset=positions.length/3;
    const triangles=part.indices?.length?part.indices:Array.from({length:count},(_,i)=>i);
    const partNormals=part.normals??new Float32Array(part.positions.length);
    if(!part.normals)VertexData.ComputeNormals(part.positions,triangles,partNormals,{useRightHandedSystem:part.useRightHandedSystem===true});
    const texture=part.albedoTexture,uv=texture?.uvs??part.uvs,layerTexture=texture??white;
    textured||=!!texture;masked||=(part.alphaCutoff??0)>0;
    if(!layerByPixels.has(layerTexture.pixels)){layerByPixels.set(layerTexture.pixels,layers.length);layers.push(layerTexture);}
    const layer=layerByPixels.get(layerTexture.pixels),stride=part.colors?.length/count||0,tint=part.baseColor??[1,1,1,1];
    for(let i=0;i<count;i++){
      const j=i*3,x=part.positions[j],y=part.positions[j+1],z=part.positions[j+2];
      positions.push(x,y,z);normals.push(partNormals[j],partNormals[j+1],partNormals[j+2]);radius=Math.max(radius,Math.hypot(x,y,z));
      for(let c=0;c<4;c++)colors.push((tint[c]??1)*(stride>c?part.colors[i*stride+c]:1));
      uvs.push(uv?.[i*2]??0,uv?.[i*2+1]??0);
      surface.push(layer,part.alphaCutoff??0,texture?.wrapU??1,texture?.wrapV??1);
    }
    for(const i of triangles)indices.push(i+offset);
  }
  const width=Math.max(...layers.map(l=>l.width)),height=Math.max(...layers.map(l=>l.height));
  const engine=scene.getEngine(),textureBytes=width*height*4*layers.length;
  if(Math.max(width,height)>engine.getCaps().maxTextureSize||layers.length>engine._device.limits.maxTextureArrayLayers||textureBytes>512*1024*1024){
    throw new RangeError('The model textures exceed the benchmark texture budget.');
  }
  let texture=null;
  if(textured){
    const bytes=new Uint8Array(textureBytes);
    layers.forEach((layer,depth)=>{
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const source=(Math.floor(y*layer.height/height)*layer.width+Math.floor(x*layer.width/width))*4;
        const target=((depth*height+y)*width+x)*4;
        for(let channel=0;channel<4;channel++)bytes[target+channel]=layer.pixels[source+channel];
      }
    });
    texture=RawTexture2DArray.CreateRGBATexture(bytes,width,height,layers.length,scene,false,false,Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    texture.wrapU=texture.wrapV=Constants.TEXTURE_CLAMP_ADDRESSMODE;texture.gammaSpace=false;
  }
  const hasColor=colors.some(value=>value!==1),surfaceConstant=surface.slice(0,4);
  const hasSurface=(textured||masked)&&surface.some((value,i)=>value!==surfaceConstant[i%4]);
  return {positions:Float32Array.from(positions),normals:Float32Array.from(normals),
    indices:(positions.length/3<=65536?Uint16Array:Uint32Array).from(indices),colors:hasColor?Float32Array.from(colors):null,
    uvs:textured?Float32Array.from(uvs):null,surface:hasSurface?Float32Array.from(surface):null,surfaceConstant,radius,texture,textured,masked};
}

export function prepareBenchmarkAtlas(geometry,scene,options) {
  const engine=scene.getEngine(),bake=createGeometryImpostorBake(geometry,{...options,includeAlbedo:true,includeDepth:false,includeEmissive:false,includeMaterials:false});
  const {tileSize,viewCount,extent}=bake,bytesPerTile=tileSize*tileSize*4;
  const bytes=bytesPerTile*viewCount*2;
  if(tileSize>engine.getCaps().maxTextureSize||viewCount>(engine._device.limits.maxTextureArrayLayers)||bytes>512*1024*1024){
    throw new RangeError('This setting exceeds the benchmark texture budget (512 MiB). Choose fewer views or smaller sprites.');
  }
  const color=new Uint8Array(bytesPerTile*viewCount),normal=new Uint8Array(color.length);
  for(const pageInfo of bake.pages){
    const page=bake.bakePage(pageInfo.index);
    for(const view of page.views){
      for(let row=0;row<tileSize;row++){
        const from=((view.row*tileSize+row)*page.width+view.column*tileSize)*4,to=view.index*bytesPerTile+row*tileSize*4;
        color.set(page.albedo.subarray(from,from+tileSize*4),to);normal.set(page.normalMap.subarray(from,from+tileSize*4),to);
      }
    }
  }
  const make=data=>{
    const texture=RawTexture2DArray.CreateRGBATexture(data,tileSize,tileSize,viewCount,scene,false,false,Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    texture.wrapU=texture.wrapV=Constants.TEXTURE_CLAMP_ADDRESSMODE;texture.gammaSpace=false;return texture;
  };
  // Encode view bases and selection in textures used by the vertex shader. The
  // small lookup avoids scanning every baked view for every generated vertex.
  const basis=new Float32Array(viewCount*2*4);
  for(const view of bake.views)for(const [row,v] of [view.right,view.up].entries())basis.set([v.x,v.y,v.z,0],(row*viewCount+view.index)*4);
  const lookupWidth=256,lookupHeight=256,lookup=new Uint8Array(lookupWidth*lookupHeight);
  for(let row=0;row<lookupHeight;row++)for(let column=0;column<lookupWidth;column++){
    let x=(column+.5)/lookupWidth*2-1,y=(row+.5)/lookupHeight*2-1;
    const z=1-Math.abs(x)-Math.abs(y);
    if(z<0){const oldX=x;x=(1-Math.abs(y))*(oldX<0?-1:1);y=(1-Math.abs(oldX))*(y<0?-1:1);}
    lookup[row*lookupWidth+column]=selectGeometryImpostorView(x,y,z,bake).index;
  }
  return {color:make(color),normal:make(normal),basis,lookup,extent,viewCount,bytes,pages:bake.pages.length,tileSize,
    colorPixels:color,pagePlan:bake.plan.pages,views:bake.views};
}
