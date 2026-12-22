import {Matrix,Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {VertexData} from '@babylonjs/core/Meshes/mesh.vertexData.js';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture.js';
import {Constants} from '@babylonjs/core/Engines/constants.js';
import '@babylonjs/core/Engines/Extensions/engine.readTexture.js';

async function readTexture(texture) {
  if(!texture.isReady()) {
    await new Promise((resolve,reject)=>{
      const message=`Could not load texture ${texture.name}. Include the referenced image with the model.`;
      const internal=texture.getInternalTexture();
      if(!internal||texture.loadingError){reject(new Error(message));return;}
      const finish=error=>{
        clearTimeout(timeout);
        texture.onLoadObservable.remove(load);
        internal.onErrorObservable.remove(fail);
        error?reject(error):resolve();
      };
      const timeout=setTimeout(()=>finish(new Error(message)),10000);
      const load=texture.onLoadObservable.addOnce(()=>finish());
      const fail=internal.onErrorObservable.addOnce(()=>finish(new Error(message)));
    });
  }
  const pixels=await texture.readPixels();
  const {width,height}=texture.getSize();
  if(pixels?.length!==width*height*4)throw new Error(`Could not read RGBA pixels from ${texture.name}`);
  return {width,height,pixels:pixels instanceof Float32Array?Uint8Array.from(pixels,v=>Math.round(Math.min(1,Math.max(0,v))*255)):pixels};
}

function transformedUvs(mesh,texture) {
  const index=texture.coordinatesIndex??0;
  const source=mesh.getVerticesData(index?'uv'+(index+1):'uv');
  if(!source)throw new Error(`${mesh.name} is missing the UV set for ${texture.name}`);
  const result=new Float32Array(source.length),m=texture.getTextureMatrix().m;
  for(let i=0;i<result.length;i+=2){
    const u=source[i],v=source[i+1];
    result[i]=m[0]*u+m[4]*v+m[8];
    result[i+1]=m[1]*u+m[5]*v+m[9];
  }
  return result;
}

const rgb=(color,fallback)=>color?[color.r,color.g,color.b]:fallback;

// Copy the draw geometry and base material channels while source textures
// are still loaded. The result is independent of the source scene.
export async function readBabylonImpostorGeometry(meshes) {
  const parts=[],cache=new Map(),point=new Vector3(),normal=new Vector3();
  async function channel(mesh,texture) {
    if(!texture)return null;
    if(!cache.has(texture))cache.set(texture,readTexture(texture));
    return {...await cache.get(texture),uvs:transformedUvs(mesh,texture),wrapU:texture.wrapU,wrapV:texture.wrapV};
  }
  for(const mesh of meshes){
    const vertices=mesh.getVerticesData?.('position');
    if(!vertices?.length)continue;
    const vertexCount=vertices.length/3;
    const indices=mesh.getIndices()?.length?mesh.getIndices():Uint32Array.from({length:vertexCount},(_,i)=>i);
    const useRightHandedSystem=mesh.getScene().useRightHandedSystem;
    const vertexNormals=mesh.getVerticesData('normal')??new Float32Array(vertices.length);
    if(!mesh.isVerticesDataPresent('normal'))VertexData.ComputeNormals(vertices,indices,vertexNormals,{useRightHandedSystem});
    const world=mesh.computeWorldMatrix(true),normalMatrix=Matrix.Transpose(Matrix.Invert(world));
    const positions=new Float32Array(vertices.length),normals=new Float32Array(vertices.length),colors=mesh.getVerticesData('color');
    for(let i=0;i<vertices.length;i+=3){
      Vector3.TransformCoordinatesFromFloatsToRef(vertices[i],vertices[i+1],vertices[i+2],world,point);
      Vector3.TransformNormalFromFloatsToRef(vertexNormals[i],vertexNormals[i+1],vertexNormals[i+2],normalMatrix,normal).normalize();
      point.toArray(positions,i);normal.toArray(normals,i);
    }
    for(const subMesh of mesh.subMeshes??[]){
      const material=subMesh.getMaterial();
      const diffuse=material?.albedoTexture??material?.baseTexture??material?.diffuseTexture;
      const mask=material?.needAlphaTestingForMesh(mesh)||material?.needAlphaBlendingForMesh(mesh);
      const [albedoTexture,emissiveTexture,materialTexture]=await Promise.all([
        channel(mesh,diffuse),channel(mesh,material?.emissiveTexture),channel(mesh,material?.metallicTexture??material?.metallicRoughnessTexture),
      ]);
      const baseColor=[...rgb(material?.albedoColor??material?.baseColor??material?.diffuseColor,[1,1,1]),material?.alpha??1];
      const emissive=rgb(material?.emissiveColor,emissiveTexture?[1,1,1]:[0,0,0]).map(value=>value*(material?.emissiveIntensity??1));
      const start=mesh.isUnIndexed?subMesh.verticesStart:subMesh.indexStart;
      const count=mesh.isUnIndexed?subMesh.verticesCount:subMesh.indexCount;
      if(!count)continue;
      parts.push({positions,normals,colors,indices:indices.slice(start,start+count),baseColor,emissive,albedoTexture,emissiveTexture,materialTexture,
        metallic:material?.metallic??0,roughness:material?.roughness??1,alphaCutoff:mask?(material.alphaCutOff??.5):null});
    }
  }
  if(!parts.length)throw new Error('The model did not contain a triangle mesh');
  return {parts};
}

export function uploadGeometryImpostor(scene,atlas,pageIndex=0) {
  const page=atlas.bakePage?atlas.bakePage(pageIndex):pageIndex===0&&atlas.normalMap?atlas:atlas.pages?.[pageIndex];
  if(!page?.normalMap)throw new RangeError('Invalid atlas page index');
  const {width,height,albedo,normalMap,depthMap,emissiveMap,materialMap}=page;
  function upload(pixels) {
    const texture = RawTexture.CreateRGBATexture(pixels, width, height, scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    texture.gammaSpace = false;
    texture.wrapU = texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    return texture;
  }
  const layers=new Map(Object.entries({impostorAlbedo:albedo,impostorNormals:normalMap,
    impostorDepth:depthMap,impostorEmissive:emissiveMap,impostorMaterials:materialMap})
    .filter(([,pixels])=>pixels).map(([name,pixels])=>[name,upload(pixels)]));
  return {extent:atlas.extent,width,height,pageIndex, bind(material) {
    for(const [name,texture] of layers)material.setTexture(name,texture);
  }, dispose() {for(const texture of layers.values())texture.dispose();}};
}
