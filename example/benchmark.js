import {WebGPUEngine} from '@babylonjs/core/Engines/webgpuEngine.js';
import '@babylonjs/core/Engines/WebGPU/Extensions/engine.rawTexture.js';
import '@babylonjs/core/Engines/WebGPU/Extensions/engine.query.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import {Scene} from '@babylonjs/core/scene.js';
import {ArcRotateCamera} from '@babylonjs/core/Cameras/arcRotateCamera.js';
import {Matrix,Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {Color4} from '@babylonjs/core/Maths/math.color.js';
import {Mesh} from '@babylonjs/core/Meshes/mesh.js';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture.js';
import {Constants} from '@babylonjs/core/Engines/constants.js';
import {numberedCube,prepareBenchmarkMesh,prepareBenchmarkAtlas} from './benchmarkGeometry.js';
import {benchmarkMeshMaterial,benchmarkSpriteMaterial} from './benchmarkShaders.js';
import {createNativeBenchmarkSprites} from './benchmarkNativeSprites.js';
import {sampleBenchmarkResources,monitorQueue,metricMemory,metricNumber,percentile} from './benchmarkMetrics.js';
import {createBenchmarkReport} from './benchmarkReport.js';
import recordedRuns from './assets/benchmark-recordings.json';
import {DEFAULT_MAX_SHEET_PIXELS,DEFAULT_MAX_SHEET_SIZE,IMPOSTOR_VIEW_PRESETS} from '../src/geometryImpostor.js';

const $=selector=>document.querySelector(selector);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
const presetValue=value=>Number(value)||value;
const fmt=value=>value==null?'—':value.toFixed(2);

export function createBenchmarkTab(getGeneratorState) {
  const canvas=$('#bench-canvas'),status=$('#bench-status'),modelSelect=$('#bench-model'),preset=$('#bench-preset'),size=$('#bench-size'),mode=$('#bench-mode');
  const countInput=$('#bench-count'),resolution=$('#bench-resolution'),orbit=$('#bench-orbit'),spin=$('#bench-spin');
  const twoSided=$('#bench-two-sided');
  const table=$('#bench-results'),cancel=$('#bench-cancel'),csv=$('#bench-csv');
  const reportSource=$('#bench-report-source');
  const controls=[...document.querySelectorAll('[data-bench-setting]')];
  let engine,scene,camera,source,mesh,sprite,meshMaterial,spriteMaterial,rawTexture,atlasTextures,geometry,modelName,native,instanceMatrices,queueMetrics;
  let active=false,initializing=null,working=false,interrupted=false,running=false,instanceCount=0,fitRadius=0;
  let lastTime=0,spinTime=0,liveWindow=null,measurement=null,rows=[],baseline=null,frameStart=0,frameSample=null,gpuMissWindows=0;
  let activeConfig=null;
  const detailFields=new WeakMap();
  const rotationMatrix=Matrix.Identity();
  const screenNormal=new Vector3(),screenUp=new Vector3(),screenRight=new Vector3();
  const light=new Vector3(.51,.82,.25),preLight=new Vector3(),preScreenNormal=new Vector3();
  for(const option of $('#views').options)preset.add(new Option(option.textContent,option.value));
  preset.value='26';
  const recordedById=new Map(recordedRuns.map(run=>[run.id,run]));
  reportSource.add(new Option('Current run','current'));
  reportSource.options[0].disabled=true;
  for(const run of recordedRuns)reportSource.add(new Option(run.label,run.id));
  reportSource.value=recordedRuns[0]?.id??'current';
  const comparison=createBenchmarkReport(result=>{
    selectDetail(result,table.rows[displayRows().indexOf(result)]);
    $('#bench-case-title').scrollIntoView({block:'nearest',behavior:'smooth'});
  });

  function report(message,error=false){status.textContent=message;status.dataset.error=String(error);}
  function locked(value){working=value;for(const control of controls)control.disabled=value;cancel.disabled=!running;}
  function getConfig(){
    const generator=getGeneratorState();
    const tileSize=size.valueAsNumber;
    if(!Number.isInteger(tileSize)||tileSize<8)throw new RangeError('Choose at least 8 pixels per sprite.');
    return {...generator?.options,tileSize,preset:presetValue(preset.value),orientation:modelSelect.value==='generator'?generator?.orientation:null};
  }
  function applyGenerator(){const state=getGeneratorState();if(!state)return;preset.value=String(state.options.preset);size.value=String(state.options.tileSize);}
  function setRenderSize(){const [width,height]=resolution.value.split('x').map(Number);engine.setSize(width,height,true);}
  function setMode(value){
    if(value==='native'&&!native)native=createNativeBenchmarkSprites(scene,activeConfig.baked,instanceMatrices);
    mode.value=value;mesh.setEnabled(value==='mesh');sprite.setEnabled(value==='sprites');liveWindow=newWindow();
  }

  function setPositions(count){
    if(!Number.isInteger(count)||count<1||count>250000)throw new RangeError('Choose 1 to 250,000 instances.');
    disposeNative();
    const side=Math.ceil(Math.sqrt(count)),spacing=source.radius*3.4,matrices=new Float32Array(count*16);
    for(let i=0;i<count;i++){
      const m=i*16,x=(i%side-(side-1)/2)*spacing,z=(Math.floor(i/side)-(side-1)/2)*spacing;
      const phase=x*.731+z*.571;
      Matrix.RotationYawPitchRollToRef(phase,phase*1.31,0,rotationMatrix);
      rotationMatrix.copyToArray(matrices,m);
      matrices[m+12]=x;matrices[m+14]=z;
    }
    for(const object of [mesh,sprite]){
      object.doNotSyncBoundingInfo=true;object.thinInstanceSetBuffer('matrix',matrices,16,true);
      object.alwaysSelectAsActiveMesh=true;object.resetDrawCache();
    }
    instanceMatrices=matrices;instanceCount=count;
    const bound=Math.max(source.radius,(side-1)*spacing/Math.sqrt(2)+source.radius);
    fitRadius=bound/Math.sin(camera.fov/2)*1.06;
    camera.radius=fitRadius;camera.alpha=-Math.PI/3;camera.beta=.85;
    camera.lowerRadiusLimit=source.radius*3;camera.upperRadiusLimit=fitRadius*2;
    camera.minZ=source.radius*.05;camera.maxZ=fitRadius*4;
    $('#bench-live-count').textContent=count.toLocaleString();
  }

  function buildSource(){
    const generator=getGeneratorState();
    if(modelSelect.value==='generator'&&!generator)throw new Error('Load a model in the generator first.');
    const nextGeometry=modelSelect.value==='generator'?generator.geometry:numberedCube();
    const nextSource=prepareBenchmarkMesh(nextGeometry,scene);
    mesh?.dispose();sprite?.dispose();meshMaterial?.dispose();spriteMaterial?.dispose();rawTexture?.dispose();disposeAtlas();
    geometry=nextGeometry;source=nextSource;rawTexture=source.texture;
    modelName=modelSelect.value==='generator'?generator.name:'Numbered cube';
    mesh=new Mesh('instanced source geometry',scene);
    for(const [kind,data,stride] of [['position',source.positions,3],['normal',source.normals,3],['color',source.colors,4],['uv',source.uvs,2],['surface',source.surface,4]])if(data)mesh.setVerticesData(kind,data,false,stride);
    mesh.setIndices(source.indices);meshMaterial=benchmarkMeshMaterial(scene,source,!twoSided.checked);mesh.material=meshMaterial;
    sprite=new Mesh('instanced atlas quads',scene);
    sprite.setVerticesData('position',Float32Array.of(-1,-1,0,1,-1,0,1,1,0,-1,1,0));sprite.setIndices(Uint16Array.of(0,1,2,0,2,3));
    spriteMaterial=benchmarkSpriteMaterial(scene);sprite.material=spriteMaterial;sprite.setEnabled(false);
    $('#bench-source-info').textContent=`${modelName} · ${(source.indices.length/3).toLocaleString()} triangles per mesh · 2 per sprite`;
  }
  function disposeNative(){native?.dispose();native=null;}
  function disposeAtlas(){disposeNative();atlasTextures?.forEach(texture=>texture.dispose());atlasTextures=null;activeConfig=null;}
  function releaseSceneObjects(){
    mesh?.dispose();sprite?.dispose();meshMaterial?.dispose();spriteMaterial?.dispose();rawTexture?.dispose();disposeAtlas();
    mesh=sprite=meshMaterial=spriteMaterial=rawTexture=null;source=null;instanceMatrices=null;
  }
  function buildAtlas(config){
    if(activeConfig&&JSON.stringify(activeConfig.config)===JSON.stringify(config))return activeConfig;
    const baked=prepareBenchmarkAtlas(geometry,scene,config);
    const texture=(data,width,height,type)=>{
      const tex=RawTexture.CreateRGBATexture(data,width,height,scene,false,false,Constants.TEXTURE_NEAREST_SAMPLINGMODE,type);tex.gammaSpace=false;return tex;
    };
    const basis=texture(baked.basis,baked.viewCount,2,Constants.TEXTURETYPE_FLOAT);
    const lut=RawTexture.CreateRTexture(baked.lookup,256,256,scene,false,false,Constants.TEXTURE_NEAREST_SAMPLINGMODE,Constants.TEXTURETYPE_UNSIGNED_BYTE);lut.gammaSpace=false;
    disposeAtlas();atlasTextures=[baked.color,baked.normal,basis,lut];
    spriteMaterial.setTexture('albedo',baked.color);spriteMaterial.setTexture('normals',baked.normal);
    spriteMaterial.setTexture('basisLut',basis);spriteMaterial.setTexture('viewLut',lut);spriteMaterial.setFloat('extent',baked.extent);spriteMaterial.setFloat('viewCount',baked.viewCount);
    sprite.resetDrawCache();
    activeConfig={config,viewCount:baked.viewCount,tileSize:baked.tileSize,pages:baked.pages,bytes:baked.bytes,baked};
    $('#bench-atlas-info').textContent=`${baked.viewCount} views · ${baked.tileSize} px · ${baked.pages} sheet${baked.pages===1?'':'s'} per map · ${(baked.bytes/1048576).toFixed(1)} MiB atlas textures`;
    return activeConfig;
  }

  function inverseSpin(direction,out){
    const m=rotationMatrix.m,x=direction.x,y=direction.y,z=direction.z;
    out.set(m[0]*x+m[1]*y+m[2]*z,m[4]*x+m[5]*y+m[6]*z,m[8]*x+m[9]*y+m[10]*z);
  }
  function render(){
    const now=performance.now(),elapsed=lastTime?(now-lastTime)/1000:0,dt=running?elapsed:Math.min(elapsed,.25);lastTime=now;
    if(orbit.checked||running)camera.alpha+=dt*.13;
    if(spin.checked||running)spinTime+=dt;
    camera.getViewMatrix(true);
    Matrix.RotationYawPitchRollToRef(spinTime*.68,spinTime*.49,0,rotationMatrix);
    if(mode.value!=='mesh')camera.getDirectionToRef(Vector3.LeftHandedBackwardReadOnly,screenNormal);
    if(mode.value==='native'){
      camera.getDirectionToRef(Vector3.UpReadOnly,screenUp);camera.getDirectionToRef(Vector3.RightReadOnly,screenRight);
      native.update(rotationMatrix,screenNormal,screenUp,screenRight);
    }else{
      const material=mode.value==='mesh'?meshMaterial:spriteMaterial;
      inverseSpin(light,preLight);
      material.setMatrix('spinMatrix',rotationMatrix);material.setVector3('eye',camera.position);material.setVector3('preLight',preLight);
      if(mode.value==='sprites'){inverseSpin(screenNormal,preScreenNormal);material.setVector3('screenNormal',screenNormal);material.setVector3('preScreenNormal',preScreenNormal);}
    }
    const renderStart=performance.now();scene.render();
    const triangles=mode.value==='native'?native.render(camera):scene.getActiveIndices()/3;
    const renderEnd=performance.now();frameSample={updateMs:renderStart-now,cpuMs:renderEnd-renderStart,renderEnd,triangles};
  }
  function resources(){return sampleBenchmarkResources(engine,{mesh,sprite,sourceTexture:rawTexture,sourceTextured:source?.textured,atlasTextures,native,mode:mode.value});}
  function newWindow(){return {samples:[],intervals:[],started:0,lastStamp:0,gpuCounters:null};}
  function gpuCounters(){return [
    {scope:'frame',counter:engine.getGPUFrameTimeCounter(),lag:0},
    {scope:'main render pass',counter:engine.gpuTimeInFrameForMainPass?.counter,lag:1},
  ].filter(source=>source.counter);}
  function readGpuCounter(source){
    // Babylon's pass counter publishes the previous frame's completed total
    // when the next frame's pass result arrives. Whole-frame results publish immediately.
    return {count:Math.max(0,source.counter.count-source.lag),total:source.counter.total};
  }
  function record(window,sample){
    if(!window.started){window.started=frameStart;window.gpuCounters=gpuCounters().map(source=>{
      const current=readGpuCounter(source);return {...source,start:current,last:current,durations:[]};
    });}
    else window.intervals.push(frameStart-window.lastStamp);
    window.lastStamp=frameStart;window.samples.push(sample);
    for(const source of window.gpuCounters){
      const next=readGpuCounter(source),delta=next.count-source.last.count;
      if(delta>0){const duration=(next.total-source.last.total)/delta/1e6;if(duration>0)source.durations.push(duration);source.last=next;}
    }
  }
  function windowResult(window){
    const avg=key=>{const values=window.samples.map(sample=>sample[key]).filter(Number.isFinite);return values.length?values.reduce((sum,value)=>sum+value,0)/values.length:null;};
    const gpu=window.gpuCounters.find(source=>source.last.count>source.start.count&&source.last.total>source.start.total);
    const gpuSamples=gpu?gpu.last.count-gpu.start.count:0,frameMs=window.intervals.length?(window.lastStamp-window.started)/window.intervals.length:null;
    const gpuMs=gpuSamples>0?(gpu.last.total-gpu.start.total)/gpuSamples/1e6:null;
    return {fps:frameMs>0?1000/frameMs:null,frameMs,frameP95Ms:percentile(window.intervals,.95),cpuMs:avg('cpuMs'),cpuUpdateMs:avg('updateMs'),cpuTotalMs:avg('totalMs'),cpuP95Ms:percentile(window.samples.map(s=>s.totalMs),.95),
      cpuEndMs:avg('endMs'),submitMs:avg('submitMs'),submitCalls:avg('submitCalls'),gpuMs:gpuMs>0?gpuMs:null,gpuP95Ms:percentile(gpu?.durations??[],.95),gpuSamples,gpuScope:gpu?.scope??null,
      drawCalls:avg('drawCalls'),triangles:Math.round(avg('triangles')??0),bufferWriteBytes:avg('bufferWriteBytes'),vertexWriteBytes:avg('vertexWriteBytes'),writeCount:avg('writeCount')};
  }
  function finishFrame(){
    if(!frameSample)return;
    const end=performance.now(),{renderEnd,...sample}=frameSample;frameSample=null;
    const current={...sample,totalMs:end-frameStart,endMs:end-renderEnd,drawCalls:engine._drawCalls.current,...queueMetrics.sample()};
    record(liveWindow,current);
    if(frameStart-liveWindow.started>=500){displayLive({...windowResult(liveWindow),...resources()});liveWindow=newWindow();}
    if(measurement&&frameStart>=measurement.start){
      record(measurement,current);
      if(frameStart-measurement.started>=measurement.duration&&measurement.samples.length>=3){const complete=measurement;measurement=null;complete.resolve({...windowResult(complete),...resources()});}
    }
  }
  function beginRender(){lastTime=0;gpuMissWindows=0;liveWindow=newWindow();engine.runRenderLoop(render);}
  function endRender(){engine?.stopRenderLoop(render);}
  async function prepareLive(){
    if(!active||!scene||working)return;
    locked(true);report('Preparing scene…');endRender();await frame();
    try{
      if(!active)return;
      buildSource();setPositions(3000);buildAtlas(getConfig());setMode(mode.value);camera.attachControl(canvas,true);
      report('Visual test · drag to orbit, scroll to inspect, pause motion to compare.');
    }catch(error){report(error.message,true);if(mesh)setMode('mesh');}
    finally{locked(false);if(active&&mesh)beginRender();else if(!active)releaseSceneObjects();}
  }
  async function updateLiveAtlas(){
    if(!active||!scene||working)return;
    locked(true);endRender();report('Baking atlas…');await frame();
    try{if(!active)return;buildAtlas(getConfig());setMode(mode.value);report('Visual test · drag to orbit, scroll to inspect, pause motion to compare.');}
    catch(error){report(error.message,true);setMode('mesh');}finally{locked(false);if(active)beginRender();else releaseSceneObjects();}
  }

  function details(container,result){
    const timing=[['CPU frame',metricNumber(result.cpuTotalMs),'ms'],['CPU update',metricNumber(result.cpuUpdateMs),'ms'],['CPU render',metricNumber(result.cpuMs),'ms'],
      ['CPU end / submit',`${metricNumber(result.cpuEndMs)} / ${metricNumber(result.submitMs)}`,'ms'],['CPU p95',metricNumber(result.cpuP95Ms),'ms'],
      ['GPU mean / p95',result.gpuMs==null?'Unavailable':`${metricNumber(result.gpuMs)} / ${metricNumber(result.gpuP95Ms)}`,result.gpuMs==null?'':'ms'],['GPU timing scope',result.gpuScope??(result.gpuMs!=null?'frame':'Unavailable'),''],['Frame mean / p95',`${metricNumber(result.frameMs)} / ${metricNumber(result.frameP95Ms)}`,'ms'],['GPU samples',result.gpuSamples??'—','']];
    const work=[['Draw calls / frame',metricNumber(result.drawCalls),''],['Triangles submitted',result.triangles?.toLocaleString()??'—',''],['Native runtime sheets',result.nativeRuntimePages??'—',''],
      ['Buffer writes / frame',metricMemory(result.bufferWriteBytes),''],['Vertex/index writes / frame',metricMemory(result.vertexWriteBytes),''],['Write calls / frame',metricNumber(result.writeCount),''],['Queue submits / frame',metricNumber(result.submitCalls),'']];
    const memory=[['GPU vertex buffers',metricMemory(result.vertexBytes),''],['GPU index buffers',metricMemory(result.indexBytes),''],['GPU instance buffers',metricMemory(result.instanceBytes),''],['GPU indirect buffers',metricMemory(result.indirectBytes),''],
      ['GPU buffers total',metricMemory(result.gpuBufferBytes),''],['GPU textures',metricMemory(result.gpuTextureBytes),''],['GPU active assets',metricMemory(result.gpuAssetBytes),''],['GPU resident assets (all modes)',metricMemory(result.residentGpuAssetBytes),''],
      ['GPU resident buffers',metricMemory(result.residentGpuBufferBytes),''],['GPU resident textures',metricMemory(result.residentGpuTextureBytes),''],['Engine uniform buffers',metricMemory(result.engineUniformBytes),''],['GPU draw resources',`${result.bufferCount??'—'} buffers / ${result.textureCount??'—'} textures`,''],
      ['CPU active backing arrays',metricMemory(result.cpuPayloadBytes),''],['CPU resident backing arrays',metricMemory(result.residentCpuPayloadBytes),''],['Browser JS heap used',metricMemory(result.jsHeapBytes),''],['Color target',metricMemory(result.colorTargetBytes),''],['Depth target',result.depthTargetBytes==null?result.depthTargetFormat??'—':metricMemory(result.depthTargetBytes),'']];
    const groups=[['Timing',timing],['Rendering and uploads',work],['Memory',memory]];
    let fields=detailFields.get(container);
    if(!fields){
      fields=new Map();detailFields.set(container,fields);
      container.replaceChildren(...groups.map(([title,items])=>{
        const section=document.createElement('section'),heading=document.createElement('h3'),list=document.createElement('dl');
        heading.textContent=title;section.append(heading,list);
        for(const [label] of items){const term=document.createElement('dt'),definition=document.createElement('dd');term.textContent=label;fields.set(label,definition);list.append(term,definition);}
        return section;
      }));
    }
    for(const [,items] of groups)for(const [label,value,unit] of items){const field=fields.get(label),next=`${value}${unit?' '+unit:''}`;if(field.textContent!==next)field.textContent=next;}
  }
  function displayLive(result){
    $('#bench-fps').textContent=result.fps?.toFixed(1)??'—';
    gpuMissWindows=result.gpuMs!=null?0:gpuMissWindows+1;
    const waiting=engine.enableGPUTimingMeasurements&&gpuMissWindows<5;
    const gpu=$('#bench-gpu-ms');gpu.textContent=result.gpuMs!=null?result.gpuMs<.01?'<0.01':metricNumber(result.gpuMs):waiting?'Pending':'N/A';
    gpu.title=result.gpuMs!=null?`GPU ${result.gpuScope??'frame'} timestamp (${result.gpuSamples} samples)`:
      waiting?'Waiting for a valid GPU timestamp.':engine.enableGPUTimingMeasurements?'The browser has not returned valid GPU timestamps.':'This WebGPU adapter does not expose timestamp-query.';
    $('#bench-gpu-label').textContent=result.gpuScope==='main render pass'?'GPU pass ms':'GPU ms';
    $('#bench-cpu-ms').textContent=metricNumber(result.cpuTotalMs);$('#bench-buffer-memory').textContent=metricMemory(result.gpuBufferBytes);
    $('#bench-texture-memory').textContent=metricMemory(result.gpuTextureBytes);details($('#bench-live-details'),result);
  }
  function selectDetail(result,row){
    for(const other of table.rows)other.classList.toggle('selected',other===row);
    $('#bench-case-title').textContent=`${result.mode==='mesh'?'Thin-instance mesh':result.label} · ${(result.count??0).toLocaleString()} objects`;
    details($('#bench-case-detail'),result);
  }

  function displayRows(){return reportSource.value==='current'?rows:recordedById.get(reportSource.value)?.rows??[];}
  function displayReport({useSelection=false}={}){
    const results=displayRows(),recording=recordedById.get(reportSource.value),first=results[0];
    const hardware=recording?.adapter??first?.adapter??(engine?`${engine.getInfo().vendor} ${engine.getInfo().renderer}`:'');
    const scopes=new Set(results.filter(row=>row.gpuMs!=null).map(row=>row.gpuScope??'frame'));
    const timing=scopes.size===1?`GPU ${[...scopes][0]} timestamps`:scopes.size>1?'Mixed GPU timing scopes':'GPU timing unavailable';
    $('#bench-report-context').textContent=first?`${recording?'Recorded measurement':'Current measurement'} · ${first.model??'Model'} · ${(first.count??0).toLocaleString()} objects · ${(first.renderResolution??'').replace('x',' × ')}${hardware?` · ${hardware}`:''} · ${results.length} cases · ${timing}`:'Current measurement · waiting for results';
    comparison.show(results,useSelection?{preset:preset.value,tileSize:size.valueAsNumber}:{});
    csv.disabled=results.length===0;
  }
  function appendResultRow(result){
    const row=document.createElement('tr');
    const speed=result.speedup,frameSpeedup=result.frameSpeedup;
    const cells=[result.mode==='mesh'?'Thin-instance mesh':result.label,result.tileSize??'—',result.pages??'—',metricNumber(result.drawCalls),result.triangles?.toLocaleString()??'—',
      metricMemory(result.gpuBufferBytes),metricMemory(result.gpuTextureBytes),metricMemory(result.gpuAssetBytes),metricMemory(result.cpuPayloadBytes),
      metricMemory(result.bufferWriteBytes),fmt(result.cpuTotalMs),fmt(result.cpuMs),fmt(result.submitMs),result.gpuMs==null?'N/A':fmt(result.gpuMs),fmt(result.gpuP95Ms),fmt(result.frameMs),fmt(result.fps),speed==null?'—':`${speed.toFixed(2)}× ${result.comparisonBasis==='GPU time'?'GPU':'frame'} (${(100*(1-1/speed)).toFixed(1)}%)`,frameSpeedup==null?'—':`${frameSpeedup.toFixed(2)}×`];
    for(const value of cells){const cell=document.createElement('td');cell.textContent=value;row.append(cell);}table.append(row);
    row.tabIndex=0;row.addEventListener('click',()=>selectDetail(result,row));row.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();selectDetail(result,row);}});
    return row;
  }
  function switchReport(){
    table.replaceChildren();
    const results=displayRows();
    for(const result of results)appendResultRow(result);
    const selected=results.find(result=>result.mode==='sprites'&&String(result.preset)===preset.value&&result.tileSize===size.valueAsNumber)??results[0];
    if(selected)selectDetail(selected,table.rows[results.indexOf(selected)]);
    else{const detail=$('#bench-case-detail');detail.replaceChildren();detailFields.delete(detail);$('#bench-case-title').textContent='Select a result for its detailed metrics';}
    displayReport({useSelection:true});
  }
  function addResult(result){
    if(result.mode==='mesh')baseline=result;
    const gpuComparison=baseline?.gpuMs>0&&result.gpuMs>0&&(baseline.gpuScope??'frame')===(result.gpuScope??'frame'),ms=gpuComparison?result.gpuMs:result.frameMs;
    const comparableBase=gpuComparison?baseline.gpuMs:baseline?.frameMs;
    const speed=result.mode!=='mesh'&&comparableBase>0&&ms>0?comparableBase/ms:null;
    const cpuSpeedup=result.mode!=='mesh'&&baseline?.cpuTotalMs>0&&result.cpuTotalMs>0?baseline.cpuTotalMs/result.cpuTotalMs:null;
    const frameSpeedup=result.mode!=='mesh'&&baseline?.frameMs>0&&result.frameMs>0?baseline.frameMs/result.frameMs:null;
    const entry={...result,speedup:speed,savings:speed==null?null:100*(1-1/speed),comparisonBasis:speed==null?null:gpuComparison?'GPU time':'frame time',cpuSpeedup,frameSpeedup};
    rows.push(entry);
    if(reportSource.value==='current'){const row=appendResultRow(entry);selectDetail(entry,row);displayReport();}
  }
  async function measureCase(config,step,total,kind=config?'sprites':'mesh'){
    endRender();await engine._device.queue.onSubmittedWorkDone();if(interrupted)throw new Error('Benchmark cancelled');
    const info=config?buildAtlas(config):null;
    setMode(kind);camera.radius=fitRadius;camera.alpha=-Math.PI/3;camera.beta=.85;spinTime=0;
    const label=info?`${kind==='native'?'Babylon sprites':'GPU billboards'} · ${info.viewCount} views at ${info.tileSize} px`:'thin-instance mesh';
    report(`Case ${step}/${total} · Warming up ${label}…`);
    beginRender();await pause(850);
    if(interrupted)throw new Error('Benchmark cancelled');
    report(`Case ${step}/${total} · Measuring ${label}…`);
    const result=await new Promise((resolve,reject)=>{measurement={...newWindow(),start:performance.now(),duration:1600,resolve,reject};});
    const presetLabel=info?[...preset.options].find(option=>option.value===String(info.config.preset))?.textContent??String(info.config.preset):'Mesh';
    return {...result,mode:kind,label:info?`${kind==='native'?'Babylon':'GPU'} · ${presetLabel}`:'Thin-instance mesh',preset:info?.config.preset,viewCount:info?.viewCount,tileSize:info?.tileSize,pages:info?.pages,bytes:info?.bytes,
      layout:info?.config.layout,maxSheetSize:info?.config.maxSheetSize,maxSheetPixels:info?.config.maxSheetPixels,sheetDimensions:info?.baked.pagePlan.map(page=>`${page.width} × ${page.height}`).join(' · '),
      count:instanceCount,renderResolution:resolution.value,model:modelName,meshDoubleSided:twoSided.checked,adapter:`${engine.getInfo().vendor} ${engine.getInfo().renderer}`};
  }
  async function runBenchmark(full){
    if(!scene||!source||working)return;
    running=true;locked(true);interrupted=false;endRender();rows=[];baseline=null;reportSource.options[0].disabled=false;reportSource.value='current';switchReport();
    const initialMode=mode.value;
    try{
      const config=getConfig();setPositions(countInput.valueAsNumber);camera.detachControl();
      const sweepConfig={...config,maxSheetSize:DEFAULT_MAX_SHEET_SIZE,maxSheetPixels:DEFAULT_MAX_SHEET_PIXELS};
      const cases=full?IMPOSTOR_VIEW_PRESETS.flatMap(value=>[16,64,256].map(tileSize=>({...sweepConfig,preset:value,tileSize}))):[config];
      if(full){
        cases.push({...sweepConfig,preset:114,tileSize:512},{...sweepConfig,preset:255,tileSize:384});
      }
      if(full&&!cases.some(c=>JSON.stringify(c)===JSON.stringify(config)))cases.push(config);
      const nativeCases=full&&$('#bench-native-sweep').checked?cases:[config];
      const total=1+cases.length+nativeCases.length;
      addResult(await measureCase(null,1,total));
      for(const [index,test] of cases.entries()){
        if(interrupted)break;
        try{addResult(await measureCase(test,index+2,total));}
        catch(error){
          if(!full||!(error instanceof RangeError))throw error;
          addResult({mode:'sprites',label:`${test.preset} · skipped: ${error.message}`,preset:test.preset,tileSize:test.tileSize,layout:test.layout,maxSheetSize:test.maxSheetSize,maxSheetPixels:test.maxSheetPixels,model:modelName,count:instanceCount,renderResolution:resolution.value});
        }
      }
      for(const [index,test] of nativeCases.entries()){
        if(interrupted)break;
        try{addResult(await measureCase(test,cases.length+index+2,total,'native'));}
        catch(error){if(!(error instanceof RangeError))throw error;addResult({mode:'native',label:`Babylon sprites · skipped: ${error.message}`,preset:test.preset,tileSize:test.tileSize,layout:test.layout,maxSheetSize:test.maxSheetSize,maxSheetPixels:test.maxSheetPixels,count:instanceCount,model:modelName,renderResolution:resolution.value});}
      }
      report(interrupted?'Benchmark cancelled. Completed results are available.':'Benchmark complete. GPU time and displayed frame time are measured independently.');
    }catch(error){report(interrupted?'Benchmark cancelled. Completed results are available.':error.message,!interrupted);}
    finally{
      endRender();running=false;measurement=null;
      if(active){try{setPositions(3000);buildAtlas(getConfig());setMode(initialMode);camera.attachControl(canvas,true);}catch(error){setMode('mesh');report(error.message,true);}beginRender();}
      else releaseSceneObjects();
      locked(false);
    }
  }
  function stop(){interrupted=true;if(measurement){measurement.reject(new Error('Benchmark cancelled'));measurement=null;}}

  async function initialize(){
    if(!navigator.gpu)throw new Error('WebGPU is unavailable in this browser.');
    engine=new WebGPUEngine(canvas,{antialias:false,adaptToDeviceRatio:false,powerPreference:'high-performance',deviceDescriptor:{requiredFeatures:['timestamp-query']}});
    await engine.initAsync();engine.compatibilityMode=false;engine.enableGPUTimingMeasurements=!!engine.getCaps().timerQuery;
    queueMetrics=monitorQueue(engine._device.queue);
    engine.onBeginFrameObservable.add(()=>{frameStart=performance.now();queueMetrics.reset();engine._drawCalls.fetchNewFrame();frameSample=null;});
    engine.onEndFrameObservable.add(finishFrame);
    scene=new Scene(engine);scene.clearColor=new Color4(.075,.093,.115,1);
    camera=new ArcRotateCamera('benchmark orbit',-Math.PI/3,.85,60,Vector3.Zero(),scene);camera.fov=.85;camera.panningSensibility=0;camera.wheelDeltaPercentage=.08;camera.attachControl(canvas,true);
    const info=engine.getInfo();$('#bench-adapter').textContent=`WebGPU · ${info.vendor} · ${info.renderer}${engine.enableGPUTimingMeasurements?' · GPU timestamps':' · GPU timestamps unavailable'}`;
    setRenderSize();
  }

  $('#bench-use-settings').addEventListener('click',()=>{applyGenerator();updateLiveAtlas();});
  modelSelect.addEventListener('change',prepareLive);
  preset.addEventListener('change',updateLiveAtlas);size.addEventListener('change',updateLiveAtlas);
  mode.addEventListener('change',()=>{if(mesh){if(mode.value!=='mesh'&&!activeConfig)updateLiveAtlas();else {try{setMode(mode.value);}catch(error){setMode('mesh');report(error.message,true);}}}});
  twoSided.addEventListener('change',()=>{if(meshMaterial){meshMaterial.backFaceCulling=!twoSided.checked;mesh.resetDrawCache();}});
  resolution.addEventListener('change',()=>{if(engine)setRenderSize();});
  $('#bench-fit').addEventListener('click',()=>{if(camera)camera.radius=fitRadius;});
  $('#bench-near').addEventListener('click',()=>{if(camera&&source)camera.radius=source.radius*14;});
  $('#bench-compare').addEventListener('click',()=>runBenchmark(false));$('#bench-full').addEventListener('click',()=>runBenchmark(true));cancel.addEventListener('click',stop);
  reportSource.addEventListener('change',switchReport);
  switchReport();
  csv.addEventListener('click',()=>{
    const results=displayRows(),keys=[...new Set(['model','mode','label','count','renderResolution','preset','viewCount','tileSize','pages','sheetDimensions','adapter',...results.flatMap(row=>Object.keys(row))])];
    const data=[keys.join(','),...results.map(row=>keys.map(key=>JSON.stringify(row[key]??'')).join(','))].join('\n');
    const url=URL.createObjectURL(new Blob([data],{type:'text/csv'})),a=document.createElement('a');a.href=url;a.download=reportSource.value==='current'?'impostor-webgpu-benchmark.csv':`impostor-webgpu-recorded-${reportSource.value}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  return {async open(){
    active=true;
    if(!engine&&!initializing){report('Initializing WebGPU…');initializing=initialize();}
    try{await initializing;if(!active)return;applyGenerator();await prepareLive();}
    catch(error){report(String(error.message??error),true);}
  },close(){active=false;stop();endRender();if(!working)releaseSceneObjects();}};
}
