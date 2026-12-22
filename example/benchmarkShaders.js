import {ShaderMaterial} from '@babylonjs/core/Materials/shaderMaterial.js';
import {ShaderLanguage} from '@babylonjs/core/Materials/shaderLanguage.js';
import '@babylonjs/core/ShadersWGSL/ShadersInclude/instancesDeclaration.js';

const rotation=`fn spinBasis()->mat3x3f {
  return mat3x3f(uniforms.spinMatrix[0].xyz,uniforms.spinMatrix[1].xyz,uniforms.spinMatrix[2].xyz);
}`;
const common=`attribute position: vec3f;
  #include<instancesDeclaration>
  uniform viewProjection: mat4x4f;uniform spinMatrix:mat4x4f;uniform eye:vec3f;uniform preLight:vec3f;
  varying localLight:vec3f;`;

export function benchmarkMeshMaterial(scene,source,cull) {
  const color=!!source.colors,surface=!!source.surface,textured=source.textured,masked=source.masked;
  const surfaceValue=surface?'input.vSurface':`vec4f(${source.surfaceConstant.map(value=>Number(value).toFixed(8)).join(',')})`;
  const material=new ShaderMaterial('benchmark mesh',scene,{
    vertexSource:`${common}
      attribute normal:vec3f;${color?'attribute color:vec4f;varying vColor:vec4f;':''}${textured?'attribute uv:vec2f;varying vUv:vec2f;':''}${surface?'attribute surface:vec4f;varying vSurface:vec4f;':''}
      varying vNormal:vec3f;
      varying localEye:vec3f;
      ${rotation}
      @vertex fn main(input:VertexInputs)->FragmentInputs {
        let center=input.world3.xyz;let pose=mat3x3f(input.world0.xyz,input.world1.xyz,input.world2.xyz);let spin=spinBasis();
        vertexOutputs.position=uniforms.viewProjection*vec4f(center+spin*(pose*input.position),1.);
        vertexOutputs.localLight=transpose(pose)*uniforms.preLight;
        vertexOutputs.localEye=transpose(pose)*(transpose(spin)*(uniforms.eye-center));
        vertexOutputs.vNormal=input.normal;${color?'vertexOutputs.vColor=input.color;':''}${textured?'vertexOutputs.vUv=input.uv;':''}${surface?'vertexOutputs.vSurface=input.surface;':''}
      }`,
    fragmentSource:`varying vNormal:vec3f;${color?'varying vColor:vec4f;':''}${textured?'varying vUv:vec2f;':''}${surface?'varying vSurface:vec4f;':''}
      varying localLight:vec3f;varying localEye:vec3f;
      ${source.textured?'var sourceTexture: texture_2d_array<f32>;var sourceTextureSampler:sampler;':''}
      fn wrap(v:f32,mode:f32)->f32 {
        if(mode<.5){return clamp(v,0.,1.);}if(mode<1.5){return fract(v);}
        return 1.-abs(1.-(v-floor(v/2.)*2.));
      }
      @fragment fn main(input:FragmentInputs)->FragmentOutputs {
        var color=${color?'input.vColor':'vec4f(1.)'};
        ${textured||masked?`let surface=${surfaceValue};`:''}
        ${textured?'color*=textureSample(sourceTexture,sourceTextureSampler,vec2f(wrap(input.vUv.x,surface.z),wrap(input.vUv.y,surface.w)),i32(round(surface.x)));':''}
        ${masked?'if(color.a<surface.y){discard;}':''}
        var n=normalize(input.vNormal);if(dot(n,input.localEye)<0.){n=-n;}
        fragmentOutputs.color=vec4f(color.rgb*(.35+.65*max(0.,dot(n,input.localLight))),1.);
      }`,
  },{shaderLanguage:ShaderLanguage.WGSL,attributes:['position','normal',...(color?['color']:[]),...(textured?['uv']:[]),...(surface?['surface']:[])],uniforms:['world','viewProjection','spinMatrix','eye','preLight'],samplers:textured?['sourceTexture']:[]});
  material.backFaceCulling=cull;
  if(source.textured)material.setTexture('sourceTexture',source.texture);
  return material;
}

export function benchmarkSpriteMaterial(scene) {
  const material=new ShaderMaterial('benchmark sprites',scene,{
    vertexSource:`${common}
      uniform extent:f32;uniform screenNormal:vec3f;uniform preScreenNormal:vec3f;uniform viewCount:f32;
      var viewLut:texture_2d<f32>;var basisLut:texture_2d<f32>;
      varying vUv:vec2f;varying vLayer:f32;
      ${rotation}
      @vertex fn main(input:VertexInputs)->FragmentInputs {
        let center=input.world3.xyz;let pose=mat3x3f(input.world0.xyz,input.world1.xyz,input.world2.xyz);let spin=spinBasis();
        var index=0;
        if(uniforms.viewCount>1.){
          let eyeDir=transpose(pose)*uniforms.preScreenNormal;
          let n=eyeDir/(abs(eyeDir.x)+abs(eyeDir.y)+abs(eyeDir.z));
          var uv=n.xy;
          if(n.z<0.){uv=(1.-abs(uv.yx))*select(vec2f(-1.),vec2f(1.),uv>=vec2f(0.));}
          let grid=vec2i(clamp((uv*.5+.5)*256.,vec2f(0.),vec2f(255.)));
          index=i32(round(textureLoad(viewLut,grid,0).r*255.));
        }
        let bakedUp=spin*(pose*textureLoad(basisLut,vec2i(index,1),0).xyz);
        // The quad is parallel to the image plane at every view count. Project
        // the baked up axis into that plane to carry the object's apparent roll.
        var up=bakedUp-uniforms.screenNormal*dot(bakedUp,uniforms.screenNormal);
        if(dot(up,up)<.00001){
          let bakedRight=spin*(pose*textureLoad(basisLut,vec2i(index,0),0).xyz);
          up=cross(uniforms.screenNormal,bakedRight);
        }
        up=normalize(up);
        let right=cross(up,uniforms.screenNormal);
        let point=(right*input.position.x+up*input.position.y)*uniforms.extent;
        vertexOutputs.position=uniforms.viewProjection*vec4f(center+point,1.);
        vertexOutputs.vUv=input.position.xy*.5+.5;vertexOutputs.vLayer=f32(index);
        vertexOutputs.localLight=transpose(pose)*uniforms.preLight;
      }`,
    fragmentSource:`varying vUv:vec2f;varying vLayer:f32;varying localLight:vec3f;
      var albedo:texture_2d_array<f32>;var albedoSampler:sampler;
      var normals:texture_2d_array<f32>;var normalsSampler:sampler;
      @fragment fn main(input:FragmentInputs)->FragmentOutputs {
        let layer=i32(round(input.vLayer));let n=textureSample(normals,normalsSampler,input.vUv,layer);
        if(n.a<.45){discard;}
        let base=textureSample(albedo,albedoSampler,input.vUv,layer);
        let lit=.35+.65*max(0.,dot(normalize(n.rgb*2.-n.a),input.localLight));
        fragmentOutputs.color=vec4f(base.rgb*lit/max(base.a,.01),1.);
      }`,
  },{shaderLanguage:ShaderLanguage.WGSL,attributes:['position'],uniforms:['world','viewProjection','spinMatrix','eye','preLight','extent','screenNormal','preScreenNormal','viewCount'],samplers:['viewLut','basisLut','albedo','normals']});
  material.backFaceCulling=false;
  return material;
}
