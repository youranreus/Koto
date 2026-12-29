// Regenerate after updating Bloub with node apps/desktop/scripts/ios-avatar.mjs.

import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { build } from "esbuild";

const require = createRequire(import.meta.resolve("@meowsora/bloub-react"));
const player = require.resolve("@meowsora/bloub-core/player");
const license = await readFile(
  new URL("../node_modules/@meowsora/bloub-react/LICENSE", import.meta.url),
  "utf8",
);
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `import {mountAvatar} from ${JSON.stringify(player)};
window.renderPortrait = async ({shape,material,expression,color,shell}) => {
 if(shell){
 const canvas=document.createElement("canvas");
 canvas.width=canvas.height=300;
 const c=canvas.getContext("2d");
 c.scale(3,3);
 const body=new Path2D("M50 5C81 5 90 10 94 32C96 43 97 55 97 64C97 87 86 94 50 94S3 87 3 64C3 55 4 43 6 32C10 10 19 5 50 5Z");
 c.fillStyle={cream:"#e5d4bb",neutral:"#525765",blue:"#92b9ef",purple:"#baa3ed",green:"#88d3b9",orange:"#f5ab79",pink:"#f3a7bd",yellow:"#f1d662"}[shell];
 c.fill(body);
 const gradient=c.createLinearGradient(0,5,0,94);
 gradient.addColorStop(0,"#ffffff2e");gradient.addColorStop(.6,"#ffffff00");gradient.addColorStop(1,"#382b2929");
 c.fillStyle=gradient;c.fill(body);
 c.fillStyle="#272c37";c.fill(new Path2D("M50 18C80 18 87 23 88 49C89 76 83 81 50 81S11 76 12 49C13 23 20 18 50 18Z"));
 c.lineCap="round";c.strokeStyle="#fffaf0";c.lineWidth=6;c.stroke(new Path2D("M33 43v9M67 43v9"));
 c.lineWidth=2.6;c.stroke(new Path2D("M44 54Q50 60 56 54"));
 return canvas.toDataURL();
 }
 const canvas=document.createElement("canvas");
 document.body.append(canvas);
 const player=mountAvatar(canvas,{shape,material,expression,color,size:256,paused:true,follow:false});
 try{
 const copy=document.createElement("canvas"), ctx=copy.getContext("2d",{willReadFrequently:true});
 for(let n=0;n<100;n++){
 await new Promise(requestAnimationFrame);
 if(!canvas.width||!canvas.height)continue;
 copy.width=canvas.width;copy.height=canvas.height;
 ctx.drawImage(canvas,0,0);
 const pixels=ctx.getImageData(0,0,copy.width,copy.height).data;
 let l=copy.width,t=copy.height,r=-1,b=-1;
 for(let i=3;i<pixels.length;i+=4)if(pixels[i]>0){
 const x=(i>>2)%copy.width,y=Math.floor((i>>2)/copy.width);
 l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x);b=Math.max(b,y);
 }
 if(r<l)continue;
 const size=Math.max(r-l+1,b-t+1)+4;
 copy.width=copy.height=size;
 ctx.drawImage(canvas,Math.round((size-l-r-1)/2),Math.round((size-t-b-1)/2));
 return copy.toDataURL("image/png");
 }
 throw Error("No frame");
 }finally{player.destroy();canvas.remove()}
};`,
  },
  banner: { js: "/*! " + license + " */" },
  bundle: true,
  minify: true,
  write: false,
});
await writeFile(
  new URL(
    "../../../apple/Apps/KotoIOS/Assets.xcassets/BloubPortrait.dataset/portrait.js",
    import.meta.url,
  ),
  outputFiles[0].contents,
);
