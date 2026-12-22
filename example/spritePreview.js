import {ShaderMaterial} from '@babylonjs/core/Materials/shaderMaterial.js';
import {IMPOSTOR_SAMPLE_GLSL} from '../src/geometryImpostor.js';

export function createSpritePreview(scene) {
  const material=new ShaderMaterial('sprite preview',scene,{
    vertexSource:`precision highp float;
      attribute vec3 position;uniform mat4 worldViewProjection;uniform vec3 right,up;
      uniform float extent,parallax;varying vec2 localUv;varying vec3 planePoint;
      void main(){vec2 corner=position.xy*(1.+.7*parallax);localUv=.5+corner*.5;
        planePoint=(right*corner.x+up*corner.y)*extent;
        gl_Position=worldViewProjection*vec4(planePoint,1.);}`,
    fragmentSource:`precision highp float;
      varying vec2 localUv;varying vec3 planePoint;
      uniform vec3 light,eye,right,up,bakedDirection;uniform vec2 tile,grid;
      uniform float extent,radius,parallax,orthographic;
      uniform sampler2D impostorAlbedo,impostorDepth,impostorEmissive;
      ${IMPOSTOR_SAMPLE_GLSL}
      vec2 atlasUv(vec2 q){return (tile+q)/grid;}
      bool inside(vec2 q){return all(greaterThan(q,vec2(0.)))&&all(lessThan(q,vec2(1.)));}
      bool intersects(vec2 q,float z){
        if(!inside(q))return false;
        vec4 depth=texture2D(impostorDepth,atlasUv(q));
        return depth.a>=.4&&z<=(depth.r/depth.a*2.-1.)*radius;
      }
      void main(){
        vec2 sourceUv=localUv;
        if(parallax>.5){
          vec3 ray=normalize(eye-planePoint*(1.-orthographic));
          vec2 offset=vec2(dot(ray,right),dot(ray,up))/(max(.15,dot(ray,bakedDirection))*extent*2.);
          float stepDepth=radius/12.;float hit=-2.*radius;
          for(int i=0;i<=24;i++){
            float z=radius-float(i)*stepDepth;
            if(intersects(localUv+offset*z,z)){hit=z;break;}
          }
          if(hit<-radius)discard;
          float lower=hit,upper=min(radius,hit+stepDepth);
          for(int i=0;i<3;i++){
            float z=(lower+upper)*.5;
            if(intersects(localUv+offset*z,z))lower=z;else upper=z;
          }
          sourceUv=localUv+offset*lower;
        }
        if(!inside(sourceUv))discard;
        vec2 uv=atlasUv(sourceUv);
        vec4 s=texture2D(impostorNormals,uv);if(s.a<.4)discard;
        float lit=.38+.62*max(0.,dot(normalize(impostorNormal(s)),light));
        vec3 color=texture2D(impostorAlbedo,uv).rgb*lit+texture2D(impostorEmissive,uv).rgb;
        gl_FragColor=vec4(color/s.a,1.);}`,
  },{attributes:['position'],uniforms:['world','worldViewProjection','right','up','bakedDirection','tile','grid','extent','radius','parallax','orthographic','light','eye'],
    samplers:['impostorAlbedo','impostorNormals','impostorDepth','impostorEmissive']});
  material.backFaceCulling=false;
  return material;
}
