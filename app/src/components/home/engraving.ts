// The opening of the home: the ship engraves itself, stroke by stroke, and its lanterns light as the last stroke lands.
// It never covers the page: the title and the buttons are there from the first frame.
// The map holds two grey pictures side by side: the lines of the ship, and the moment at which each point is cut.
/* eslint-disable */
export function engraveShip(host: HTMLElement, o: { map: string; force?: boolean }): ((keep?: boolean) => void) | null {
const img=host.querySelector('img') as HTMLImageElement,KEY='nb-engraving',D=document.documentElement;
const CROP=[1470/3600,210/2025,2040/3600,1620/2025],DRAW=2.7,LIGHT=.87,GLOW=1.15,LAMP=[.888,.722];
const show=()=>{D.classList.remove('nb-cut');img.style.maskImage=img.style.webkitMaskImage=''};
let seen=false;try{seen=sessionStorage.getItem(KEY)==='1'}catch(e){}
// a slow link, a data saver or a small phone gets the finished ship at once: the drawing would only delay the picture
const nv=navigator as any,cn=nv.connection,slow=!!(cn&&(cn.saveData||/2g|3g/.test(cn.effectiveType||'')))||(nv.deviceMemory>0&&nv.deviceMemory<=2);
if(!o.force&&(seen||slow||matchMedia('(prefers-reduced-motion: reduce)').matches||document.hidden)){show();return null}
const cv=document.createElement('canvas');cv.setAttribute('aria-hidden','true');cv.className='cut';
Object.assign(cv.style,{position:'absolute',left:CROP[0]*100+'%',top:CROP[1]*100+'%',width:CROP[2]*100+'%',height:CROP[3]*100+'%'});
const gl=cv.getContext('webgl',{alpha:true,premultipliedAlpha:true,antialias:false,preserveDrawingBuffer:!!o.force});
if(!gl){show();return null}
const map=new Image();let raf=0,t0=0,over=false;
const end=(keep=true)=>{if(over)return;over=true;clearTimeout(guard);cancelAnimationFrame(raf);show();cv.remove();img.style.opacity='';const x=gl.getExtension('WEBGL_lose_context');x&&x.loseContext();if(keep)try{sessionStorage.setItem(KEY,'1')}catch(e){}};
const guard=setTimeout(()=>{if(!t0)end()},2500);
const VS='attribute vec2 a;varying vec2 v;void main(){v=vec2(a.x*.5+.5,.5-a.y*.5);gl_Position=vec4(a,0.,1.);}';
const FS=`precision highp float;varying vec2 v;uniform sampler2D m;uniform float p;
void main(){
float ink=texture2D(m,vec2(clamp(v.x*.5,.0004,.4996),v.y)).r;
float at=texture2D(m,vec2(clamp(.5+v.x*.5,.5004,.9996),v.y)).r;
float age=p-at;
// a stroke starts as a hairline and opens to its full width
float open=clamp(age/.13,0.,1.);open=1.-(1.-open)*(1.-open);
float lo=mix(.88,-.30,open);
float a=ink*smoothstep(lo,lo+.30,ink)*smoothstep(0.,.006,age);
// fresh metal: warm where the burin has just passed, then cool
float hot=exp(-max(age,0.)/.036);
vec3 c=mix(vec3(.905,.912,.945),vec3(1.,.80,.42),hot*.85);
a=min(1.,a*(1.+hot*.55));
gl_FragColor=vec4(c*a,a);}`;
const sh=(t:number,s:string)=>{const x=gl.createShader(t)!;gl.shaderSource(x,s);gl.compileShader(x);return x};
let U: WebGLUniformLocation|null=null;
const init=()=>{const P=gl.createProgram()!;gl.attachShader(P,sh(gl.VERTEX_SHADER,VS));gl.attachShader(P,sh(gl.FRAGMENT_SHADER,FS));gl.linkProgram(P);if(!gl.getProgramParameter(P,gl.LINK_STATUS))return false;gl.useProgram(P);
gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);const a=gl.getAttribLocation(P,'a');gl.enableVertexAttribArray(a);gl.vertexAttribPointer(a,2,gl.FLOAT,false,0,0);
gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());gl.texImage2D(gl.TEXTURE_2D,0,gl.LUMINANCE,gl.LUMINANCE,gl.UNSIGNED_BYTE,map);for(const[k,x]of[[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE],[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR]] as [number,number][])gl.texParameteri(gl.TEXTURE_2D,k,x);
U=gl.getUniformLocation(P,'p');const r=cv.getBoundingClientRect(),d=Math.min(devicePixelRatio||1,2);cv.width=Math.round(r.width*d);cv.height=Math.round(r.height*d);gl.viewport(0,0,cv.width,cv.height);return true};
const cx=(CROP[0]+CROP[2]*LAMP[0])*100+'%',cy=(CROP[1]+CROP[3]*LAMP[1])*100+'%';
const frame=(t:number)=>{ // t in seconds
const x=Math.min(t/DRAW,1),p=x<.1?x*x*6:.06+(x-.1)*1.17; // a soft start, then a steady hand: it does not slow down at the end
gl.uniform1f(U,p+Math.max(t-DRAW,0)/DRAW);gl.drawArrays(gl.TRIANGLES,0,3);
const g=(t-LIGHT*DRAW)/GLOW;
if(g>0){const w=img.clientWidth,k=Math.min(g,1),e=k<.55?.30*(1-Math.pow(1-k/.55,2.2)):.30+.75*Math.pow((k-.55)/.45,1.8),r=e*w,s=r*(k<.55?.05:.35);
const f=k<.3?.82+.18*Math.sin(k*60)*(1-k/.3)+.18*(k/.3):1;
img.style.opacity=String(f);const mk=`radial-gradient(circle at ${cx} ${cy},#000 ${s.toFixed(1)}px,transparent ${Math.max(r,1).toFixed(1)}px)`;img.style.maskImage=mk;img.style.webkitMaskImage=mk}
else img.style.opacity='0';
return t>=LIGHT*DRAW+GLOW};
const go=()=>{if(over)return;img.style.opacity='0';host.insertBefore(cv,img.closest('picture')||img);if(!init()){img.style.opacity='';end();return}
if(o.force){D.classList.remove('nb-cut');t0=1;clearTimeout(guard);(host as any).engraving={frame,total:LIGHT*DRAW+GLOW};return}
t0=performance.now()+60;const tick=(n:number)=>{if(frame(Math.max(0,(n-t0)/1000))){img.style.opacity='';end();return}raf=requestAnimationFrame(tick)};D.classList.remove('nb-cut');raf=requestAnimationFrame(tick)};
map.onload=()=>(img.decode?img.decode():Promise.resolve()).then(go,()=>{img.style.opacity='';end()});map.onerror=()=>end();map.src=o.map;
return end;
}
