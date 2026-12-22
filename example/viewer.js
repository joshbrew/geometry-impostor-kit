import {Engine} from '@babylonjs/core/Engines/engine.js';
import {Scene} from '@babylonjs/core/scene.js';
import {ArcRotateCamera} from '@babylonjs/core/Cameras/arcRotateCamera.js';
import {Camera} from '@babylonjs/core/Cameras/camera.js';
import {Vector2,Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {Viewport} from '@babylonjs/core/Maths/math.viewport.js';
import {Color4} from '@babylonjs/core/Maths/math.color.js';
import {Mesh} from '@babylonjs/core/Meshes/mesh.js';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture.js';
import {bakeGeometryImpostor,createGeometryImpostorBake,planGeometryImpostorSheets,selectGeometryImpostorView,DEFAULT_MAX_SHEET_PIXELS,DEFAULT_MAX_SHEET_SIZE} from '../src/geometryImpostor.js';
import {uploadGeometryImpostor} from '../src/babylonGeometry.js';
import {createStoreZip,exportImpostorArchive,exportImpostorMetadata,exportImpostorPage,impostorSheetCanvas,impostorSheetFilename} from '../src/exportImpostorAtlas.js';
import {exampleModels} from './models.js';
import {texturedExamples} from './exampleAssets.js';
import {isModelFile,loadImpostorModel} from './importGeometry.js';
import {createSourcePreview} from './sourcePreview.js';
import {createSpritePreview} from './spritePreview.js';
import {createBenchmarkTab} from './benchmark.js';

const $ = selector=>document.querySelector(selector);
const orbit = $('#orbit'), status = $('#status'), drop = $('#drop'), buttons = [...document.querySelectorAll('[data-export]')];
const tileSize=$('#size'), viewCount=$('#views'), exportLayout=$('#export-layout'), sample=$('#sample');
const outputControls={includeDepth:$('#depth-output'),includeEmissive:$('#emissive-output'),includeMaterials:$('#materials-output')};
const depthPreview=$('#depth-preview');
const sampleDownload=$('#download-sample');
const sheetEdge=$('#sheet-edge'),sheetArea=$('#sheet-area'),sheetPage=$('#sheet-page'),sheetLimits=$('#sheet-limits');
const selectedPreset=()=>Number(viewCount.value)||viewCount.value;

function download(blob,name) {
  const url=URL.createObjectURL(blob),anchor=document.createElement('a');
  anchor.href=url;anchor.download=name;anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),30_000);
}

function sheetPreview(pixels,atlas,page,size) {
  const {columns,rows}=page,width=columns*size;
  const thumb=new Uint8Array(width*rows*size*4);
  const samples=Array.from({length:size},(_,n)=>Math.floor((n+.5)*atlas.tileSize/size));
  for(const {index,column,row} of page.views){
    const view=atlas.views[index],x=view.column*atlas.tileSize,y=view.row*atlas.tileSize;
    const outX=column*size,outY=row*size;
    for(let j=0;j<size;j++)for(let i=0;i<size;i++){
      const from=((y+samples[j])*atlas.width+x+samples[i])*4,to=((outY+j)*width+outX+i)*4;
      thumb[to]=pixels[from];thumb[to+1]=pixels[from+1];thumb[to+2]=pixels[from+2];thumb[to+3]=pixels[from+3];
    }
  }
  return impostorSheetCanvas(thumb,width,rows*size);
}

function report(message,error=false) {
  status.textContent=message;
  status.dataset.error=String(error);
}

function canvasEdgeLimit(){
  const canvas=document.createElement('canvas'),context=canvas.getContext('2d',{willReadFrequently:true});
  function supports(edge){
    try{
      for(const [width,height] of [[edge,1],[1,edge]]){
        canvas.width=width;canvas.height=height;
        context.fillStyle='#fff';context.fillRect(width-1,height-1,1,1);
        if(context.getImageData(width-1,height-1,1,1).data[3]!==255)return false;
      }
      return true;
    }catch{return false;}
  }
  let low=8,high=32768;
  while(low<high){
    const middle=Math.ceil((low+high)/2);
    if(supports(middle))low=middle;else high=middle-1;
  }
  canvas.width=canvas.height=0;
  return low;
}

function start() {
  const engine=new Engine(orbit,true);
  const maxGpuEdge=engine.getCaps().maxTextureSize;
  const browserEdge=canvasEdgeLimit();
  sheetEdge.max=String(browserEdge);sheetEdge.value=String(Math.min(DEFAULT_MAX_SHEET_SIZE,maxGpuEdge,browserEdge));
  const scene=new Scene(engine);
  scene.clearColor=new Color4(.102,.129,.145,1);
  const camera=new ArcRotateCamera('orbit',.72,1.12,4.8,Vector3.Zero(),scene);
  const paired=new ArcRotateCamera('paired',camera.alpha,camera.beta,camera.radius,Vector3.Zero(),scene);
  camera.layerMask=1;paired.layerMask=2;
  camera.viewport=new Viewport(0,0,.5,1);paired.viewport=new Viewport(.5,0,.5,1);
  camera.wheelDeltaPercentage=.075;camera.panningSensibility=0;
  camera.minZ=paired.minZ=.01;camera.maxZ=paired.maxZ=100;
  scene.activeCameras=[camera,paired];
  scene.cameraToUseForPointers=camera;
  camera.attachControl(orbit,false);
  let model,sprite,atlas,previewAtlas,gpuAtlas,origin,stem,source,sheetPlan,requestedSize,selected=-1,request=0;
  let loadingModel=false,exporting=false;
  const spriteMaterial=createSpritePreview(scene);
  const previews={}, sheets={};
  const light=new Vector3(),eye=new Vector3(),tile=new Vector2();
  const empty=RawTexture.CreateRGBATexture(new Uint8Array(4),1,1,scene,false,false);
  spriteMaterial.setVector3('eye',eye);
  function setLight() {
    const angle=Number($('#light').value)*Math.PI/180;
    light.set(Math.cos(angle),.63,Math.sin(angle)).normalize();
    spriteMaterial.setVector3('light',light);
  }
  $('#light').addEventListener('input',setLight);setLight();

  function syncDepthPreview() {
    depthPreview.disabled=!atlas?.depthMap;
    spriteMaterial.setFloat('parallax',depthPreview.checked&&!depthPreview.disabled?1:0);
  }
  depthPreview.addEventListener('change',syncDepthPreview);

  function limits() {
    if(!sheetEdge.validity.valid)throw new RangeError(`Choose a sheet edge from 8 to ${browserEdge} pixels.`);
    return {maxSheetSize:sheetEdge.valueAsNumber,maxSheetPixels:Number(sheetArea.value)};
  }
  function updateSizeLimit(){
    const {maxTileSize}=planGeometryImpostorSheets({tileSize:8,preset:selectedPreset(),...limits()});
    tileSize.max=String(maxTileSize);
    if(tileSize.valueAsNumber>maxTileSize)tileSize.value=String(maxTileSize);
  }

  function rebuild(geometry,name,keepOrbit=false,orientation=null) {
    const parts=geometry.parts??[geometry];
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    for(const {positions} of parts){
      if(!positions?.length)throw new Error('Provide a mesh with triangle geometry.');
      for(let i=0;i<positions.length;i++){const k=i%3;min[k]=Math.min(min[k],positions[i]);max[k]=Math.max(max[k],positions[i]);}
    }
    const center=min.map((value,i)=>(value+max[i])*.5);
    const centered={parts:parts.map(part=>({...part,positions:Float32Array.from(part.positions,(value,i)=>value-center[i%3])}))};
    const preset=selectedPreset(),size=tileSize.valueAsNumber;
    planGeometryImpostorSheets({tileSize:size,preset,...limits()});
    const enabled=Object.fromEntries(Object.entries(outputControls).map(([key,input])=>[key,input.checked]));
    const previewLimit=planGeometryImpostorSheets({tileSize:8,preset,layout:'angular',maxSheetSize:maxGpuEdge,maxSheetPixels:2097152}).maxSingleSheetTileSize;
    const previewSize=Math.min(size,256,previewLimit);
    const baked=bakeGeometryImpostor(centered,{...enabled,tileSize:previewSize,preset,orientation});
    if(source?.geometry!==geometry){const next=createSourcePreview(scene,centered,eye,light);model?.dispose();model=next;}
    sprite?.dispose();gpuAtlas?.dispose();
    atlas=baked;requestedSize=size;
    sprite=new Mesh('baked sprite',scene);
    sprite.setVerticesData('position',[-1,-1,0,1,-1,0,1,1,0,-1,1,0]);
    sprite.setIndices([0,1,2,0,2,3]);sprite.layerMask=2;sprite.material=spriteMaterial;sprite.alwaysSelectAsActiveMesh=true;
    spriteMaterial.setTexture('impostorDepth',empty);spriteMaterial.setTexture('impostorEmissive',empty);
    gpuAtlas=uploadGeometryImpostor(scene,{...atlas,materialMap:null});gpuAtlas.bind(spriteMaterial);
    spriteMaterial.setFloat('extent',atlas.extent);spriteMaterial.setFloat('radius',atlas.radius);syncDepthPreview();
    spriteMaterial.setVector2('grid',new Vector2(atlas.width/previewSize,atlas.height/previewSize));
    stem=(name.replace(/\.[^.]+$/,'').replace(/[^\w.-]+/g,'-')||'geometry');
    const changedPreset=source?.preset!==preset;
    origin=center;source={geometry,centered,name,orientation,preset,enabled};
    const isometric=preset===4||typeof preset==='string'&&(preset.startsWith('isometric')||preset==='dimetric4');
    camera.mode=paired.mode=isometric?Camera.ORTHOGRAPHIC_CAMERA:Camera.PERSPECTIVE_CAMERA;
    spriteMaterial.setFloat('orthographic',Number(isometric));
    camera.lowerRadiusLimit=atlas.radius*1.45;
    camera.upperRadiusLimit=atlas.radius*16;
    if(!keepOrbit)camera.radius=atlas.radius*4.6;
    camera.minZ=paired.minZ=atlas.radius*.015;
    camera.maxZ=paired.maxZ=atlas.radius*32;
    selected=-1;
    if(changedPreset&&isometric)orbitToView(atlas.views[preset==='isometric26'?17:preset==='isometric8'?4:0]);
    if(changedPreset&&preset===1)orbitToView(atlas.views[0]);
    refreshSheets();
    buttons.forEach(button=>button.disabled=exporting||button.closest('.sheet')?.hidden===true);
    $('#snap').disabled=false;$('#first').disabled=false;$('#reset-first').disabled=!orientation;
    $('#first').textContent=preset===1||preset===8?'Set first view':'Set orientation';
  }

  function exportOptions() {
    return {tileSize:requestedSize,preset:atlas.preset,layout:exportLayout.value==='packed'?'compact':'angular',...limits()};
  }

  function orbitToView(view) {
    if(!view)return;
    const modelUp=atlas.orientationAxes?.[1]??Vector3.UpReadOnly;
    const direction=new Vector3(view.direction.x,view.direction.y,view.direction.z);
    // At a pole the model's up axis points along the sight line. Use the
    // baked screen-up vector so the pole tile and mesh have the same roll.
    const pole=Math.abs(direction.x*modelUp.x+direction.y*modelUp.y+direction.z*modelUp.z)>.9999;
    const {x,y,z}=pole?view.up:modelUp;
    const up=new Vector3(x,y,z);
    const upChanged=!camera.upVector.equalsWithEpsilon(up);
    if(upChanged){camera.upVector=up.clone();paired.upVector=up.clone();}
    camera.inertialAlphaOffset=camera.inertialBetaOffset=camera.inertialRadiusOffset=0;
    const position=direction.scale(camera.radius);
    if(upChanged&&camera.position.equals(position))camera.rebuildAnglesAndRadius();
    else camera.setPosition(position);
  }

  function pickSheetView(event) {
    const rect=event.currentTarget.getBoundingClientRect();
    const {page}=previewAtlas,{columns,rows}=page;
    const column=Math.floor((event.clientX-rect.left)/rect.width*columns);
    const row=Math.floor((event.clientY-rect.top)/rect.height*rows);
    const frame=page.views.find(view=>view.column===column&&view.row===rows-1-row);
    if(frame)orbitToView(atlas.views[frame.index]);
  }

  function stepSheetView(event) {
    const step=event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0;
    if(!step)return;
    event.preventDefault();
    orbitToView(atlas.views[(Math.max(0,selected)+step+atlas.viewCount)%atlas.viewCount]);
  }

  function refreshSheets() {
    if(!atlas)return;
    const options=exportOptions(),compact=planGeometryImpostorSheets({...options,layout:'compact'}),angular=planGeometryImpostorSheets({...options,layout:'angular'});
    exportLayout.options[0].textContent=`Compact grid · ${compact.columns} × ${compact.rows}`;
    exportLayout.options[1].textContent=`Angle grid · ${angular.columns} × ${angular.rows}`;
    sheetPlan=options.layout==='compact'?compact:angular;
    const activePage=sheetPlan.pages.find(page=>page.views.some(frame=>frame.index===selected));
    const current=activePage?.index??Math.min(Number(sheetPage.value)||0,sheetPlan.pages.length-1);
    sheetPage.replaceChildren(...sheetPlan.pages.map(page=>new Option(`Page ${page.index+1}/${sheetPlan.pages.length} · ${page.width} × ${page.height}`,String(page.index))));
    sheetPage.value=String(current);sheetPage.hidden=sheetPlan.pages.length===1;
    if(activePage)updateViewLabel(activePage);
    displayPage();
    const max=sheetPlan.maxSingleSheetTileSize;
    const singleSheet=max>=8?`${max.toLocaleString()} px per sprite on one sheet (${(max*sheetPlan.columns).toLocaleString()} × ${(max*sheetPlan.rows).toLocaleString()} px)`:'requires multiple pages at any resolution';
    sheetLimits.textContent=`Sheet limits ${sheetPlan.maxSheetSize.toLocaleString()} px per side (browser tested ${browserEdge.toLocaleString()} px) · ${(sheetPlan.maxSheetPixels/1e6).toFixed(1)} MP · ${singleSheet} · ${sheetPlan.maxTileSize.toLocaleString()} px max single sprite`;
  }
  function displayPage() {
    const page=sheetPlan.pages[Number(sheetPage.value)],{columns,rows}=page;
    const size=Math.min(atlas.tileSize,Math.floor(1152/Math.max(columns,rows)));
    const width=columns*size,height=rows*size;
    previewAtlas={width,height,tileSize:size,page};
    for (const [key,pixels] of Object.entries({albedo:atlas.albedo,normals:atlas.normalMap,depth:atlas.depthMap,
      emissive:atlas.emissiveMap,materials:atlas.materialMap})) {
      previews[key]?.remove();
      $(`#${key}`).hidden=!pixels;
      if(!pixels){delete previews[key];delete sheets[key];continue;}
      sheets[key]=sheetPreview(pixels,atlas,page,size);
      const preview=document.createElement('canvas');preview.width=width;preview.height=height;
      preview.className='atlas-image';preview.tabIndex=0;
      preview.setAttribute('aria-label',`${key} atlas with ${atlas.viewCount} views. Click a tile or use the left and right arrow keys to change view.`);
      preview.addEventListener('click',pickSheetView);
      preview.addEventListener('keydown',stepSheetView);
      $(`#${key}`).append(preview);previews[key]=preview;
    }
    highlightSelection();
    const paging=sheetPlan.pages.length>1?` · ${sheetPlan.pages.length} sheets per map · page ${page.index+1}`:'';
    const resolution=requestedSize!==atlas.tileSize?` · Preview ${atlas.tileSize} px` : '';
    report(`${source.name} · ${atlas.viewCount} views · ${requestedSize} px per sprite · ${page.width} × ${page.height} sheet${paging}${resolution}${source.orientation?' · Custom orientation':''}`);
  }
  function highlightSelection() {
    const {height,tileSize:size,page}=previewAtlas;
    const frame=page.views.find(view=>view.index===selected);
    for (const [key,preview] of Object.entries(previews)) {
      const ctx=preview.getContext('2d');
      ctx.clearRect(0,0,preview.width,preview.height);
      ctx.drawImage(sheets[key],0,0);
      if(!frame)continue;
      ctx.strokeStyle='#bde29e';ctx.lineWidth=2;
      ctx.strokeRect(frame.column*size+1,height-(frame.row+1)*size+1,size-2,size-2);
    }
  }

  function updateViewLabel(activePage){
    $('#view').textContent=`Generated sprite · view ${selected+1}/${atlas.viewCount}${sheetPlan.pages.length>1?` · page ${activePage.index+1}`:''}`;
  }

  scene.onBeforeCameraRenderObservable.add(active=>{
    if (active!==camera||!atlas) return;
    paired.alpha=camera.alpha;paired.beta=camera.beta;paired.radius=camera.radius;
    if(camera.mode===Camera.ORTHOGRAPHIC_CAMERA){
      const halfHeight=camera.radius*Math.tan(camera.fov/2),halfWidth=halfHeight*engine.getRenderWidth()/2/engine.getRenderHeight();
      for(const cam of [camera,paired]){cam.orthoTop=halfHeight;cam.orthoBottom=-halfHeight;cam.orthoLeft=-halfWidth;cam.orthoRight=halfWidth;}
    }
    eye.copyFrom(camera.position);
    const view=selectGeometryImpostorView(camera.position.x,camera.position.y,camera.position.z,atlas);
    if (view.index===selected) return;
    selected=view.index;
    spriteMaterial.setVector3('right',view.right);spriteMaterial.setVector3('up',view.up);
    spriteMaterial.setVector3('bakedDirection',view.direction);
    spriteMaterial.setVector2('tile',tile.set(view.column,view.row));
    const activePage=sheetPlan.pages.find(page=>page.views.some(frame=>frame.index===selected));
    updateViewLabel(activePage);
    if(Number(sheetPage.value)!==activePage.index){sheetPage.value=String(activePage.index);displayPage();}
    else highlightSelection();
  });
  const resize=new ResizeObserver(()=>engine.resize());resize.observe(drop);
  const renderGenerator=()=>scene.render();
  engine.runRenderLoop(renderGenerator);

  const selectedAsset=()=>texturedExamples.find(({id})=>id===sample.value);
  function example() {
    const asset=selectedAsset();
    sampleDownload.hidden=!asset;
    if(asset){loadFiles(asset.files(),asset.label);return;}
    request++;
    loadingModel=false;
    const [,label,createGeometry]=exampleModels.find(([id])=>id===sample.value);
    try{rebuild(createGeometry(),label);}catch(error){report(error.message,true);}
  }
  async function loadFiles(input,label) {
    const files=Array.from(input),file=files.find(isModelFile);
    if(!files.length)return;
    if(!file){report('Choose a GLB, glTF, OBJ, STL or geometry JSON model.',true);return;}
    const current=++request;
    loadingModel=true;
    report(`Baking ${file.name}…`);
    try {
      const geometry=await loadImpostorModel(scene,file,files);
      if (request!==current) return;
      rebuild(geometry,label??file.name);
      if(!label){sample.value='';sampleDownload.hidden=true;}
    } catch(error) {if (request===current) report(error.message,true);}
    finally {if(request===current)loadingModel=false;}
  }
  for(const [id,label] of exampleModels)sample.add(new Option(label,id));
  for(const {id,label} of texturedExamples)sample.add(new Option(label,id));
  const custom=new Option('Imported model','');custom.hidden=true;sample.add(custom);
  sample.value=texturedExamples[0].id;
  sample.addEventListener('change',example);
  sampleDownload.addEventListener('click',async()=>{
    const asset=selectedAsset();
    if(!asset)return;
    const files=asset.files();
    try {
      if(files.length===1)download(files[0],files[0].name);
      else download(await createStoreZip(files.map(file=>[file.name,file])),`${files[0].name.replace(/\.[^.]+$/,'')}.zip`);
    } catch(error) {report(error.message,true);}
  });
  exportLayout.addEventListener('change',refreshSheets);
  sheetPage.addEventListener('change',displayPage);
  function updateSheetLimits(){
    try{updateSizeLimit();if(requestedSize!==tileSize.valueAsNumber)rebake(source?.orientation);else refreshSheets();}
    catch(error){sheetEdge.value=String(sheetPlan?.maxSheetSize??Math.min(DEFAULT_MAX_SHEET_SIZE,maxGpuEdge,browserEdge));sheetArea.value=String(sheetPlan?.maxSheetPixels??DEFAULT_MAX_SHEET_PIXELS);report(error.message,true);}
  }
  sheetEdge.addEventListener('change',updateSheetLimits);
  sheetArea.addEventListener('change',updateSheetLimits);
  function rebake(orientation) {
    if(!source||loadingModel)return;
    const id=++request;
    report(`Rebaking ${source.name}…`);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(request!==id)return;
      try {rebuild(source.geometry,source.name,true,orientation);}
      catch(error) {tileSize.value=String(requestedSize);viewCount.value=String(atlas.preset);report(error.message,true);}
    }));
  }
  tileSize.addEventListener('change',()=>rebake(source?.orientation));
  viewCount.addEventListener('change',()=>rebake(source?.orientation));
  for(const input of Object.values(outputControls))input.addEventListener('change',()=>rebake(source?.orientation));
  $('#first').addEventListener('click',()=>{
    camera.inertialAlphaOffset=camera.inertialBetaOffset=0;
    rebake({firstView:camera.position.asArray(),up:camera.getDirection(Vector3.UpReadOnly).asArray()});
  });
  $('#reset-first').addEventListener('click',()=>rebake(null));
  $('#snap').addEventListener('click',()=>{
    const {x,y,z}=camera.position;
    orbitToView(selectGeometryImpostorView(x,y,z,atlas));
  });
  $('#file').addEventListener('change',event=>{loadFiles(event.target.files);event.target.value='';});
  drop.addEventListener('dragover',event=>{event.preventDefault();drop.classList.add('drag');});
  drop.addEventListener('dragleave',()=>drop.classList.remove('drag'));
  drop.addEventListener('drop',event=>{event.preventDefault();drop.classList.remove('drag');loadFiles(event.dataTransfer.files);});
  for (const button of buttons) button.addEventListener('click',async()=>{
    if(exporting)return;
    exporting=true;buttons.forEach(button=>button.disabled=true);
    const key=button.dataset.export;
    try {
      const exportName=stem;
      const enabled=key==='archive'||key==='manifest'?source.enabled:{includeAlbedo:key==='albedo',includeDepth:key==='depth',includeEmissive:key==='emissive',includeMaterials:key==='materials'};
      const page=Number(sheetPage.value),bake=createGeometryImpostorBake(source.centered,{...enabled,...exportOptions(),orientation:source.orientation});
      const count=bake.pages.length;
      const blob=key==='archive'?await exportImpostorArchive(bake,{origin,onPage:(index,total)=>report(`Exporting page ${index+1} of ${total}…`)}):key==='manifest'?exportImpostorMetadata(bake,{origin,prefix:`${exportName}-`}):(await exportImpostorPage(bake,page,{outputs:[key]}))[key];
      const name=key==='archive'?`${exportName}-atlas.zip`:key==='manifest'?`${exportName}-manifest.json`:`${exportName}-${impostorSheetFilename(key,page,count)}`;
      download(blob,name);
      displayPage();
    } catch(error) {report(error.message,true);}
    finally{exporting=false;buttons.forEach(button=>button.disabled=button.closest('.sheet')?.hidden===true);}
  });
  updateSizeLimit();
  example();
  const benchmark=createBenchmarkTab(()=>source&&atlas?{geometry:source.centered,name:source.name,orientation:source.orientation,options:exportOptions()}:null);
  let showingBenchmark=false;
  function switchTab(showBenchmark){
    if(showBenchmark===showingBenchmark)return;
    showingBenchmark=showBenchmark;
    $('#generator-panel').hidden=showBenchmark;$('#benchmark-panel').hidden=!showBenchmark;
    $('#generator-tab').setAttribute('aria-selected',String(!showBenchmark));$('#benchmark-tab').setAttribute('aria-selected',String(showBenchmark));
    if(showBenchmark){engine.stopRenderLoop(renderGenerator);benchmark.open();}
    else{benchmark.close();engine.resize();engine.runRenderLoop(renderGenerator);}
  }
  $('#generator-tab').addEventListener('click',()=>switchTab(false));
  $('#benchmark-tab').addEventListener('click',()=>switchTab(true));
}

try {start();} catch(error) {report(error.message,true);console.error(error);}
