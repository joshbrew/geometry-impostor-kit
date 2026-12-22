import {SpriteRenderer} from '@babylonjs/core/Sprites/spriteRenderer.js';
import {ThinSprite} from '@babylonjs/core/Sprites/thinSprite.js';
import {RawTexture} from '@babylonjs/core/Materials/Textures/rawTexture.js';
import {Constants} from '@babylonjs/core/Engines/constants.js';
import {Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {compactGeometryImpostorColumns,planGeometryImpostorSheets} from '../src/geometryImpostor.js';

// Use Babylon's real SpriteRenderer with ThinSprite records (no picking or
// scene-object overhead). Pack a hardware-sized runtime sheet whenever possible
// so the native renderer only needs one instance buffer and one sprite batch.
export function createNativeBenchmarkSprites(scene,bake,matrices) {
  const engine=scene.getEngine(),count=matrices.length/16,tile=bake.tileSize;
  const cap=engine.getCaps().maxTextureSize,maxSheetPixels=Math.floor((512*1024*1024-count*64)/4);
  const compact=compactGeometryImpostorColumns(bake.viewCount),columns=compact*tile<=cap?compact:Math.ceil(Math.sqrt(bake.viewCount));
  const runtime=planGeometryImpostorSheets({viewCount:bake.viewCount,tileSize:tile,columns,maxSheetSize:cap,maxSheetPixels});
  const budget=runtime.pages.reduce((sum,page)=>sum+page.width*page.height*4+count*64,0);
  if(budget>512*1024*1024||runtime.pages.some(page=>Math.max(page.width,page.height)>cap)){
    throw new RangeError('The native sprite pages exceed the 512 MiB texture and instance-buffer budget.');
  }
  const pages=[],meta=new Array(bake.viewCount),sprites=[];
  try{
    for(const page of runtime.pages){
      const pixels=new Uint8Array(page.width*page.height*4);
      for(const view of page.views){
        meta[view.index]={page:page.index,cell:view.row*page.columns+view.column};
        for(let y=0;y<tile;y++){
          const from=(view.index*tile*tile+y*tile)*4,to=((view.row*tile+y)*page.width+view.column*tile)*4;
          pixels.set(bake.colorPixels.subarray(from,from+tile*4),to);
        }
      }
      const texture=RawTexture.CreateRGBATexture(pixels,page.width,page.height,scene,false,false,Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      texture.gammaSpace=false;texture.wrapU=texture.wrapV=Constants.TEXTURE_CLAMP_ADDRESSMODE;
      const renderer=new SpriteRenderer(engine,count,0,scene);renderer.texture=texture;renderer.cellWidth=renderer.cellHeight=tile;renderer.fogEnabled=false;
      pages.push({renderer,sprites:[]});
    }
    for(let i=0;i<count;i++){
      const sprite=new ThinSprite(),m=i*16;
      sprite.position.x=matrices[m+12];sprite.position.y=matrices[m+13];sprite.position.z=matrices[m+14];
      sprite.width=sprite.height=bake.extent*2;sprite.invertU=true;sprite.invertV=true;sprite.cellIndex=0;sprites.push(sprite);
    }
  }catch(error){for(const page of pages)page.renderer.dispose();throw error;}
  const preNormal=new Vector3(),preUp=new Vector3(),preRight=new Vector3();
  function inverseDirection(direction,rotation,out){
    const m=rotation.m,x=direction.x,y=direction.y,z=direction.z;
    out.set(m[0]*x+m[1]*y+m[2]*z,m[4]*x+m[5]*y+m[6]*z,m[8]*x+m[9]*y+m[10]*z);
  }
  return {pages,sprites,matrices,update(rotation,screenNormal,screenUp,screenRight){
    inverseDirection(screenNormal,rotation,preNormal);
    inverseDirection(screenUp,rotation,preUp);inverseDirection(screenRight,rotation,preRight);
    for(const page of pages)page.sprites.length=0;
    for(let i=0;i<count;i++){
      const m=i*16,xx=matrices[m],xy=matrices[m+1],xz=matrices[m+2],yx=matrices[m+4],yy=matrices[m+5],yz=matrices[m+6],zx=matrices[m+8],zy=matrices[m+9],zz=matrices[m+10];
      const x=xx*preNormal.x+xy*preNormal.y+xz*preNormal.z,y=yx*preNormal.x+yy*preNormal.y+yz*preNormal.z,z=zx*preNormal.x+zy*preNormal.y+zz*preNormal.z;
      const inverse=1/(Math.abs(x)+Math.abs(y)+Math.abs(z));let u=x*inverse,v=y*inverse;
      if(z<0){const oldU=u;u=(1-Math.abs(v))*(oldU<0?-1:1);v=(1-Math.abs(oldU))*(v<0?-1:1);}
      const col=Math.min(255,Math.max(0,Math.floor((u*.5+.5)*256)));
      const row=Math.min(255,Math.max(0,Math.floor((v*.5+.5)*256)));
      const index=bake.lookup[row*256+col],view=bake.views[index],entry=meta[index];
      const up=view.up,right=view.right;
      let ux=xx*up.x+yx*up.y+zx*up.z,uy=xy*up.x+yy*up.y+zy*up.z,uz=xz*up.x+yz*up.y+zz*up.z;
      let horizontal=ux*preRight.x+uy*preRight.y+uz*preRight.z,vertical=ux*preUp.x+uy*preUp.y+uz*preUp.z;
      let angle;
      if(horizontal*horizontal+vertical*vertical<.00001){
        ux=xx*right.x+yx*right.y+zx*right.z;uy=xy*right.x+yy*right.y+zy*right.z;uz=xz*right.x+yz*right.y+zz*right.z;
        horizontal=ux*preRight.x+uy*preRight.y+uz*preRight.z;vertical=ux*preUp.x+uy*preUp.y+uz*preUp.z;
        angle=Math.atan2(-vertical,-horizontal);
      }else angle=Math.atan2(-horizontal,vertical);
      const sprite=sprites[i];sprite.angle=angle;sprite.cellIndex=entry.cell;pages[entry.page].sprites.push(sprite);
    }
  },render(camera){
    let triangles=0;
    for(const page of pages)if(page.sprites.length){
      const before=engine._drawCalls.current;
      page.renderer.render(page.sprites,0,camera.getViewMatrix(),camera.getProjectionMatrix());
      triangles+=page.sprites.length*2*(engine._drawCalls.current-before);
    }
    return triangles;
  },dispose(){for(const page of pages)page.renderer.dispose();}};
}
