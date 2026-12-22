import {metricMemory,metricNumber} from './benchmarkMetrics.js';

const modes=[['mesh','Thin-instance mesh'],['sprites','GPU-lit billboards'],['native','Babylon sprites (albedo)']];
const metrics=[
  {key:'gpuMs',label:'GPU time',unit:'ms',lower:true},
  {key:'cpuTotalMs',label:'CPU frame work',unit:'ms',lower:true},
  {key:'frameMs',label:'Frame time',unit:'ms',lower:true},
  {key:'fps',label:'Frame rate',unit:'FPS',lower:false},
  {key:'gpuP95Ms',label:'GPU p95',unit:'ms',lower:true},
  {key:'cpuP95Ms',label:'CPU p95',unit:'ms',lower:true},
  {key:'gpuBufferBytes',label:'GPU buffers',memory:true,lower:true},
  {key:'gpuTextureBytes',label:'GPU textures',memory:true,lower:true},
  {key:'gpuAssetBytes',label:'GPU active assets',memory:true,lower:true},
  {key:'cpuPayloadBytes',label:'CPU backing arrays',memory:true,lower:true},
  {key:'bufferWriteBytes',label:'Buffer uploads / frame',memory:true,lower:true},
  {key:'drawCalls',label:'Draw calls / frame',number:true,lower:true},
  {key:'triangles',label:'Triangles submitted',integer:true,lower:true},
];
const byKey=new Map(metrics.map(metric=>[metric.key,metric]));
const $=selector=>document.querySelector(selector);

function node(tag,text,properties={}){
  const element=document.createElement(tag);
  if(text!==undefined)element.textContent=text;
  for(const [key,value] of Object.entries(properties))element[key]=value;
  return element;
}

function heading(text,scope='col',span=1){return node('th',text,{scope,colSpan:span});}
function presetGroup(row){
  return JSON.stringify([String(row.preset??''),row.layout??'',row.maxSheetSize??'',row.maxSheetPixels??'']);
}
function presetText(row,optionNames){
  return optionNames.get(String(row.preset))??row.label?.replace(/^(GPU|Babylon) · /,'')??String(row.preset??'Unknown preset');
}
function metricText(value,metric){
  if(!Number.isFinite(value))return '—';
  if(metric.memory)return metricMemory(value);
  if(metric.integer)return Math.round(value).toLocaleString();
  if(metric.number)return Number.isInteger(value)?String(value):value.toFixed(2);
  return `${value>0&&value<.01?'<0.01':metricNumber(value)}${metric.unit?' '+metric.unit:''}`;
}
function gpuComparable(a,b,key){return !key.startsWith('gpu')||!key.endsWith('Ms')||(a?.gpuScope??'frame')===(b?.gpuScope??'frame');}
function measuredRatio(row,baseline,metric){
  const value=row?.[metric.key],reference=baseline?.[metric.key];
  if(!Number.isFinite(value)||!Number.isFinite(reference)||value<=0||reference<=0||!gpuComparable(row,baseline,metric.key))return null;
  return metric.lower?reference/value:value/reference;
}

export function createBenchmarkReport(onSelect){
  const modeTable=$('#bench-mode-comparison'),sweepTable=$('#bench-resolution-matrix'),qualityTable=$('#bench-sheet-comparison');
  const presetSelect=$('#bench-report-preset'),sizeSelect=$('#bench-report-size'),metricSelect=$('#bench-report-metric'),allSizes=$('#bench-report-all-sizes');
  let rows=[],groups=[],baseline,preferred={preset:'26',tileSize:48},optionNames=new Map();
  for(const metric of metrics)metricSelect.add(new Option(metric.label,metric.key));
  metricSelect.value='gpuMs';

  function cell(row,metric,{ratio=false}={}){
    const value=row?.[metric.key],td=node('td');
    if(!Number.isFinite(value)){
      td.textContent=row&&metric.key.startsWith('gpu')&&metric.key.endsWith('Ms')?'N/A':'—';td.className='bench-unmeasured';
      td.title=row?.label?.includes('skipped')?row.label:row?'Metric unavailable in this measurement':'No measurement for this setting';return td;
    }
    const button=node('button',undefined,{type:'button',className:'bench-value'});
    button.append(node('strong',metricText(value,metric)));
    if(ratio){
      const speed=measuredRatio(row,baseline,metric);
      if(speed!==null&&row!==baseline){
        const performance=node('small',`${speed.toFixed(2)}× mesh`);
        performance.className=speed>=1.05?'bench-good':speed<=.95?'bench-slow':'';
        button.append(performance);td.dataset.result=speed>=1.05?'faster':speed<=.95?'slower':'similar';
      }
    }
    button.title=`Inspect ${row.label??row.mode} results`;
    button.addEventListener('click',()=>onSelect(row));td.append(button);return td;
  }
  function buildGroups(){
    baseline=rows.find(row=>row.mode==='mesh');
    optionNames=new Map([...$('#views').options].map(option=>[option.value,option.textContent]));
    const groupsByKey=new Map();
    for(const row of rows){
      if(row.mode==='mesh'||row.preset==null||row.tileSize==null)continue;
      const key=presetGroup(row);
      if(!groupsByKey.has(key))groupsByKey.set(key,{key,preset:String(row.preset),label:presetText(row,optionNames),layout:row.layout,maxSheetSize:row.maxSheetSize,maxSheetPixels:row.maxSheetPixels,cases:new Map()});
      const group=groupsByKey.get(key);
      if(!group.cases.has(Number(row.tileSize)))group.cases.set(Number(row.tileSize),{});
      group.cases.get(Number(row.tileSize))[row.mode]=row;
    }
    const order=[...optionNames.keys()];
    groups=[...groupsByKey.values()].sort((a,b)=>(order.indexOf(a.preset)<0?Infinity:order.indexOf(a.preset))-(order.indexOf(b.preset)<0?Infinity:order.indexOf(b.preset))||a.label.localeCompare(b.label));
    for(const group of groups)if(groups.filter(other=>other.preset===group.preset).length>1){
      group.label+=` · ${group.layout??'recorded layout'}${group.maxSheetSize?` · ${group.maxSheetSize.toLocaleString()} px` : ''}${group.maxSheetPixels?` · ${(group.maxSheetPixels/1e6).toFixed(1)} MP`:''}`;
    }
  }
  function selectedGroup(){return groups.find(group=>group.key===presetSelect.value);}
  function updateSelectors(){
    const current=selectedGroup();
    const desired=groups.find(group=>group.key===preferred.key)||groups.find(group=>group.preset===preferred.preset&&group.cases.has(preferred.tileSize))||groups.find(group=>group.preset===preferred.preset)||current||groups[0];
    presetSelect.replaceChildren(...groups.map(group=>new Option(group.label,group.key)));
    presetSelect.disabled=!desired;sizeSelect.disabled=!desired;
    if(!desired){sizeSelect.replaceChildren();return;}
    presetSelect.value=desired.key;
    const sizes=[...desired.cases.keys()].sort((a,b)=>a-b);
    sizeSelect.replaceChildren(...sizes.map(size=>new Option(`${size} px`,String(size))));
    sizeSelect.value=String(sizes.includes(preferred.tileSize)?preferred.tileSize:sizes[0]);
  }
  function renderModes(){
    const group=selectedGroup(),size=Number(sizeSelect.value),setting=group?.cases.get(size)??{};
    const thead=node('thead'),head=node('tr');head.append(heading('Metric'),...modes.map(([,label])=>heading(label)));thead.append(head);
    const body=node('tbody');
    const summary=node('tr');summary.append(heading('Setting','row'),node('td','Baseline'),...['sprites','native'].map(mode=>{
      const row=setting[mode],pageText=row?.pages==null?'—':`${row.pages} export sheet${row.pages===1?'':'s'}`;
      return node('td',row?`${size} px · ${pageText}`:'—');
    }));body.append(summary);
    const modeRows=[baseline,setting.sprites,setting.native];
    for(const key of ['fps','frameMs','cpuTotalMs','gpuMs','gpuP95Ms','triangles','drawCalls','gpuBufferBytes','gpuTextureBytes','gpuAssetBytes','cpuPayloadBytes','bufferWriteBytes']){
      const metric=byKey.get(key),tr=node('tr');tr.append(heading(metric.label,'row'));
      for(const row of modeRows)tr.append(cell(row,metric,{ratio:['fps','frameMs','gpuMs','cpuTotalMs'].includes(key)}));body.append(tr);
    }
    modeTable.replaceChildren(thead,body);
  }
  function renderSweep(){
    const metric=byKey.get(metricSelect.value),available=[...new Set(groups.flatMap(group=>[...group.cases.keys()]))].sort((a,b)=>a-b);
    // Keep the dense, directly comparable sweep visible by default. Additional
    // selected and oversized resolutions are available with the checkbox.
    const common=available.filter(size=>groups.filter(group=>group.cases.has(size)).length>=Math.max(1,Math.ceil(groups.length/2)));
    const sizes=allSizes.checked||!common.length?available:common;
    allSizes.disabled=common.length===available.length||!common.length;
    const header=node('thead'),top=node('tr'),bottom=node('tr');
    top.append(node('th','Orientation preset',{scope:'col',rowSpan:2}));
    for(const size of sizes){top.append(heading(`${size} px`,'colgroup',2));bottom.append(heading('GPU'),heading('Babylon'));}
    header.append(top,bottom);
    const body=node('tbody');
    for(const group of groups){
      const tr=node('tr');tr.append(heading(group.label,'row'));
      for(const size of sizes){const setting=group.cases.get(size)??{};tr.append(cell(setting.sprites,metric,{ratio:true}),cell(setting.native,metric,{ratio:true}));}body.append(tr);
    }
    sweepTable.replaceChildren(header,body);
    $('#bench-matrix-baseline').textContent=baseline?`Mesh baseline ${metricText(baseline[metric.key],metric)} · ${metric.lower?'Lower':'Higher'} is better.`:`${metric.lower?'Lower':'Higher'} is better.`;
    $('#bench-matrix-empty').hidden=groups.length>0;
  }
  function renderHighResolution(){
    const highGroups=groups.filter(group=>[...group.cases.entries()].some(([size,setting])=>size>=384||Object.values(setting).some(row=>row.pages>1)));
    const head=node('thead'),top=node('tr'),bottom=node('tr');
    top.append(...['Orientation preset','Tile resolution','Export sheets / map'].map(label=>node('th',label,{scope:'col',rowSpan:2})),heading('GPU-lit billboards','colgroup',3),heading('Babylon sprites','colgroup',3));
    for(const mode of ['sprites','native'])bottom.append(heading('GPU ms'),heading('CPU ms'),heading('Texture memory'));
    head.append(top,bottom);
    const body=node('tbody');
    for(const group of highGroups){
      const sizes=[...group.cases.keys()].sort((a,b)=>a-b);
      for(const [index,size] of sizes.entries()){
        const setting=group.cases.get(size),sample=setting.sprites??setting.native,tr=node('tr');
        if(index===0)tr.className='bench-resolution-start';
        if(sample?.pages>1)tr.classList.add('bench-multiple-sheets');
        if(index===0)tr.append(node('th',group.label,{scope:'rowgroup',rowSpan:sizes.length}));
        const pageCell=node('td',sample?.pages==null?'—':String(sample.pages));
        if(sample?.sheetDimensions){
          pageCell.title=sample.sheetDimensions;
          const dimensions=[...new Set(sample.sheetDimensions.split(' · '))];
          pageCell.append(node('small',dimensions.join(' + '),{className:'bench-sheet-dim'}));
        }
        tr.append(node('td',`${size} px`),pageCell);
        for(const mode of ['sprites','native'])for(const key of ['gpuMs','cpuTotalMs','gpuTextureBytes'])tr.append(cell(setting[mode],byKey.get(key)));
        body.append(tr);
      }
    }
    qualityTable.replaceChildren(head,body);
    $('#bench-sheet-empty').hidden=highGroups.length>0;
  }
  presetSelect.addEventListener('change',()=>{const group=selectedGroup();preferred={key:group?.key,preset:group?.preset,tileSize:Number(sizeSelect.value)};updateSelectors();renderModes();});
  sizeSelect.addEventListener('change',()=>{preferred.tileSize=Number(sizeSelect.value);renderModes();});
  metricSelect.addEventListener('change',renderSweep);
  allSizes.addEventListener('change',renderSweep);
  return {show(results,{preset,tileSize}={}){
    rows=results;
    if(preset!==undefined)preferred={preset:String(preset),tileSize:Number(tileSize)};
    buildGroups();updateSelectors();renderModes();renderSweep();renderHighResolution();
    $('#bench-report-empty').hidden=rows.length>0;
    $('#bench-report-tables').hidden=rows.length===0;
  }};
}
