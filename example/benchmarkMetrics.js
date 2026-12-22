const formats={r8unorm:1,rgba8unorm:4,'rgba8unorm-srgb':4,bgra8unorm:4,'bgra8unorm-srgb':4,rgba32float:16,depth32float:4,depth16unorm:2};
const mib=1048576;

const nativeBuffer=buffer=>buffer?.underlyingResource??buffer;
const nativeTexture=texture=>texture?.getInternalTexture()?._hardwareTexture?.underlyingResource;
function addBuffer(set,buffer){
  const resource=nativeBuffer(buffer);
  if(Number.isFinite(resource?.size))set.add(resource);
}
function addBacking(set,data){if(ArrayBuffer.isView(data))set.add(data.buffer);}
function sumBuffers(set){return [...set].reduce((sum,buffer)=>sum+buffer.size,0);}
function sumBacking(set){return [...set].reduce((sum,buffer)=>sum+buffer.byteLength,0);}
function union(...sets){return new Set(sets.flatMap(set=>[...set]));}
function textureSize(texture){
  const stride=formats[texture?.format];
  if(!stride)return null;
  let bytes=0;
  for(let level=0;level<texture.mipLevelCount;level++){
    const layers=texture.dimension==='3d'?Math.max(1,texture.depthOrArrayLayers>>level):texture.depthOrArrayLayers;
    bytes+=Math.max(1,texture.width>>level)*Math.max(1,texture.height>>level)*layers*texture.sampleCount*stride;
  }
  return bytes;
}
function sumTextures(set){
  let bytes=0;
  for(const texture of set){const value=textureSize(texture);if(value===null)return null;bytes+=value;}
  return bytes;
}
function resources(){return {vertices:new Set(),indices:new Set(),instances:new Set(),indirect:new Set(),textures:new Set(),cpu:new Set()};}
function addTexture(entry,texture){
  const gpu=nativeTexture(texture);
  if(gpu)entry.textures.add(gpu);
  addBacking(entry.cpu,texture?.getInternalTexture()?._bufferView);
}
function addVertex(entry,buffer,kind){
  if(!buffer)return;
  addBuffer(entry[kind],buffer.getBuffer());addBacking(entry.cpu,buffer.getData());
}
function meshResources(mesh,textures){
  const entry=resources();
  if(!mesh)return entry;
  for(const buffer of Object.values(mesh.geometry.getVertexBuffers()))addVertex(entry,buffer,buffer.getIsInstanced()?'instances':'vertices');
  addBuffer(entry.indices,mesh.geometry.getIndexBuffer());addBacking(entry.cpu,mesh.getIndices());
  const instance=mesh._thinInstanceDataStorage?.matrixBuffer;
  if(instance)addVertex(entry,instance,'instances');
  for(const submesh of mesh.subMeshes??[])for(const wrapper of submesh._drawWrappers??[]){
    addBuffer(entry.indirect,wrapper?.drawContext?.indirectDrawBuffer);
    addBacking(entry.cpu,wrapper?.drawContext?._indirectDrawData);
  }
  for(const texture of textures)addTexture(entry,texture);
  return entry;
}
function nativeResources(native){
  const entry=resources();
  addBacking(entry.cpu,native?.matrices);
  for(const {renderer} of native?.pages??[]){
    addVertex(entry,renderer._buffer,'instances');addVertex(entry,renderer._spriteBuffer,'vertices');
    addBuffer(entry.indices,renderer._indexBuffer);
    for(const wrapper of [renderer._drawWrapperBase,renderer._drawWrapperDepth]){
      addBuffer(entry.indirect,wrapper?.drawContext?.indirectDrawBuffer);
      addBacking(entry.cpu,wrapper?.drawContext?._indirectDrawData);
    }
    addTexture(entry,renderer.texture);
  }
  return entry;
}
function summarize(entry){
  const vertexBytes=sumBuffers(entry.vertices),indexBytes=sumBuffers(entry.indices),instanceBytes=sumBuffers(entry.instances),indirectBytes=sumBuffers(entry.indirect);
  const buffers=union(entry.vertices,entry.indices,entry.instances,entry.indirect),gpuBufferBytes=sumBuffers(buffers),gpuTextureBytes=sumTextures(entry.textures);
  return {vertexBytes,indexBytes,instanceBytes,indirectBytes,gpuBufferBytes,gpuTextureBytes,
    gpuAssetBytes:gpuTextureBytes===null?null:gpuBufferBytes+gpuTextureBytes,bufferCount:buffers.size,textureCount:entry.textures.size,cpuPayloadBytes:sumBacking(entry.cpu)};
}

// Inspect actual WebGPU resources attached to the draw objects, including
// buffer alignment and texture array layers, while deduplicating shared views.
export function sampleBenchmarkResources(engine,{mesh,sprite,sourceTexture,sourceTextured,atlasTextures,native,mode}){
  const raw=meshResources(mesh,sourceTextured?[sourceTexture]:[]),gpu=meshResources(sprite,atlasTextures??[]),builtIn=nativeResources(native);
  const residentRaw=meshResources(mesh,sourceTexture?[sourceTexture]:[]);
  const active=mode==='mesh'?raw:mode==='native'?builtIn:gpu;
  const resident=Object.fromEntries(Object.keys(active).map(key=>[key,union(residentRaw[key],gpu[key],builtIn[key])]));
  const uniforms=new Set(),uniformBacking=new Set();
  for(const uniform of engine._uniformBuffers??[]){
    addBuffer(uniforms,uniform.getBuffer());addBacking(uniformBacking,uniform.getData());
    for(const [buffer,data] of uniform._buffers??[]){addBuffer(uniforms,buffer);addBacking(uniformBacking,data);}
  }
  const current=summarize(active),allocated=summarize(resident);
  const depthTexture=engine._depthTexture,colorTexture=engine._mainRenderPassWrapper?.colorAttachmentGPUTextures?.[0]?.underlyingResource;
  return {...current,residentGpuBufferBytes:allocated.gpuBufferBytes,residentGpuTextureBytes:allocated.gpuTextureBytes,
    residentGpuAssetBytes:allocated.gpuAssetBytes,residentCpuPayloadBytes:allocated.cpuPayloadBytes,
    engineUniformBytes:sumBuffers(uniforms),engineUniformCpuBytes:sumBacking(uniformBacking),
    colorTargetBytes:colorTexture?textureSize(colorTexture):null,depthTargetBytes:depthTexture?textureSize(depthTexture):null,
    depthTargetFormat:depthTexture?.format??null,jsHeapBytes:performance.memory?.usedJSHeapSize??null,
    nativeRuntimePages:mode==='native'?native?.pages.length??null:null};
}

export function monitorQueue(queue){
  let bufferWriteBytes=0,vertexWriteBytes=0,writeCount=0,submitMs=0,submitCalls=0;
  let available=false;
  const writeBuffer=queue.writeBuffer,submit=queue.submit;
  try{
    queue.writeBuffer=function(buffer,offset,data,dataOffset=0,size){
      const elementSize=data.BYTES_PER_ELEMENT??1,bytes=size===undefined?data.byteLength-dataOffset*elementSize:size*elementSize;
      bufferWriteBytes+=bytes;writeCount++;
      if(buffer.usage&(GPUBufferUsage.VERTEX|GPUBufferUsage.INDEX))vertexWriteBytes+=bytes;
      return writeBuffer.apply(this,arguments);
    };
    queue.submit=function(commands){
      const start=performance.now();try{return submit.call(this,commands);}finally{submitMs+=performance.now()-start;submitCalls++;}
    };
    available=queue.writeBuffer!==writeBuffer&&queue.submit!==submit;
  }catch{try{queue.writeBuffer=writeBuffer;queue.submit=submit;}catch{}}
  return {
    reset(){bufferWriteBytes=vertexWriteBytes=writeCount=submitMs=submitCalls=0;},
    sample(){return available?{bufferWriteBytes,vertexWriteBytes,writeCount,submitMs,submitCalls}:{bufferWriteBytes:null,vertexWriteBytes:null,writeCount:null,submitMs:null,submitCalls:null};},
  };
}

export const metricNumber=value=>value==null?'—':value.toFixed(2);
export const metricMemory=value=>value==null?'—':value===0?'0 B':value>=mib?`${(value/mib).toFixed(2)} MiB`:value>=1024?`${(value/1024).toFixed(2)} KiB`:`${value.toFixed(0)} B`;
export function percentile(values,p){
  if(!values.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[Math.max(0,Math.ceil(p*sorted.length)-1)];
}
