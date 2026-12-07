/** A photographic bas-relief texture, revealed by a local moving grazing light. */
const SOURCE='/reverie/assets/marble-memory-relief-v1.png';
const VERTEX=`
attribute vec2 aPosition;
varying vec2 vUV;
void main(){vUV=aPosition*.5+.5;gl_Position=vec4(aPosition,0.,1.);}`;
const FRAGMENT=`
precision highp float;
varying vec2 vUV;
uniform sampler2D uStone;
uniform vec2 uResolution;
uniform vec2 uImageSize;
uniform vec3 uPointer;
uniform vec3 uTraces[5];
uniform float uStatic;
float luminance(vec3 c){return dot(c,vec3(.299,.587,.114));}
vec2 photoUV(vec2 uv){
  float screen=uResolution.x/uResolution.y;
  float photo=uImageSize.x/uImageSize.y;
  if(screen<photo){uv.x=(uv.x-.5)*(screen/photo)+(screen<.9?.23:.5);}
  else{uv.y=(uv.y-.5)*(photo/screen)+.5;}
  return uv;
}
float lightField(vec2 pixel,vec3 spot,float radius){
  vec2 delta=(pixel-spot.xy)*vec2(.92,1.);
  float irregular=sin(pixel.x*.018+pixel.y*.009)*9.+sin(pixel.y*.026)*6.;
  float distance=max(0.,length(delta)+irregular);
  return pow(1.-smoothstep(radius*.07,radius,distance),1.55)*spot.z;
}
void main(){
  vec2 pixel=vec2(vUV.x,1.-vUV.y)*uResolution;
  float radius=clamp(uResolution.x*.16,175.,275.);
  float reveal=lightField(pixel,uPointer,radius);
  for(int i=0;i<5;i++){reveal=max(reveal,lightField(pixel,uTraces[i],radius*.88)*.73);}
  reveal=clamp(reveal,0.,1.);
  vec2 uv=photoUV(vUV);
  vec3 stone=texture2D(uStone,uv).rgb;
  float height=luminance(stone);
  vec2 texel=vec2(1.5)/uImageSize;
  float left=luminance(texture2D(uStone,uv-vec2(texel.x,0.)).rgb);
  float right=luminance(texture2D(uStone,uv+vec2(texel.x,0.)).rgb);
  float down=luminance(texture2D(uStone,uv-vec2(0.,texel.y)).rgb);
  float up=luminance(texture2D(uStone,uv+vec2(0.,texel.y)).rgb);
  vec3 normal=normalize(vec3((left-right)*9.,(down-up)*9.,1.));
  vec2 lamp=vec2(uPointer.x/uResolution.x,1.-uPointer.y/uResolution.y);
  vec3 light=normalize(vec3((lamp-vUV)*vec2(2.,1.6),.38));
  float grazing=dot(normal,light)-light.z;
  float specular=pow(max(dot(normal,normalize(light+vec3(0.,0.,1.))),0.),38.);
  vec3 paper=mix(vec3(.991,.985,.969),vec3(.964,.951,.922),vUV.x*.40+(1.-vUV.y)*.20);
  // Preserve the actual carved photograph, rather than revealing its original colors.
  vec3 relief=mix(vec3(height),stone,.48);
  relief=clamp((relief-vec3(.91))*1.14+vec3(.952,.944,.927),0.,1.);
  relief+=vec3(grazing*.27+specular*.036)*reveal;
  float presence=mix(.035,.16,uStatic)+reveal*.94;
  vec3 color=mix(paper,relief,clamp(presence,0.,1.));
  // The flat surface remains continuous: there is no bright cursor disc or hard photo edge.
  gl_FragColor=vec4(color,1.);
}`;

export function createMarbleSurface(canvas){
  const image=new Image();image.decoding='async';
  let width=innerWidth,height=innerHeight,disposed=false,ready=false;
  let gl;
  try{gl=canvas.getContext('webgl',{alpha:false,antialias:false,preserveDrawingBuffer:true,powerPreference:'low-power'});}catch{}
  const pictureReady=new Promise(resolve=>{
    image.onload=()=>{ready=true;resolve(true);};image.onerror=()=>resolve(false);image.src=SOURCE;
  });
  if(!gl){
    const ctx=canvas.getContext('2d');
    function drawImage(alpha){
      if(!ready||!ctx)return;
      const scale=Math.max(width/image.width,height/image.height),w=image.width*scale,h=image.height*scale;
      ctx.globalAlpha=alpha;ctx.drawImage(image,(width-w)*(width/height<.9?.23:.5),(height-h)/2,w,h);ctx.globalAlpha=1;
    }
    return {ready:pictureReady,webgl:false,resize(w,h){width=w;height=h;canvas.width=w;canvas.height=h;},
      render(pointer,traces,staticMode){if(!ctx)return;ctx.fillStyle='#faf8f2';ctx.fillRect(0,0,width,height);drawImage(staticMode?.16:.035);
        if(pointer.active>.01&&ready){ctx.save();const mask=ctx.createRadialGradient(pointer.x,pointer.y,15,pointer.x,pointer.y,225);mask.addColorStop(0,`rgba(0,0,0,${pointer.active})`);mask.addColorStop(1,'transparent');
          const layer=document.createElement('canvas');layer.width=width;layer.height=height;const l=layer.getContext('2d');
          const scale=Math.max(width/image.width,height/image.height);l.drawImage(image,(width-image.width*scale)/2,(height-image.height*scale)/2,image.width*scale,image.height*scale);l.globalCompositeOperation='destination-in';l.fillStyle=mask;l.fillRect(0,0,width,height);ctx.drawImage(layer,0,0);ctx.restore();}
      },dispose(){disposed=true;}};
  }
  const shader=(type,source)=>{const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;};
  const vertex=shader(gl.VERTEX_SHADER,VERTEX),fragment=shader(gl.FRAGMENT_SHADER,FRAGMENT);
  const program=gl.createProgram();gl.attachShader(program,vertex);gl.attachShader(program,fragment);gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));gl.useProgram(program);
  const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
  const position=gl.getAttribLocation(program,'aPosition');gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
  const texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,1,1,0,gl.RGB,gl.UNSIGNED_BYTE,new Uint8Array([250,248,242]));
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  const uniforms=Object.fromEntries(['uStone','uResolution','uImageSize','uPointer','uTraces[0]','uStatic'].map(name=>[name,gl.getUniformLocation(program,name)]));
  gl.uniform1i(uniforms.uStone,0);gl.uniform2f(uniforms.uImageSize,1,1);
  pictureReady.then(ok=>{if(ok&&!disposed){gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,image);gl.uniform2f(uniforms.uImageSize,image.naturalWidth,image.naturalHeight);}});
  const traceData=new Float32Array(15);
  return {ready:pictureReady,webgl:true,
    resize(w,h){width=w;height=h;const scale=Math.min(devicePixelRatio||1,1.5,Math.sqrt(3000000/(w*h)));canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);gl.viewport(0,0,canvas.width,canvas.height);},
    render(pointer,traces,staticMode){
      if(disposed||gl.isContextLost())return;
      gl.uniform2f(uniforms.uResolution,width,height);gl.uniform3f(uniforms.uPointer,pointer.x,pointer.y,pointer.active);
      for(let i=0;i<5;i++){const t=traces[i];traceData[i*3]=t?.x??-1000;traceData[i*3+1]=t?.y??-1000;traceData[i*3+2]=t?.strength??0;}
      gl.uniform3fv(uniforms['uTraces[0]'],traceData);gl.uniform1f(uniforms.uStatic,staticMode?1:0);gl.drawArrays(gl.TRIANGLES,0,6);
    },
    dispose(){disposed=true;gl.deleteTexture(texture);gl.deleteBuffer(buffer);gl.deleteProgram(program);gl.deleteShader(vertex);gl.deleteShader(fragment);}
  };
}
