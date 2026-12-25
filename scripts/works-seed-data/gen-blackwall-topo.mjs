import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const W=1920,H=1080,N=W*H,LEVELS=26,TAU=Math.PI*2;
const CYAN=[0,243,255],GOLD=[255,209,102],PINK=[255,46,151];
const field=new Float32Array(N),zone=new Uint8Array(N);
let peak=-1,peakX=0,peakY=0;
function hash(x,y){
  let n=Math.imul(x,374761393)^Math.imul(y,668265263)^0x9e3779b9;
  n=Math.imul(n^(n>>>13),1274126177);
  return ((n^(n>>>16))>>>0)/4294967296;
}
function noise(x,y){
  const X=Math.floor(x),Y=Math.floor(y);
  let u=x-X,v=y-Y;
  u=u*u*(3-2*u);v=v*v*(3-2*v);
  const a=hash(X,Y),b=hash(X+1,Y),c=hash(X,Y+1),d=hash(X+1,Y+1);
  return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v;
}
function fbm(x,y){
  let v=0,a=.5,s=0;
  for(let o=0;o<5;o++){v+=a*noise(x,y);s+=a;x=x*2.03+13.7;y=y*2.03+7.9;a*=.5;}
  return v/s;
}
for(let y=0;y<H;y++){
  const v=(y-H/2)/H;
  for(let x=0;x<W;x++){
    const u=(x-W/2)/H,i=y*W+x;
    const g1=Math.exp(-((u+.27)**2+(v+.025)**2)/.043);
    const g2=Math.exp(-((u-.31)**2+(v-.07)**2)/.026);
    const h=Math.max(0,Math.min(1,.07+.43*fbm(u*2.8+12.7,v*2.8+8.3)+.58*g1+.46*g2));
    field[i]=h;zone[i]=g1>.13&&g1>g2?1:g2>.12?2:0;
    if(h>peak){peak=h;peakX=x;peakY=y;}
  }
}
const stride=W*3+1,img=Buffer.alloc(stride*H);
for(let y=0;y<H;y++){
  const v=(y-H/2)/H;
  for(let x=0;x<W;x++){
    const i=y*W+x,h=field[i],u=(x-W/2)/H;
    const xm=x?i-1:i,xp=x<W-1?i+1:i,ym=y?i-W:i,yp=y<H-1?i+W:i;
    const hx=(field[xp]-field[xm])*.5,hy=(field[yp]-field[ym])*.5;
    const grad=Math.sqrt(hx*hx+hy*hy),f=h*LEVELS,k=Math.floor(f);
    const dist=Math.abs(f-k-.5)/Math.max(grad*LEVELS,.001);
    const vig=1-.28*Math.min(1,u*u/.82+v*v/.3);
    let r=(4+7*h)*vig,g=(7+19*h)*vig,b=(18+30*h)*vig;
    if(x%120===0||y%120===0){r+=(22-r)*.16;g+=(67-g)*.16;b+=(82-b)*.16;}
    if(dist<5){
      const major=k%5===0,c=h>.42&&zone[i]===1?GOLD:h>.42&&zone[i]===2?PINK:CYAN;
      const core=Math.max(0,Math.min(1,(major?1.35:.72)-dist));
      const a=Math.min(1,core*(major?1:.8)+Math.max(0,1-dist/(major?5:3))*(major?.15:.07));
      r+=(c[0]-r)*a;g+=(c[1]-g)*a;b+=(c[2]-b)*a;
    }
    const o=y*stride+1+x*3;
    img[o]=r;img[o+1]=g;img[o+2]=b;
  }
}
function ink(x,y,c,a=1){
  x=Math.round(x);y=Math.round(y);
  if(x<0||x>=W||y<0||y>=H)return;
  const o=y*stride+1+x*3;
  img[o]+=(c[0]-img[o])*a;img[o+1]+=(c[1]-img[o+1])*a;img[o+2]+=(c[2]-img[o+2])*a;
}
function line(x0,y0,x1,y1,c,a=.8){
  const n=Math.max(Math.abs(x1-x0),Math.abs(y1-y0));
  for(let i=0;i<=n;i++)ink(x0+(x1-x0)*i/n,y0+(y1-y0)*i/n,c,a);
}
for(const [j,r] of [126,208,290].entries()){
  const c=j===1?GOLD:CYAN;
  for(let a=0;a<TAU;a+=.75/r){
    if(((a*r/17)|0)&1)continue;
    const co=Math.cos(a),si=Math.sin(a);
    ink(peakX+r*co,peakY+r*si,c,j===1?.58:.44);
    ink(peakX+(r+1)*co,peakY+(r+1)*si,c,.16);
  }
}
line(peakX-16,peakY,peakX-5,peakY,GOLD,.9);line(peakX+5,peakY,peakX+16,peakY,GOLD,.9);
line(peakX,peakY-16,peakX,peakY-5,GOLD,.9);line(peakX,peakY+5,peakX,peakY+16,GOLD,.9);
line(peakX,peakY-7,peakX+7,peakY,GOLD,.8);line(peakX+7,peakY,peakX,peakY+7,GOLD,.8);
line(peakX,peakY+7,peakX-7,peakY,GOLD,.8);line(peakX-7,peakY,peakX,peakY-7,GOLD,.8);
for(const [x,y,sx,sy] of [[46,46,1,1],[W-46,46,-1,1],[46,H-46,1,-1],[W-46,H-46,-1,-1]]){
  line(x,y,x+sx*112,y,CYAN,.85);line(x,y,x,y+sy*72,CYAN,.85);
  line(x+sx*12,y+sy*12,x+sx*52,y+sy*12,GOLD,.55);
  line(x+sx*12,y+sy*12,x+sx*12,y+sy*38,GOLD,.55);
}
const CT=new Uint32Array(256);
for(let n=0;n<256;n++){
  let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;
  CT[n]=c>>>0;
}
function crc32(buf){
  let c=~0;for(const b of buf)c=CT[(c^b)&255]^(c>>>8);
  return (c^~0)>>>0;
}
function chunk(type,data){
  const t=Buffer.from(type),out=Buffer.alloc(data.length+12);
  out.writeUInt32BE(data.length);t.copy(out,4);data.copy(out,8);
  out.writeUInt32BE(crc32(Buffer.concat([t,data])),8+data.length);
  return out;
}
const ihdr=Buffer.alloc(13);
ihdr.writeUInt32BE(W,0);ihdr.writeUInt32BE(H,4);ihdr[8]=8;ihdr[9]=2;
const png=Buffer.concat([
  Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),
  chunk('IDAT',deflateSync(img,{level:6})),chunk('IEND',Buffer.alloc(0))
]);
const file=path.resolve('scripts/works-seed-data/blackwall-topo-map.png');
fs.mkdirSync(path.dirname(file),{recursive:true});
fs.writeFileSync(file,png);
console.log(JSON.stringify({file,width:W,height:H,sizeBytes:png.length}));