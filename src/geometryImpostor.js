import {makeImpostorTextureSampler} from './impostorTexture.js';

const vector = (x,y,z) => ({x,y,z});
const components = ({x,y,z}) => [x,y,z];
const cross = (a,b) => vector(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);
const dot = (a,b) => a.x*b.x+a.y*b.y+a.z*b.z;
function normalize({x,y,z}) {
  const length = Math.sqrt(x*x+y*y+z*z)||1;
  return vector(x/length,y/length,z/length);
}

const UP = vector(0,1,0), POLE_UP = vector(0,0,1);
export const IMPOSTOR_VIEW_COUNT = 26;
const profiles=new Map([
  [8,8,1,Math.PI/4,false],
  [26,8,3,Math.PI/4,true],
  [62,12,5,Math.PI/6,true],
  [114,16,7,Math.PI/8,true],
  [182,20,9,Math.PI/10,true],
  [255,23,11,Math.PI/12,true],
].map(
  ([count,columns,bands,pitchStep,poles])=>{
    const yawStep=2*Math.PI/columns,mid=(bands-1)/2;
    const views=Array.from({length:count},(_,index)=>{
      const column=index%columns,row=Math.floor(index/columns);
      const yaw=column*yawStep,pitch=(row-mid)*pitchStep;
      const direction=row===bands ? vector(0,column?1:-1,0) :
        vector(Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch));
      const right=normalize(cross(Math.abs(direction.y)>.99?POLE_UP:UP,direction));
      return {index,column,row,direction,right,up:cross(direction,right)};
    });
    return [count,{columns,bands,pitchStep,poles,yawStep,mid,views,rows:Math.ceil(count/columns)}];
  }));

function directionProfile(directions,columns) {
  const views=directions.map((direction,index)=>{
    const right=normalize(cross(Math.abs(direction.y)>.99?POLE_UP:UP,direction));
    return {index,column:index%columns,row:Math.floor(index/columns),direction,right,up:cross(direction,right)};
  });
  return {columns,rows:Math.ceil(views.length/columns),views,nearest:true};
}

const equator=[vector(1,0,0),vector(0,0,1),vector(-1,0,0),vector(0,0,-1)];
const poles=[vector(0,-1,0),vector(0,1,0)];
const isometricRing=sign=>Array.from({length:4},(_,i)=>normalize(vector(i===0||i===3?1:-1,sign,i<2?1:-1)));
const isoPitch=Math.atan(1/Math.sqrt(2));
profiles.set(1,directionProfile([vector(1,0,0)],1));
profiles.set(6,directionProfile([...equator,...poles],3));
profiles.set(4,directionProfile(isometricRing(1),4));
profiles.set('dimetric4',directionProfile(isometricRing(1).map(({x,z})=>vector(x*3/Math.sqrt(8),.5,z*3/Math.sqrt(8))),4));
profiles.set('isometric8',directionProfile([...isometricRing(-1),...isometricRing(1)],4));
profiles.set('isometric26',directionProfile([
  ...[-1,0,1].flatMap(sign=>Array.from({length:8},(_,i)=>{
    const yaw=i*Math.PI/4,pitch=sign*(i%2?isoPitch:Math.PI/4);
    return vector(Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch));
  })),...poles,
],8));
export const IMPOSTOR_VIEW_PRESETS = Object.freeze([...profiles.keys()]);

function getProfile(viewCount) {
  const aliases={single:1,cube:6,isometric:4,isometric4:4,cube6:6,cube26:'isometric26'};
  const profile=profiles.get(aliases[viewCount]??viewCount);
  if(!profile)throw new RangeError(`Choose an impostor view count from ${IMPOSTOR_VIEW_PRESETS.join(', ')}`);
  return profile;
}

function getOrientation(orientation) {
  if(!orientation)return null;
  const {firstView,up}=orientation;
  if(!firstView||!up||firstView.length!==3||up.length!==3||![...firstView,...up].every(Number.isFinite)) {
    throw new Error('Provide finite XYZ vectors for the first view and up direction');
  }
  const x=normalize(vector(...firstView)),inputUp=normalize(vector(...up));
  const normal=cross(x,inputUp);
  if(dot(normal,normal)<1e-9)throw new Error('The first view and up direction must be independent');
  const z=normalize(normal);
  return [x,cross(z,x),z];
}

function orientViews(views,axes) {
  if(!axes)return views;
  const [x,y,z]=axes;
  const rotate=v=>vector(x.x*v.x+y.x*v.y+z.x*v.z,x.y*v.x+y.y*v.y+z.y*v.z,x.z*v.x+y.z*v.y+z.z*v.z);
  return views.map(view=>({...view,direction:rotate(view.direction),right:rotate(view.right),up:rotate(view.up)}));
}

export function selectGeometryImpostorView(x,y,z,atlasOrViewCount=IMPOSTOR_VIEW_COUNT) {
  const atlas=typeof atlasOrViewCount==='object'?atlasOrViewCount:null;
  const {columns,bands,pitchStep,poles,yawStep,mid,views,nearest}=getProfile(atlas?.preset??atlas?.viewCount??atlasOrViewCount);
  if(atlas?.orientationAxes) {
    [x,y,z]=atlas.orientationAxes.map(axis=>x*axis.x+y*axis.y+z*axis.z);
  }
  if(nearest){
    let index=0,best=-Infinity;
    for(const view of views){
      const score=x*view.direction.x+y*view.direction.y+z*view.direction.z;
      if(score>best){best=score;index=view.index;}
    }
    return (atlas?.views??views)[index];
  }
  const azimuth = x*x + z*z > 1e-12 ? Math.atan2(z,x) : 0;
  const column = Math.floor(azimuth / yawStep + .5);
  const angle = column * yawStep;
  const horizontal = Math.max(1e-8, x*Math.cos(angle) + z*Math.sin(angle));
  const ring = poles?Math.floor(Math.atan2(y,horizontal) / pitchStep + .5):0;
  const index = Math.abs(ring)>mid ? bands*columns+Number(ring>0) : (ring+mid)*columns+(column+columns)%columns;
  return (atlas?.views??views)[index];
}

export function geometryImpostorManifest({width,height,tileSize,extent,radius,viewCount=IMPOSTOR_VIEW_COUNT,preset=viewCount,orientationAxes,views,
  pages,plan,depthMap,emissiveMap,materialMap,maps}) {
  const columns=width/tileSize,rows=height/tileSize;
  const profile=getProfile(preset), frames=views??profile.views;
  const sheets=plan?.pages??pages??[{index:0,width,height,columns,rows}];
  return {version:sheets.length>1?2:1, width, height, tileSize, columns, rows, extent, radius, viewCount,preset, origin:[0,0,0],
    orientation:orientationAxes?{firstView:components(orientationAxes[0]),up:components(orientationAxes[1])}:{firstView:[1,0,0],up:[0,1,0]},
    selection:profile.nearest?{method:'nearest-direction'}:{azimuthDivisions:profile.columns,elevationBands:profile.bands,elevationStepRadians:profile.pitchStep,poles:profile.poles},
    pages:sheets.map(({index,width,height,columns,rows})=>({index,width,height,columns,rows})),
    imageOrigin:'top-left', imageRows:'Exported PNG rows run top to bottom. Flip them on GPU upload for the baked UV convention.',
    normalEncoding:'RGB = object-space normal * 0.5 + 0.5. A = coverage. Decode as 2 * RGB - A before normalization.',
    ...(maps?.depthMap||depthMap?{depthEncoding:'Linear grayscale. Local distance along view.direction = (R * 2 - 1) * radius for covered texels. A = coverage.'}:{}),
    ...(maps?.emissiveMap||emissiveMap?{emissiveEncoding:'RGB = emissive color. A = coverage.'}:{}),
    ...(maps?.materialMap||materialMap?{materialEncoding:'G = roughness, B = metallic, A = coverage. Read as linear data.'}:{}),
    views:frames.map(({index,direction,right,up,page=0,column=index%columns,row=Math.floor(index/columns)})=>({index,page,
      rect:[column*tileSize,sheets[page].height-(row+1)*tileSize,tileSize,tileSize],
      direction:components(direction),right:components(right),up:components(up)}))};
}

export function compactGeometryImpostorColumns(preset) {
  const viewCount=getProfile(preset).views.length;
  let rows=Math.floor(Math.sqrt(viewCount));
  while(viewCount%rows!==0)rows--;
  return viewCount/rows;
}

export const DEFAULT_MAX_SHEET_SIZE=16384;
export const DEFAULT_MAX_SHEET_PIXELS=4096**2;
export function planGeometryImpostorSheets({viewCount=IMPOSTOR_VIEW_COUNT,preset=viewCount,tileSize=48,layout='compact',columns,
  maxSheetSize=DEFAULT_MAX_SHEET_SIZE,maxSheetPixels=DEFAULT_MAX_SHEET_PIXELS}={}) {
  const profile=getProfile(preset);
  viewCount=profile.views.length;
  columns??=layout==='angular'?profile.columns:compactGeometryImpostorColumns(preset);
  if(!Number.isInteger(columns)||columns<1||columns>viewCount)throw new RangeError(`Choose 1 to ${viewCount} atlas columns`);
  if(!Number.isSafeInteger(maxSheetSize)||!Number.isSafeInteger(maxSheetPixels)||maxSheetSize<8||maxSheetPixels<64)throw new RangeError('Invalid sheet limits');
  const rows=Math.ceil(viewCount/columns),maxTileSize=Math.min(maxSheetSize,Math.floor(Math.sqrt(maxSheetPixels)));
  if(!Number.isInteger(tileSize)||tileSize<8||tileSize>maxTileSize)throw new RangeError(`Choose a sprite size from 8 to ${maxTileSize} pixels`);
  const maxSingleSheetTileSize=Math.min(Math.floor(maxSheetSize/Math.max(columns,rows)),Math.floor(Math.sqrt(maxSheetPixels/(columns*rows))));
  const span=Math.floor(maxSheetSize/tileSize),capacity=Math.floor(maxSheetPixels/(tileSize*tileSize));
  const pages=[];
  const plan={preset,viewCount,tileSize,layout,columns,rows,width:columns*tileSize,height:rows*tileSize,maxTileSize,maxSingleSheetTileSize,maxSheetSize,maxSheetPixels,pages};
  if(layout==='compact'&&columns===compactGeometryImpostorColumns(preset)&&tileSize>maxSingleSheetTileSize){
    // Fill each page with the largest complete rectangle that fits. Reflow
    // compact pages so even the last page contains exactly the remaining views.
    let first=0;
    while(first<viewCount){
      const remaining=viewCount-first;
      let pageColumns=1,pageRows=1;
      for(let c=1;c<=Math.min(span,capacity,remaining);c++){
        const r=Math.min(span,Math.floor(Math.min(capacity,remaining)/c));
        const area=c*r,previousArea=pageColumns*pageRows,aspect=Math.abs(c-r),previousAspect=Math.abs(pageColumns-pageRows);
        if(area>previousArea||area===previousArea&&(aspect<previousAspect||aspect===previousAspect&&c>pageColumns)){
          pageColumns=c;pageRows=r;
        }
      }
      const views=Array.from({length:pageColumns*pageRows},(_,i)=>({index:first+i,column:i%pageColumns,row:Math.floor(i/pageColumns),page:pages.length}));
      pages.push({index:pages.length,columns:pageColumns,rows:pageRows,width:pageColumns*tileSize,height:pageRows*tileSize,views});
      first+=views.length;
    }
    return plan;
  }
  let blockColumns=1,blockRows=1,best=Infinity,imbalance=Infinity;
  for(let c=1;c<=Math.min(columns,span,capacity);c++){
    const r=Math.min(rows,span,Math.floor(capacity/c));
    const count=Math.ceil(columns/c)*Math.ceil(rows/r),shape=Math.abs(Math.log(c/r));
    if(count<best||count===best&&shape<imbalance){best=count;imbalance=shape;blockColumns=c;blockRows=r;}
  }
  for(let y=0;y<rows;y+=blockRows)for(let x=0;x<columns;x+=blockColumns){
    const pageColumns=Math.min(blockColumns,columns-x),pageRows=Math.min(blockRows,rows-y),views=[];
    for(let row=0;row<pageRows;row++)for(let column=0;column<pageColumns;column++){
      const index=(y+row)*columns+x+column;
      if(index<viewCount)views.push({index,column,row,page:pages.length});
    }
    if(views.length)pages.push({index:pages.length,columns:pageColumns,rows:pageRows,width:pageColumns*tileSize,height:pageRows*tileSize,views});
  }
  return plan;
}

const mapKeys=['albedo','normalMap','depthMap','emissiveMap','materialMap'];
function withPlan(atlas,plan) {
  const views=new Array(plan.viewCount);
  for(const page of plan.pages)for(const view of page.views)views[view.index]={...atlas.views[view.index],...view};
  return {...atlas,...plan,plan,views};
}

function completeBake(bake) {
  const pages=bake.plan.pages.map(({index})=>bake.bakePage(index));
  const {bakePage,...atlas}=bake;
  return {...atlas,pages,...Object.fromEntries(mapKeys.map(key=>[key,pages.length===1?pages[0][key]:null]))};
}

export function repackGeometryImpostor(source,options={}) {
  const plan=planGeometryImpostorSheets({preset:source.preset??source.viewCount,tileSize:source.tileSize,
    maxSheetSize:source.plan?.maxSheetSize,maxSheetPixels:source.plan?.maxSheetPixels,...options});
  const atlas=withPlan(source,plan),sourcePages=source.pages??[source];
  const maps=source.maps??Object.fromEntries(mapKeys.map(key=>[key,!!sourcePages[0][key]]));
  return {...atlas,maps,bakePage(index,{outputs=mapKeys}={}){
    const page=plan.pages[index],result={...page};
    for(const key of mapKeys){
      result[key]=maps[key]&&outputs.includes(key)?new Uint8Array(page.width*page.height*4):null;
      if(!result[key])continue;
      for(const target of page.views){
        const from=source.views[target.index],sourcePage=sourcePages[from.page??0];
        for(let row=0;row<plan.tileSize;row++){
          const start=((from.row*plan.tileSize+row)*sourcePage.width+from.column*plan.tileSize)*4;
          const end=start+plan.tileSize*4;
          const out=((target.row*plan.tileSize+row)*page.width+target.column*plan.tileSize)*4;
          result[key].set(sourcePage[key].subarray(start,end),out);
        }
      }
    }
    return result;
  }};
}

export function packGeometryImpostor(atlas,columns=compactGeometryImpostorColumns(atlas.preset??atlas.viewCount),limits={}) {
  return completeBake(repackGeometryImpostor(atlas,{columns,...limits}));
}

function computeVertexNormals(positions,indices,rightHanded) {
  const normals=new Float32Array(positions.length),sign=rightHanded?-1:1;
  for(let i=0;i<indices.length;i+=3){
    const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3;
    const ab=vector(positions[a]-positions[b],positions[a+1]-positions[b+1],positions[a+2]-positions[b+2]);
    const cb=vector(positions[c]-positions[b],positions[c+1]-positions[b+1],positions[c+2]-positions[b+2]);
    const {x,y,z}=normalize(cross(ab,cb));
    for(let j=i;j<i+3;j++){
      const offset=indices[j]*3;
      normals[offset]+=sign*x;normals[offset+1]+=sign*y;normals[offset+2]+=sign*z;
    }
  }
  for(let i=0;i<normals.length;i+=3){
    const {x,y,z}=normalize(vector(normals[i],normals[i+1],normals[i+2]));
    normals[i]=x;normals[i+1]=y;normals[i+2]=z;
  }
  return normals;
}

function prepareGeometry(source,includeAlbedo,includeEmissive,includeMaterials) {
  const geometry = source.getVerticesData ? {
    positions:source.getVerticesData('position'), indices:source.getIndices(), normals:source.getVerticesData('normal'),
    colors:includeAlbedo?source.getVerticesData('color'):null, useRightHandedSystem:source.getScene().useRightHandedSystem,
  } : source;
  const {positions} = geometry;
  if (!positions?.length || positions.length % 3 || !positions.every(Number.isFinite)) throw new Error('Provide finite XYZ positions');
  const count = positions.length / 3;
  const indices = geometry.indices?.length ? geometry.indices : Uint32Array.from({length:count}, (_, i) => i);
  if (indices.length % 3 || !indices.every(i=>Number.isInteger(i)&&i>=0&&i<count)) throw new Error('Provide complete triangles with valid indices');
  const normals = geometry.normals??computeVertexNormals(positions,indices,geometry.useRightHandedSystem===true);
  if (geometry.normals&&(normals.length!==positions.length||!normals.every(Number.isFinite))) throw new Error('Provide one finite XYZ normal per vertex');
  const colors = includeAlbedo||geometry.alphaCutoff!=null ? geometry.colors : null;
  const colorStride = colors ? colors.length / count : 0;
  if (colors && (colorStride!==3&&colorStride!==4 || !colors.every(Number.isFinite))) throw new Error('Provide one RGB or RGBA color per vertex');
  const baseColor=geometry.baseColor??[1,1,1,1];
  const emissive=geometry.emissive??(geometry.emissiveTexture?[1,1,1]:[0,0,0]);
  const alphaCutoff=geometry.alphaCutoff;
  const albedoSampler=(includeAlbedo||alphaCutoff!=null)?makeImpostorTextureSampler(geometry.albedoTexture,count,geometry.uvs):null;
  const emissiveSampler=includeEmissive?makeImpostorTextureSampler(geometry.emissiveTexture,count,geometry.uvs):null;
  const materialSampler=includeMaterials?makeImpostorTextureSampler(geometry.materialTexture,count,geometry.uvs):null;
  return {positions,indices,normals,colors,colorStride,baseColor,emissive,alphaCutoff,albedoSampler,emissiveSampler,materialSampler,
    roughness:geometry.roughness??1,metallic:geometry.metallic??(geometry.materialTexture?1:0),projected:new Float64Array(positions.length)};
}

const encode=value=>Math.round(Math.max(0,Math.min(1,value))*255);

// Orthographic depth rasterization from the source mesh. Alpha stores the
// silhouette, while RGB stores unlit color or an encoded object-space normal.
export function createGeometryImpostorBake(source,{includeAlbedo=true,includeDepth=false,includeEmissive=false,
  includeMaterials=false,orientation,layout='angular',...options}={}) {
  const plan=planGeometryImpostorSheets({layout,...options});
  const {tileSize,preset}=plan;
  const profile=getProfile(preset),orientationAxes=getOrientation(orientation),views=orientViews(profile.views,orientationAxes);
  const parts=(source.parts??[source]).map(part=>prepareGeometry(part,includeAlbedo,includeEmissive,includeMaterials));
  let radius = 0;
  for (const {positions} of parts) for (let i = 0; i < positions.length; i += 3) {
    radius = Math.max(radius, Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
  }
  if (!(radius > 0)) throw new Error('Impostor source has no positive extent');
  const extent = radius * tileSize / (tileSize - 4);
  const scale = tileSize / (2 * extent);
  const atlas=withPlan({extent,radius,orientationAxes,views,maps:{albedo:includeAlbedo,normalMap:true,depthMap:includeDepth,emissiveMap:includeEmissive,materialMap:includeMaterials}},plan);
  function bakePage(index,{outputs=mapKeys}={}) {
    const page=plan.pages[index];
    if(!page)throw new RangeError('Invalid atlas page index');
    const {width,height}=page;
    const byteLength=width*height*4;
    const allocate=(key,enabled)=>enabled&&outputs.includes(key)?new Uint8Array(byteLength):null;
    const normalMap=allocate('normalMap',true);
    const albedo=allocate('albedo',includeAlbedo);
    const depthMap=allocate('depthMap',includeDepth);
    const emissiveMap=allocate('emissiveMap',includeEmissive);
    const materialMap=allocate('materialMap',includeMaterials);
    const depth=new Float32Array(tileSize*tileSize);
    const texel=new Float32Array(4), detail=new Float32Array(4);
    for (const {index,column,row} of page.views) {
      const {direction,right,up}=atlas.views[index];
      const ox = column * tileSize, oy = row * tileSize;
      depth.fill(-Infinity);
      for (const part of parts) {
        const {positions,indices,normals,colors,colorStride,baseColor,emissive,alphaCutoff,albedoSampler,emissiveSampler,
          materialSampler,roughness,metallic,projected}=part;
        const dot=(i,v)=>positions[i]*v.x+positions[i+1]*v.y+positions[i+2]*v.z;
        for (let i = 0; i < positions.length; i += 3) {
          projected[i] = tileSize / 2 + dot(i, right) * scale;
          projected[i + 1] = tileSize / 2 + dot(i, up) * scale;
          projected[i + 2] = dot(i, direction);
        }
        for (let i = 0; i < indices.length; i += 3) {
          const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
          const ax = projected[a], ay = projected[a + 1];
          const bx = projected[b], by = projected[b + 1];
          const cx = projected[c], cy = projected[c + 1];
          const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
          if (Math.abs(area) < 1e-8) continue;
          const maxX = Math.min(tileSize - 1, Math.floor(Math.max(ax, bx, cx)));
          const maxY = Math.min(tileSize - 1, Math.floor(Math.max(ay, by, cy)));
          for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= maxY; y++) {
            const py = y + .5 - ay;
            for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= maxX; x++) {
              const px = x + .5 - ax;
              const wb = (px * (cy - ay) - py * (cx - ax)) / area;
              const wc = (py * (bx - ax) - px * (by - ay)) / area;
              const wa = 1 - wb - wc;
              if (wa < 0 || wb < 0 || wc < 0) continue;
              const z = wa * projected[a + 2] + wb * projected[b + 2] + wc * projected[c + 2];
              const pixel = y * tileSize + x;
              if (z <= depth[pixel]) continue;
              const ta=a/3*2,tb=b/3*2,tc=c/3*2;
              if (albedoSampler) albedoSampler(ta,tb,tc,wa,wb,wc,texel);
              if (alphaCutoff!=null) {
                const alpha=colors&&colorStride===4?wa*colors[a/3*4+3]+wb*colors[b/3*4+3]+wc*colors[c/3*4+3]:1;
                if ((albedoSampler?texel[3]:1)*(baseColor[3]??1)*alpha<alphaCutoff)continue;
              }
              depth[pixel] = z;
              const out = ((oy + y) * width + ox + x) * 4;
              if(normalMap){
                const nx = wa * normals[a] + wb * normals[b] + wc * normals[c];
                const ny = wa * normals[a + 1] + wb * normals[b + 1] + wc * normals[c + 1];
                const nz = wa * normals[a + 2] + wb * normals[b + 2] + wc * normals[c + 2];
                const length = Math.hypot(nx, ny, nz);
                const facing = nx * direction.x + ny * direction.y + nz * direction.z;
                const sign = facing < 0 ? -1 : 1;
                const normalScale = length > 1e-8 ? sign * .5 / length : 0;
                normalMap[out] = Math.round((nx * normalScale + .5) * 255);
                normalMap[out + 1] = Math.round((ny * normalScale + .5) * 255);
                normalMap[out + 2] = Math.round((nz * normalScale + .5) * 255);
                normalMap[out + 3] = 255;
              }
              if (albedo) {
                for (let channel = 0; channel < 3; channel++) {
                  const value = colors ? wa * colors[a / 3 * colorStride + channel] + wb * colors[b / 3 * colorStride + channel] + wc * colors[c / 3 * colorStride + channel] : 1;
                  albedo[out + channel] = encode(value*baseColor[channel]*(albedoSampler?texel[channel]:1));
                }
                albedo[out + 3] = 255;
              }
              if(depthMap){
                depthMap[out]=depthMap[out+1]=depthMap[out+2]=encode(z/(radius*2)+.5);
                depthMap[out+3]=255;
              }
              if(emissiveMap){
                if(emissiveSampler)emissiveSampler(ta,tb,tc,wa,wb,wc,detail);
                for(let channel=0;channel<3;channel++)emissiveMap[out+channel]=encode(emissive[channel]*(emissiveSampler?detail[channel]:1));
                emissiveMap[out+3]=255;
              }
              if(materialMap){
                if(materialSampler)materialSampler(ta,tb,tc,wa,wb,wc,detail);
                materialMap[out+1]=encode(roughness*(materialSampler?detail[1]:1));
                materialMap[out+2]=encode(metallic*(materialSampler?detail[2]:1));
                materialMap[out+3]=255;
              }
            }
          }
        }
      }
    }
    return {...page,tileSize,extent,radius,albedo,normalMap,depthMap,emissiveMap,materialMap};
  }
  return {...atlas,bakePage};
}

export function bakeGeometryImpostor(source,options) {
  return completeBake(createGeometryImpostorBake(source,options));
}

export const IMPOSTOR_SAMPLERS = ['impostorAlbedo', 'impostorNormals'];
export const IMPOSTOR_VIEW_GLSL = `
  mat3 impostorView(vec3 toEye, out vec2 tile){
    float stepAngle=.7853981634;
    float azimuth=dot(toEye.xz,toEye.xz)>1.e-12?atan(toEye.z,toEye.x):0.;
    float column=floor(azimuth/stepAngle+.5),angle=column*stepAngle;
    vec2 heading=vec2(cos(angle),sin(angle));
    float ring=floor(atan(toEye.y,max(1.e-8,dot(toEye.xz,heading)))/stepAngle+.5);
    vec3 forward;
    if(abs(ring)>1.5){
      forward=vec3(0.,sign(ring),0.);
      tile=vec2(step(0.,ring),3.);
    }else{
      float elevation=ring*stepAngle;
      forward=vec3(heading.x*cos(elevation),sin(elevation),heading.y*cos(elevation));
      tile=vec2(mod(column,8.),ring+1.);
    }
    vec3 right=normalize(cross(abs(forward.y)>.99?vec3(0.,0.,1.):vec3(0.,1.,0.),forward));
    return mat3(right,cross(forward,right),forward);
  }
  vec2 impostorUV(vec2 tile,vec2 corner){return (tile+.5+corner*.5)/vec2(8.,4.);}
  vec2 impostorPackedUV(vec2 tile,vec2 corner,vec2 sheetGrid){
    float index=tile.y*8.+tile.x;
    vec2 packedTile=vec2(mod(index,sheetGrid.x),floor(index/sheetGrid.x));
    return (packedTile+.5+corner*.5)/sheetGrid;
  }
`;

export const IMPOSTOR_SAMPLE_GLSL = `
  uniform sampler2D impostorNormals;
  vec3 impostorNormal(vec4 texel){
    // The texture is zero outside its silhouette, so bilinear edge samples
    // are coverage weighted. Subtract coverage before normalizing.
    return texel.rgb*2.-texel.a;
  }
`;

// For variable view counts and custom model axes. The column vectors of
// orientation are first view, up, and cross(first view, up).
export const IMPOSTOR_PROFILE_GLSL = `
  mat3 impostorProfileView(vec3 toEye,mat3 orientation,float columns,float bands,float pitchStep,bool poles,out float index){
    vec3 eye=vec3(dot(toEye,orientation[0]),dot(toEye,orientation[1]),dot(toEye,orientation[2]));
    float yawStep=6.2831853072/columns,mid=(bands-1.)*.5;
    float yaw=dot(eye.xz,eye.xz)>1.e-12?atan(eye.z,eye.x):0.;
    float column=floor(yaw/yawStep+.5),angle=column*yawStep;
    vec2 heading=vec2(cos(angle),sin(angle));
    float ring=poles?floor(atan(eye.y,max(1.e-8,dot(eye.xz,heading)))/pitchStep+.5):0.;
    vec3 direction;
    if(abs(ring)>mid){
      direction=vec3(0.,sign(ring),0.);
      index=bands*columns+step(0.,ring);
    }else{
      float pitch=ring*pitchStep;
      direction=vec3(heading.x*cos(pitch),sin(pitch),heading.y*cos(pitch));
      index=(ring+mid)*columns+mod(column,columns);
    }
    vec3 right=normalize(cross(abs(direction.y)>.99?vec3(0.,0.,1.):vec3(0.,1.,0.),direction));
    return orientation*mat3(right,cross(direction,right),direction);
  }
  vec2 impostorIndexedUV(float index,vec2 corner,vec2 grid){
    return (vec2(mod(index,grid.x),floor(index/grid.x))+.5+corner*.5)/grid;
  }
`;
