"use strict";
window.Darkroom = (() => {
  const $=byId, ore=OpenRawEditor, zero=Develop.defaults;
  const host=$("dr-stage"), screen=$("dr-image"), panel=$("dr-groups");
  const ctx=screen.getContext("2d",{willReadFrequently:true});
  const groups={}, fields=[], tabs=[], histogram=document.createElement("canvas");
  histogram.width=240; histogram.height=160;
  const bins=Array.from({length:3},()=>new Uint32Array(256));
  let previous, zoomRatio=0, dx=0, dy=0, compare="", split=.5, tool="hand", pan, area, meta="";
  let channel="master", band="Hue", zone="Mid", curveIndex=-1, lastColour=0;
  const read=()=>activePhoto?.develop ? {...zero,...activePhoto.develop} : zero;
  function change(patch) {
    if (!activePhoto || loadingPhoto || replayingHistory) return;
    const next={...read(),...patch};
    activePhoto.develop=Develop.changed(next) ? next : undefined;
    restoredPreview=null;
    $("filmstrip").children[importedPhotos.indexOf(activePhoto)]?.classList.toggle("has-develop",!!activePhoto.develop);
    controls(); queuePreview(); persistSession();
  }
  const button=(parent,label,fn,title=label)=>{
    const b=document.createElement("button");
    b.type="button";b.textContent=label;b.title=title;b.setAttribute("aria-label",title);
    b.onclick=fn;parent.append(b);return b;
  };
  function div(parent,cls) {
    const block=document.createElement("div");block.className=cls;parent.append(block);return block;
  }
  function group(id,name,open=false) {
    const section=div(panel,"dr-group"), header=div(section,"dr-heading"), body=div(section,"dr-body");
    const g=groups[id]={section,body,keys:[]};
    const title=button(header,name,()=>expand(id,body.hidden));
    g.title=title;
    const reset=button(header,"",()=>change(Object.fromEntries(g.keys.map(k=>[k,zero[k]]))),"重置"+name);
    reset.innerHTML='<svg><use href="#i-reset"/></svg>';
    g.reset=reset;
    expand(id,open);
    return body;
  }
  function expand(id,open) {
    const g=groups[id];g.body.hidden=!open;if(id==="emulsion"&&open)refreshStocks(true);g.title.setAttribute("aria-expanded",open);
    if(!open&&id==="local"&&tool==="mask")arm(false);
    document.querySelector('[data-group="'+id+'"]')?.setAttribute("aria-pressed",open);
  }
  function field(id,key,name,track,min=-100,max=100,step=1,scale=100) {
    const g=groups[id],wrap=div(g.body,"dr-field");
    g.keys.push(key);
    const label=document.createElement("label"),num=document.createElement("input"),range=document.createElement("input");
    label.textContent=name;label.htmlFor=range.id="dr-"+key;
    num.type="number";range.type="range";
    for (const n of [num,range]) {
      n.min=min;n.max=max;n.step=step;n.setAttribute("aria-label",name+(n===num?"数值":""));
      n.oninput=()=>{if (Number.isFinite(n.valueAsNumber)) change({[key]:clamp(n.valueAsNumber,min,max)/scale});};
      n.onchange=()=>{controls(true);commitHistory();};
      n.ondblclick=()=>change({[key]:zero[key]});
    }
    num.onblur=()=>controls(true);
    num.onkeydown=e=>{if(e.key==="Enter")num.blur();};
    label.ondblclick=e=>{e.preventDefault();change({[key]:zero[key]});};
    if (track) wrap.style.setProperty("--track","linear-gradient(to right,"+track+")");
    wrap.append(label,num,range);
    fields.push({key,wrap,num,range,scale,step});
    return wrap;
  }
  function switches(parent,choices,get,set) {
    const row=div(parent,"dr-tabs");
    for (const [value,label] of Object.entries(choices)) {
      const b=button(row,label,()=>{set(value);controls();});
      tabs.push(()=>b.setAttribute("aria-pressed",get()===value));
    }
  }
  group("light","光线",true);
  field("light","exposure","曝光","", -5,5,.01,1);
  for (const [key,name] of Object.entries({contrast:"对比度",highlights:"高光",shadows:"阴影",whites:"白色",blacks:"黑色"})) field("light",key,name);
  const color=group("color","颜色",true);
  const wb=div(color,"dr-line");
  wb.innerHTML='<span>白平衡</span><select id="dr-wb" aria-label="白平衡"><option value="shot">原照设置</option><option value="auto">自动</option><option value="day">日光</option><option value="cloud">阴天</option><option value="shade">阴影</option><option value="lamp">钨丝灯</option><option value="custom">自定义</option></select>';
  $("dr-wb").onchange=e=>{
    if (!photo) return;
    const k=e.target.value;
    if(k==="custom")return;
    const [temp,tint]=({shot:[0,0],day:[.05,0],cloud:[.18,.03],shade:[.29,.05],lamp:[-.33,.06]})[k]||[];
    change(k==="auto"?Develop.auto(photo,read(),true):{temp,tint});
    e.target.value=k;
  };
  field("color","temp","色温","#4169db,#aaa,#e7cf50");
  field("color","tint","色调","#61bf57,#999,#c45fbc");
  field("color","vibrance","自然饱和度","#888,#b55c45");
  field("color","saturation","饱和度","#888,#d84547");
  group("presence","效果");
  field("presence","texture","纹理");field("presence","clarity","清晰度");field("presence","dehaze","去朦胧");
  const curves=group("curve","曲线");
  groups.curve.keys.push("curve");
  switches(curves,{master:"RGB",r:"红",g:"绿",b:"蓝"},()=>channel,k=>{channel=k;curveIndex=-1;});
  const graph=document.createElement("canvas");
  graph.id="dr-curve";graph.width=graph.height=512;graph.tabIndex=0;
  graph.title="单击添加控制点，拖动调整，右键或 Delete 删除";curves.append(graph);
  const info=div(curves,"dr-line");
  info.innerHTML='<span id="dr-coordinates"></span>';
  const curveTatBtn=button(info,"✎ 画面拉曲线",()=>setTool(tool==="curve-tat"?"hand":"curve-tat"),"点击照片任意位置并上下拖动，直接拉动对应亮度的曲线");
  button(info,"线性",()=>replacePoints(zero.curve.master));
  button(info,"中对比",()=>replacePoints([[0,0],[.25,.2],[.75,.8],[1,1]]));
  button(info,"强对比",()=>replacePoints([[0,0],[.25,.14],[.75,.86],[1,1]]));
  let curveTatDrag=null,curveTatHover=-1;
  const mixer=group("mixer","颜色混合器");
  switches(mixer,{Hue:"色相",Sat:"饱和度",Lum:"明亮度"},()=>band,k=>band=k);
  const colors=["#e35745","#ea9438","#ded851","#70bd53","#45cfcb","#4c8ae6","#9b6cd1","#d454ae"];
  const names=["红色","橙色","黄色","绿色","浅绿色","蓝色","紫色","洋红"];
  for (const [i,key] of ["Red","Orange","Yellow","Green","Aqua","Blue","Purple","Magenta"].entries()) {
    for(const [suffix,track] of Object.entries({Hue:[colors[(i+7)%8],colors[i],colors[(i+1)%8]],Sat:["#888",colors[i]],Lum:["#191919",colors[i],"#eee"]})) {
      field("mixer","hsl"+key+suffix,names[i],track.join(",")).dataset.band=suffix;
    }
  }
  const grading=group("grade","颜色分级");
  switches(grading,{Shadow:"阴影",Mid:"中间调",High:"高光",Global:"全局"},()=>zone,k=>zone=k);
  const wheel=document.createElement("canvas");
  wheel.className="dr-wheel";wheel.width=wheel.height=420;wheel.title="拖动选择色相和饱和度，双击复位";grading.append(wheel);
  for(const where of ["Shadow","Mid","High","Global"]) {
    const key="grade"+where;
    field("grade",key+"Hue","色相","red,yellow,lime,cyan,blue,magenta,red",0,360,1,360).dataset.zone=where;
    field("grade",key+"Sat","饱和度",null,0).dataset.zone=where;
    field("grade",key+"Lum","明亮度").dataset.zone=where;
  }
  field("grade","gradeBlending","混合",null,0);
  field("grade","gradeBalance","平衡");
  const filmPanel=group("emulsion","胶片模拟");
  function selectIn(parent,id,labels,callback){
    const node=document.createElement("select");
    node.id=id;node.className="lab-select";
    labels.forEach((label,i)=>node.add(new Option(label,i)));
    node.onchange=()=>callback(+node.value);parent.append(node);return node;
  }
  function hint(parent,text){div(parent,"lab-hint").textContent=text;}
  hint(filmPanel,"胶片色调 · RGB 近似模拟");
  const look=selectIn(filmPanel,"dr-look",ore.looks.map(x=>x[0]),v=>change({look:v,stockId:""}));
  hint(filmPanel,"相纸");
  const paper=selectIn(filmPanel,"dr-paper",["中性相纸","哑光 · 柔和黑位","光面 · 高反差"],v=>change({paper:v}));
  groups.emulsion.keys.push("look","paper");
  field("emulsion","amount","胶片与相纸强度",null,0);
  field("emulsion","grain","颗粒",null,0);
  hint(filmPanel,"感光乳剂光晕 · Halation");
  field("emulsion","halation","光晕强度","#633b31,#ffa37b",0);
  field("emulsion","radius","扩散半径",null,0);
  group("detail","锐化与降噪");
  for(const [k,label] of Object.entries({sharp:"锐化",lumaNR:"明度降噪",colorNR:"色彩降噪"}))field("detail",k,label,null,0);
  group("optics","镜头校正");
  field("optics","distortion","畸变");
  field("optics","ca","红青色差","#db7056,#72caca");
  field("optics","vignette","暗角补偿");
  const cropGroup=group("crop","裁切与旋转");
  const cropPanel=$("dr-crop"),cropIcon=document.querySelector('[data-group="crop"]');
  cropPanel.append(groups.crop.section);
  button(groups.crop.title.parentElement,"完成",()=>openCrop(false),"完成裁切与旋转 (Enter)");
  groups.crop.title.onclick=()=>openCrop(false);
  groups.crop.title.title="返回调色设置";
  groups.crop.keys.push("labCrop");
  const emptyCrop=()=>({orient:0,angle:0,flipH:false,flipV:false,perspV:0,perspH:0,rect:[0,0,1,1],aspect:"free"});
  const readCrop=()=>{const c=read().labCrop;return c?{...emptyCrop(),...c,rect:c.rect?c.rect.slice():[0,0,1,1]}:emptyCrop();};
  let cropOpen=false,cropDrag=null,cropDraft=null;
  function updateCrop(patch,commit=false){
    const next={...readCrop(),...patch};
    const isId=!ore.hasLabCrop(next);
    change({labCrop:isId?null:next});
    if(commit)commitHistory();
  }
  function openCrop(on){
    if(on&&(!photo||loadingPhoto))return;
    if(on){if(!maskPanel.hidden)openMasks(false);if(scanTool)endScanTool();if(compare)mode("");}
    cropOpen=!!on;cropDrag=cropDraft=null;
    panel.hidden=cropOpen||!maskPanel.hidden;
    cropPanel.hidden=!cropOpen;
    expand("crop",cropOpen);
    if(cropOpen)setTool("crop");
    else if(tool==="crop")setTool("hand");
    if(!cropOpen&&cropPanel.contains(document.activeElement))cropIcon.focus({preventScroll:true});
    queuePreview();
  }
  const aspectOpts=[["free","自由比例"],["orig","原始比例"],["1:1","1 : 1 方形"],["3:2","3 : 2 (135)"],["4:3","4 : 3"],["4:5","4 : 5 竖版"],["16:9","16 : 9 宽屏"]];
  hint(cropGroup,"拖动四角或边缘裁切，拖动框内平移。按 Enter 完成，Esc 退出。");
  const aspectRow=div(cropGroup,"dr-line");
  const aspectSel=document.createElement("select");aspectSel.id="dr-crop-aspect";aspectSel.className="lab-select";aspectSel.style.margin="0";
  aspectOpts.forEach(([v,l])=>aspectSel.add(new Option(l,v)));
  const swapAspectBtn=button(aspectRow,"横竖切换",()=>{
    const c=readCrop(),r=c.rect,cx=(r[0]+r[2])/2,cy=(r[1]+r[3])/2;
    const w=r[2]-r[0],h=r[3]-r[1];
    const nw=Math.min(1,h),nh=Math.min(1,w);
    const x0=clamp(cx-nw/2,0,1-nw),y0=clamp(cy-nh/2,0,1-nh);
    updateCrop({rect:[x0,y0,x0+nw,y0+nh]},true);
  });
  aspectRow.prepend(aspectSel);
  function targetAspectRatio(c){
    if(!c||c.aspect==="free")return 0;
    const dim=photo?Develop.dimensions(photo):{width:3,height:2};
    const fw=c.orient%2?dim.height:dim.width,fh=c.orient%2?dim.width:dim.height;
    const frameAR=fw/Math.max(1,fh);
    if(c.aspect==="orig")return 1; // 1 in normalized UV space equals original frame aspect ratio
    const [a,b]=c.aspect.split(":").map(Number);
    return (a/b)/frameAR;
  }
  aspectSel.onchange=()=>{
    const aspect=aspectSel.value,c={...readCrop(),aspect};
    const ar=targetAspectRatio(c);
    if(ar>0){
      const r=c.rect,cx=(r[0]+r[2])/2,cy=(r[1]+r[3])/2;
      let w=r[2]-r[0],h=w/ar;
      if(h>1){h=1;w=h*ar;}if(w>1){w=1;h=w/ar;}
      const x0=clamp(cx-w/2,0,1-w),y0=clamp(cy-h/2,0,1-h);
      updateCrop({aspect,rect:[x0,y0,x0+w,y0+h]},true);
    }else updateCrop({aspect},true);
  };
  const angWrap=div(cropGroup,"dr-field"),angLabel=document.createElement("label"),angOut=document.createElement("output"),angRange=document.createElement("input");
  angLabel.textContent="角度拉直";angLabel.htmlFor=angRange.id="dr-crop-angle";
  Object.assign(angRange,{type:"range",min:-45,max:45,step:.1});
  angRange.oninput=()=>{angOut.textContent=Number(angRange.value).toFixed(1)+"°";updateCrop({angle:+angRange.value});};
  angRange.onchange=()=>commitHistory();
  angRange.ondblclick=angLabel.ondblclick=e=>{e.preventDefault();updateCrop({angle:0},true);};
  angWrap.append(angLabel,angOut,angRange);
  const pvWrap=div(cropGroup,"dr-field"),pvLabel=document.createElement("label"),pvOut=document.createElement("output"),pvRange=document.createElement("input");
  pvLabel.textContent="垂直校正";pvLabel.htmlFor=pvRange.id="dr-crop-perspV";
  Object.assign(pvRange,{type:"range",min:-100,max:100,step:1});
  pvRange.oninput=()=>{pvOut.textContent=pvRange.value;updateCrop({perspV:+pvRange.value/100});};
  pvRange.onchange=()=>commitHistory();
  pvRange.ondblclick=pvLabel.ondblclick=e=>{e.preventDefault();updateCrop({perspV:0},true);};
  pvWrap.append(pvLabel,pvOut,pvRange);
  const phWrap=div(cropGroup,"dr-field"),phLabel=document.createElement("label"),phOut=document.createElement("output"),phRange=document.createElement("input");
  phLabel.textContent="水平校正";phLabel.htmlFor=phRange.id="dr-crop-perspH";
  Object.assign(phRange,{type:"range",min:-100,max:100,step:1});
  phRange.oninput=()=>{phOut.textContent=phRange.value;updateCrop({perspH:+phRange.value/100});};
  phRange.onchange=()=>commitHistory();
  phRange.ondblclick=phLabel.ondblclick=e=>{e.preventDefault();updateCrop({perspH:0},true);};
  phWrap.append(phLabel,phOut,phRange);
  const autoRow=div(cropGroup,"dr-tabs");
  button(autoRow,"自动校正",()=>{
    if(!photo)return;
    const useUnc=Develop.hasUnclipped(photo);
    const res=ore.autoLevelAngle(Develop.prepare(photo,useUnc).packed);
    if(!res?.ok)return notice(res?.reason||"未检测到明显的水平或垂直参考线。");
    updateCrop({angle:res.angle},true);
    notice("已自动水平校正（"+res.angle.toFixed(1)+"°）。");
  },"自动检测地平线或建筑竖线并拉直");
  const rotRow=div(cropGroup,"dr-tabs");
  button(rotRow,"↺ 左旋90°",()=>{const c=readCrop(),r=c.rect;updateCrop({orient:(c.orient+3)&3,rect:[r[1],1-r[2],r[3],1-r[0]]},true);});
  button(rotRow,"↻ 右旋90°",()=>{const c=readCrop(),r=c.rect;updateCrop({orient:(c.orient+1)&3,rect:[1-r[3],r[0],1-r[1],r[2]]},true);});
  const flipRow=div(cropGroup,"dr-tabs");
  button(flipRow,"⇄ 水平翻转",()=>{const c=readCrop(),r=c.rect;updateCrop({flipH:!c.flipH,rect:[1-r[2],r[1],1-r[0],r[3]]},true);});
  button(flipRow,"⇅ 垂直翻转",()=>{const c=readCrop(),r=c.rect;updateCrop({flipV:!c.flipV,rect:[r[0],1-r[3],r[2],1-r[1]]},true);});
  const cropFoot=div(cropGroup,"dr-tabs");
  const autoTrimBtn=button(cropFoot,"自动裁去片边",()=>{
    const roi=read().real?.roi;
    if(!roi)return notice("请先在真实胶片模式执行自动反相以检测有效画面区域。");
    updateCrop({rect:roi.slice(),aspect:"free"},true);
    notice("已按检测到的底片有效成像区域自动裁切。");
  });
  button(cropFoot,"重置裁切",()=>{change({labCrop:null});commitHistory();});
  function cropControls(s){
    const active=ore.hasLabCrop(s.labCrop);
    cropIcon.classList.toggle("has-crop",active);
    cropIcon.title=active?"裁切与旋转 (C) · 已修改":"裁切与旋转 (C)";
    const c=readCrop();
    aspectSel.value=c.aspect||"free";
    angRange.value=c.angle||0;
    angOut.textContent=Number(c.angle||0).toFixed(1)+"°";
    pvRange.value=Math.round((c.perspV||0)*100);
    pvOut.textContent=pvRange.value;
    phRange.value=Math.round((c.perspH||0)*100);
    phOut.textContent=phRange.value;
    autoTrimBtn.hidden=!s.real?.roi;
  }
  function hitCropHandle(e){
    if(!cropOpen||!area)return null;
    const p=area.rects[0],c=cropDraft||readCrop(),[x0,y0,x1,y1]=c.rect;
    const mx=e.offsetX-p.x,my=e.offsetY-p.y,lx=x0*p.w,ty=y0*p.h,rx=x1*p.w,by=y1*p.h,tol=14;
    if(Math.hypot(mx-lx,my-ty)<tol)return "tl";
    if(Math.hypot(mx-rx,my-ty)<tol)return "tr";
    if(Math.hypot(mx-lx,my-by)<tol)return "bl";
    if(Math.hypot(mx-rx,my-by)<tol)return "br";
    if(Math.abs(my-ty)<tol&&mx>lx&&mx<rx)return "t";
    if(Math.abs(my-by)<tol&&mx>lx&&mx<rx)return "b";
    if(Math.abs(mx-lx)<tol&&my>ty&&my<by)return "l";
    if(Math.abs(mx-rx)<tol&&my>ty&&my<by)return "r";
    if(mx>lx&&mx<rx&&my>ty&&my<by)return "move";
    return null;
  }
  function drawCropOverlay(){
    if(!cropOpen||!area||compare)return;
    const p=area.rects[0],c=cropDraft||readCrop(),[x0,y0,x1,y1]=c.rect;
    const lx=x0*p.w,ty=y0*p.h,cw=(x1-x0)*p.w,ch=(y1-y0)*p.h;
    ctx.save();ctx.translate(p.x,p.y);
    ctx.fillStyle="rgba(0,0,0,0.58)";
    ctx.fillRect(0,0,p.w,ty);ctx.fillRect(0,ty+ch,p.w,p.h-ty-ch);
    ctx.fillRect(0,ty,lx,ch);ctx.fillRect(lx+cw,ty,p.w-lx-cw,ch);
    // Rule-of-thirds grid
    ctx.strokeStyle="rgba(255,255,255,0.42)";ctx.lineWidth=1;
    ctx.beginPath();
    for(let i=1;i<=2;i++){
      ctx.moveTo(lx+cw*i/3,ty);ctx.lineTo(lx+cw*i/3,ty+ch);
      ctx.moveTo(lx,ty+ch*i/3);ctx.lineTo(lx+cw,ty+ch*i/3);
    }
    ctx.stroke();
    // Outer frame
    ctx.strokeStyle="#fff";ctx.lineWidth=1.5;ctx.strokeRect(lx,ty,cw,ch);
    // Thick L-shaped ACR corner handles
    const L=Math.min(18,cw/4,ch/4);
    ctx.lineWidth=3;ctx.beginPath();
    ctx.moveTo(lx,ty+L);ctx.lineTo(lx,ty);ctx.lineTo(lx+L,ty);
    ctx.moveTo(lx+cw-L,ty);ctx.lineTo(lx+cw,ty);ctx.lineTo(lx+cw,ty+L);
    ctx.moveTo(lx,ty+ch-L);ctx.lineTo(lx,ty+ch);ctx.lineTo(lx+L,ty+ch);
    ctx.moveTo(lx+cw-L,ty+ch);ctx.lineTo(lx+cw,ty+ch);ctx.lineTo(lx+cw,ty+ch-L);
    ctx.stroke();
    ctx.restore();
  }
  const local=group("local","蒙版");
  const maskPanel=$("dr-masks"),maskIcon=document.querySelector('[data-group="local"]');
  maskPanel.append(groups.local.section);
  const done=button(groups.local.title.parentElement,"完成",()=>openMasks(false),"完成蒙版编辑");
  groups.local.title.onclick=()=>openMasks(false);
  groups.local.title.title="返回调色设置";
  function openMasks(on){
    if(on&&(!photo||loadingPhoto))return;
    if(on&&cropOpen)openCrop(false);
    if(on&&scanTool)endScanTool();
    if(!on&&painting)arm(false);
    panel.hidden=on||cropOpen;maskPanel.hidden=!on;
    expand("local",on);
    if(!on&&maskPanel.contains(document.activeElement))maskIcon.focus({preventScroll:true});
    queuePreview();
  }
  groups.local.keys.push("labMasks");
  let selected=0,draft=null,painting=false,brushErase=false,showMaskOverlay=true,maskDrag=null;
  const current=()=>read().labMasks[selected];
  const kinds={brush:"画笔",linear:"线性渐变",radial:"径向渐变"};
  const maskDefaults={size:.09,feather:.5,flow:1,ev:0,contrast:0,highlights:0,shadows:0,temp:0,tint:0,sat:0,warm:0};
  const makeMask=type=>({type,enabled:true,invert:false,placed:false,...maskDefaults,paths:[],line:[.5,.25,.5,.75],radial:{cx:.5,cy:.5,rx:.22,ry:.16,angle:0}});
  const addRow=div(local,"dr-tabs");
  function arm(on){
    if(on&&compare)mode("");
    painting=!!(on&&current());draft=null;maskDrag=null;
    if(painting)setTool("mask");
    else if(tool==="mask")setTool("hand");
    paintBtn.setAttribute("aria-pressed",painting);
    queuePreview();
  }
  for(const [type,title] of Object.entries(kinds)){
    button(addRow,"＋"+title,()=>{
      selected=read().labMasks.length;
      change({labMasks:[...read().labMasks,makeMask(type)]});
      arm(true);
    }).dataset.mask=type;
  }
  hint(local,"拖动中心点移动，拖动边缘手柄缩放/旋转。按 O 切换红色蒙版叠加。");
  const box=div(local,"mask-box");
  const list=selectIn(box,"dr-mask-list",[],i=>{selected=i;arm(true);controls();});
  const actions=div(box,"dr-tabs");
  const paintBtn=button(actions,"编辑",()=>arm(!painting),"开启/关闭画布手柄与绘制");
  const eraseBtn=button(actions,"橡皮擦",()=>{brushErase=!brushErase;eraseBtn.setAttribute("aria-pressed",brushErase);},"切换画笔添加/擦除");
  const overlayBtn=button(actions,"叠加(O)",()=>{showMaskOverlay=!showMaskOverlay;overlayBtn.setAttribute("aria-pressed",showMaskOverlay);queuePreview();},"显示/隐藏红色蒙版叠加 (快捷键 O)");
  overlayBtn.setAttribute("aria-pressed",showMaskOverlay);
  function updateMask(patch){
    const labMasks=read().labMasks.slice();
    labMasks[selected]={...current(),...patch};
    change({labMasks});
  }
  const actions2=div(box,"dr-tabs");
  const invert=button(actions2,"反选",()=>updateMask({invert:!current().invert}));
  const visible=button(actions2,"启用",()=>updateMask({enabled:!current().enabled}));
  button(actions2,"重置参数",()=>updateMask({ev:0,contrast:0,highlights:0,shadows:0,temp:0,tint:0,sat:0,warm:0}));
  button(actions2,"删除",()=>{
    const labMasks=read().labMasks.filter((_,i)=>i!==selected);
    arm(false);selected=0;change({labMasks});
  });
  const localSliders=[];
  const maskSliderDefs=[
    ["size","笔刷直径",.01,.6,.01,"brush"],
    ["feather","羽化",0,1,.01,"brush,radial"],
    ["flow","流量",.05,1,.01,"brush"],
    ["ev","曝光",-4,4,.05,"all"],
    ["contrast","对比度",-1,1,.01,"all"],
    ["highlights","高光",-1,1,.01,"all"],
    ["shadows","阴影",-1,1,.01,"all"],
    ["temp","色温",-1,1,.01,"all"],
    ["tint","色调",-1,1,.01,"all"],
    ["sat","饱和度",-1,1,.01,"all"]
  ];
  for(const [key,title,min,max,step,scope] of maskSliderDefs){
    const wrap=div(box,"dr-field"),label=document.createElement("label"),out=document.createElement("output"),n=document.createElement("input");
    label.textContent=title;label.htmlFor=n.id="dr-mask-"+key;
    Object.assign(n,{type:"range",min,max,step});
    n.oninput=()=>{const patch={[key]:+n.value};if(key==="temp")patch.warm=0;updateMask(patch);};
    n.onchange=()=>commitHistory();
    const resetVal=()=>{updateMask({[key]:maskDefaults[key]});commitHistory();};
    n.ondblclick=resetVal;label.ondblclick=e=>{e.preventDefault();resetVal();};
    wrap.append(label,out,n);
    localSliders.push(()=>{
      const m=current();
      wrap.hidden=scope!=="all"&&!scope.split(",").includes(m.type);
      const val=key==="temp"?(m.temp??m.warm??0):(m[key]??maskDefaults[key]);
      out.textContent=Number(val).toFixed(2);n.value=val;
    });
  }
  function maskControls(s){
    const count=s.labMasks.length;
    groups.local.title.textContent=count?"蒙版 · "+count:"蒙版";
    maskIcon.classList.toggle("has-masks",count>0);
    maskIcon.title=count?"蒙版 (M) · "+count+" 个":"蒙版 (M)";
    look.value=s.look;paper.value=s.paper;
    selected=Math.min(selected,Math.max(0,s.labMasks.length-1));
    box.hidden=!current();
    if(!current()){if(painting)arm(false);return;}
    list.replaceChildren(...s.labMasks.map((m,i)=>new Option((i+1)+" · "+kinds[m.type]+(m.enabled?"":"（已关闭）"),i)));
    list.value=selected;
    eraseBtn.hidden=current().type!=="brush";
    eraseBtn.setAttribute("aria-pressed",brushErase);
    overlayBtn.setAttribute("aria-pressed",showMaskOverlay);
    invert.setAttribute("aria-pressed",current().invert);
    visible.setAttribute("aria-pressed",current().enabled);
    localSliders.forEach(fn=>fn());
  }
  function coords(e){
    const p=area.rects[0];
    return [(e.offsetX-p.x)/p.w,(e.offsetY-p.y)/p.h];
  }
  function getRadial(m){
    if(m.radial)return {...m.radial};
    const [a,b,c,d]=m.line||[.5,.5,.7,.5];
    const r=Math.max(.03,Math.hypot(c-a,d-b));
    return {cx:a,cy:b,rx:r,ry:r,angle:0};
  }
  function drawPin(x,y,fill="#fff",r=5){
    ctx.save();ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fillStyle=fill;ctx.fill();ctx.lineWidth=1.5;ctx.strokeStyle="#111";ctx.stroke();ctx.restore();
  }
  function drawMask(){
    if(!painting||!current()||compare)return;
    const p=area.rects[0],m=draft||current();
    ctx.save();ctx.translate(p.x,p.y);ctx.beginPath();ctx.rect(0,0,p.w,p.h);ctx.clip();
    const showRed=showMaskOverlay||!!maskDrag;
    if(m.type==="brush"){
      if(showRed&&m.paths?.length){
        const ov=document.createElement("canvas");ov.width=Math.max(1,Math.round(p.w));ov.height=Math.max(1,Math.round(p.h));
        const oc=ov.getContext("2d");
        ore.drawBrush(oc,m,ov.width,ov.height,"rgba(255,48,48,1)");
        if(m.invert){oc.globalCompositeOperation="source-out";oc.fillStyle="rgba(255,48,48,1)";oc.fillRect(0,0,ov.width,ov.height);}
        ctx.globalAlpha=.36;ctx.drawImage(ov,0,0,p.w,p.h);ctx.globalAlpha=1;
      }
    }else if(m.placed&&m.type==="linear"){
      const [a,b,c,d]=m.line;
      const ax=a*p.w,ay=b*p.h,bx=c*p.w,by=d*p.h,mx=(ax+bx)/2,my=(ay+by)/2;
      if(showRed){
        const g=ctx.createLinearGradient(ax,ay,bx,by);
        g.addColorStop(0,m.invert?"rgba(255,48,48,0.34)":"rgba(255,48,48,0)");
        g.addColorStop(1,m.invert?"rgba(255,48,48,0)":"rgba(255,48,48,0.34)");
        ctx.fillStyle=g;ctx.fillRect(0,0,p.w,p.h);
      }
      const ang=Math.atan2(by-ay,bx-ax)+Math.PI/2,span=Math.hypot(p.w,p.h);
      const px=Math.cos(ang)*span,py=Math.sin(ang)*span;
      ctx.strokeStyle="rgba(255,255,255,0.9)";ctx.shadowColor="black";ctx.shadowBlur=3;ctx.lineWidth=1.25;
      ctx.setLineDash([5,4]);
      for(const [lx,ly] of [[ax,ay],[bx,by]]){ctx.beginPath();ctx.moveTo(lx-px,ly-py);ctx.lineTo(lx+px,ly+py);ctx.stroke();}
      ctx.setLineDash([]);ctx.beginPath();ctx.moveTo(mx-px,my-py);ctx.lineTo(mx+px,my+py);ctx.stroke();
      ctx.beginPath();ctx.moveTo(ax,ay);ctx.lineTo(bx,by);ctx.stroke();
      drawPin(ax,ay,"#fff",4.5);drawPin(bx,by,"#fff",4.5);drawPin(mx,my,"#ff4a4a",6);
    }else if(m.placed&&m.type==="radial"){
      const r=getRadial(m),cx=r.cx*p.w,cy=r.cy*p.h,rx=Math.max(4,r.rx*p.w),ry=Math.max(4,r.ry*p.h),ang=r.angle||0;
      const f=Math.max(.02,Math.min(1,m.feather??.5)),inScale=Math.max(0,1-f);
      if(showRed){
        ctx.save();ctx.translate(cx,cy);ctx.rotate(ang);ctx.scale(rx,ry);
        const g=ctx.createRadialGradient(0,0,inScale,0,0,1);
        g.addColorStop(0,m.invert?"rgba(255,48,48,0)":"rgba(255,48,48,0.36)");
        g.addColorStop(1,m.invert?"rgba(255,48,48,0.36)":"rgba(255,48,48,0)");
        ctx.fillStyle=g;
        if(m.invert){ctx.restore();ctx.save();ctx.fillStyle="rgba(255,48,48,0.34)";ctx.fillRect(0,0,p.w,p.h);ctx.translate(cx,cy);ctx.rotate(ang);ctx.scale(rx,ry);ctx.globalCompositeOperation="destination-out";const g2=ctx.createRadialGradient(0,0,inScale,0,0,1);g2.addColorStop(0,"rgba(0,0,0,1)");g2.addColorStop(1,"rgba(0,0,0,0)");ctx.fillStyle=g2;ctx.beginPath();ctx.arc(0,0,1,0,Math.PI*2);ctx.fill();}
        else{ctx.beginPath();ctx.arc(0,0,1,0,Math.PI*2);ctx.fill();}
        ctx.restore();
      }
      ctx.save();ctx.translate(cx,cy);ctx.rotate(ang);
      ctx.strokeStyle="rgba(255,255,255,0.95)";ctx.shadowColor="black";ctx.shadowBlur=3;ctx.lineWidth=1.5;
      ctx.beginPath();ctx.ellipse(0,0,rx,ry,0,0,Math.PI*2);ctx.stroke();
      if(inScale>.02){ctx.setLineDash([4,4]);ctx.beginPath();ctx.ellipse(0,0,rx*inScale,ry*inScale,0,0,Math.PI*2);ctx.stroke();ctx.setLineDash([]);}
      // Rotation stem above top handle
      ctx.beginPath();ctx.moveTo(0,-ry);ctx.lineTo(0,-ry-20);ctx.stroke();
      drawPin(0,0,"#ff4a4a",6);
      drawPin(rx,0,"#fff",4.5);drawPin(-rx,0,"#fff",4.5);
      drawPin(0,ry,"#fff",4.5);drawPin(0,-ry,"#fff",4.5);
      drawPin(0,-ry-20,"#ffd24a",4.5);
      ctx.restore();
    }
    ctx.restore();
  }
  function hitMaskHandle(e,m){
    if(!m?.placed||!area)return null;
    const p=area.rects[0],mx=e.offsetX-p.x,my=e.offsetY-p.y,tol=14;
    if(m.type==="linear"){
      const [a,b,c,d]=m.line,ax=a*p.w,ay=b*p.h,bx=c*p.w,by=d*p.h;
      if(Math.hypot(mx-(ax+bx)/2,my-(ay+by)/2)<tol)return "lin-center";
      if(Math.hypot(mx-ax,my-ay)<tol)return "lin-a";
      if(Math.hypot(mx-bx,my-by)<tol)return "lin-b";
    }else if(m.type==="radial"){
      const r=getRadial(m),cx=r.cx*p.w,cy=r.cy*p.h,rx=Math.max(4,r.rx*p.w),ry=Math.max(4,r.ry*p.h),ang=r.angle||0;
      const ux=mx-cx,uy=my-cy,ca=Math.cos(-ang),sa=Math.sin(-ang);
      const lx=ux*ca-uy*sa,ly=ux*sa+uy*ca;
      if(Math.hypot(lx,ly)<tol)return "rad-center";
      if(Math.hypot(lx,ly+ry+20)<tol)return "rad-rot";
      if(Math.hypot(lx-rx,ly)<tol||Math.hypot(lx+rx,ly)<tol)return "rad-rx";
      if(Math.hypot(lx,ly-ry)<tol||Math.hypot(lx,ly+ry)<tol)return "rad-ry";
    }
    return null;
  }
  screen.addEventListener("pointerup",()=>{
    if(cropDraft){
      const next=cropDraft;cropDraft=null;cropDrag=null;
      updateCrop(next,true);queuePreview();return;
    }
    if(!draft)return;
    const m=draft;draft=null;maskDrag=null;
    const valid=m.type==="brush"||(m.type==="linear"&&Math.hypot(m.line[0]-m.line[2],m.line[1]-m.line[3])>.004)||(m.type==="radial"&&m.radial&&m.radial.rx>.005&&m.radial.ry>.005);
    if(valid){updateMask(m);commitHistory();}
    queuePreview();
  });
  screen.onpointercancel=()=>{draft=null;maskDrag=null;queuePreview();};
  const recipes=group("recipes","暗房预设");
  groups.recipes.reset.hidden=true;
  const storageKey="film-rebate.darkroom.presets.v1";
  let saved=[];
  try{saved=JSON.parse(localStorage.getItem(storageKey)||"[]").map(validate);}catch{saved=[];}
  const picker=selectIn(recipes,"dr-recipes",[],i=>{nameField.value=saved[i].name;});
  const nameField=document.createElement("input");
  nameField.id="dr-recipe-name";nameField.placeholder="输入新预设名称";nameField.maxLength=60;recipes.append(nameField);
  function validate(record){
    const check=ok=>{if(!ok)throw Error("无效的暗房预设");};
    check(record.kind==="film-rebate-darkroom-v1"&&typeof record.name==="string"&&record.name.trim()&&record.name.length<=60);
    const s=record.settings={...zero,...record.settings};check(!s.real&&(!s.stockId||FilmData.some(p=>p.id===s.stockId)));
    check(Array.isArray(s.masks)&&!s.masks.length);
    const finite=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max;
    for(const k of Object.keys(s))check(Object.hasOwn(zero,k));
    for(const k of Object.keys(zero))if(typeof zero[k]==="number")check(finite(s[k],-360,360));
    for(const {range,key,scale} of fields)check(finite(s[key]*scale,+range.min-.001,+range.max+.001));
    check(Number.isInteger(s.look)&&ore.looks[s.look]&&[0,1,2].includes(s.paper));
    for(const k of ["master","r","g","b"]){
      const pts=s.curve[k];
      check(Array.isArray(pts)&&pts.length>=2&&pts.length<=256&&pts.every((p,i)=>Array.isArray(p)&&p.length===2&&p.every(x=>finite(x,0,1))&&(!i||p[0]>pts[i-1][0])));
    }
    check(Array.isArray(s.labMasks));
    for(const m of s.labMasks){
      check(typeof m.type==="string"&&Object.hasOwn(kinds,m.type)&&finite(m.size,.01,.6)&&finite(m.ev,-4,4)&&finite(m.sat,-1,1)&&finite(m.warm??0,-1,1));
      check(Array.isArray(m.line)&&m.line.length===4&&m.line.every(x=>finite(x,0,1)));
      check(Array.isArray(m.paths)&&m.paths.every(path=>{
        const pts=Array.isArray(path)?path:path?.pts;
        return Array.isArray(pts)&&pts.length&&pts.every(p=>Array.isArray(p)&&p.length===2&&p.every(x=>finite(x,0,1)));
      }));
    }
    return record;
  }
  function refreshSaved(i=0){
    picker.replaceChildren(...saved.map((item,j)=>new Option(item.name,j)));
    if(!saved.length)picker.add(new Option("尚无暗房预设",""));
    picker.selectedIndex=i;picker.disabled=!saved.length;
    nameField.value="";
  }
  function storeSaved(next,i){
    try{localStorage.setItem(storageKey,JSON.stringify(next));}
    catch{notice("本机预设存储空间不足，未保存。");return;}
    saved=next;refreshSaved(i);notice("暗房预设已更新");
  }
  function insert(record){
    const next=saved.filter(item=>item.name!==record.name);
    storeSaved([...next,record],next.length);
  }
  const buttons=div(recipes,"dr-tabs");
  button(buttons,"保存当前",()=>{
    const name=nameField.value.trim();
    if(!name)return notice("请先输入预设名称");
    if(saved.some(x=>x.name===name)&&!confirm("覆盖同名暗房预设？"))return;
    insert({kind:"film-rebate-darkroom-v1",name,settings:{...read(),real:null}});
  });
  button(buttons,"应用",()=>{if(saved[picker.value]){arm(false);change({...saved[picker.value].settings,real:read().real});commitHistory();}});
  button(buttons,"删除",()=>{if(saved[picker.value]&&confirm("删除所选暗房预设？"))storeSaved(saved.filter((_,i)=>i!==+picker.value),0);});
  const io=div(recipes,"dr-tabs"),file=document.createElement("input");
  file.type="file";file.accept=".json";file.hidden=true;file.id="dr-import-settings";recipes.append(file);
  button(io,"导入 JSON",()=>file.click());
  button(io,"导出 JSON",()=>{
    const item=saved[picker.value];
    if(item)download(new Blob([JSON.stringify(item)],{type:"application/json"}),"银室-暗房预设.json");
    else notice("请先保存预设");
  });
  file.onchange=async()=>{
    const f=file.files[0];file.value="";if(!f)return;
    try{
      if(f.size>5242880)throw Error();
      const record=validate(JSON.parse(await f.text()));
      if(!saved.some(x=>x.name===record.name)||confirm("覆盖同名暗房预设？"))insert(record);
    }catch{notice("请使用银室导出的暗房预设 JSON（最多 5 MiB）。");}
  };
  hint(recipes,"保存全部暗房调色及蒙版，不修改胶片边框预设。");
  refreshSaved();
  // Silverroom · the active grade remains the single render/export entry.
  const modeRow=div($("dr-groups").parentElement,"dr-tabs sr-mode");
  panel.before(modeRow);
  const digital=button(modeRow,"数码仿胶片",()=>setScan(false)),analog=button(modeRow,"真实胶片",()=>setScan(true));
  const factoryScan=(kind="positive")=>({kind,preset:"auto",base:null,dBlack:null,dWhite:null,black:0,white:kind==="positive"?1:1.8,whiteRef:kind==="positive"?1:1.8,gamma:2,shoulderStart:.78,red:0,blue:0,shadowR:0,shadowB:0,highR:0,highB:0,gain:0,spots:[]});
  const presetKeys=["auto","c41","fuji","ecn2","neutral"];
  function warmUnclipped(){
    if(!photo||!Develop.needsUnclipped(photo))return;
    const targetPhoto=photo;
    Develop.ensureUnclipped(targetPhoto).then(ok=>{
      if(ok&&photo===targetPhoto&&read().real&&read().real.kind!=="positive")queuePreview();
    }).catch(()=>{});
  }
  function assignMode(entry,enabled){
    if(!!entry.develop?.real===enabled)return;
    const next=entry.alternate;entry.alternate=entry.develop;
    entry.develop=next||(enabled?{...zero,real:factoryScan()}:undefined);
  }
  function setScan(on){
    if(!activePhoto||loadingPhoto)return;
    openMasks(false);
    arm(false);endScanTool();assignMode(activePhoto,on);controls(true);
    if(on)expand("scan",true);
    panel.scrollTop=0;updatePhotoQueue();commitHistory();persistSession();queuePreview();
  }
  const scanPanel=group("scan","底片冲印",true);
  panel.prepend(groups.scan.section);
  groups.scan.reset.onclick=()=>change({real:factoryScan()});
  const scanType=selectIn(scanPanel,"sr-type",["正片 / 已反相扫描","彩色负片","黑白负片"],v=>{
    endScanTool();const k=["positive","color","mono"][v];change({real:factoryScan(k)});if(k!=="positive")warmUnclipped();
  });
  const negative=div(scanPanel,"sr-neg");
  const scanPreset=selectIn(negative,"sr-preset",["乳剂先验 · 自动检测","标准 C-41（Gold / Portra）","富士 C-41（Superia / 400H）","ECN-2 电影负片（Vision3）","已中和白平衡底片"],v=>{
    const r=read().real;if(!r)return;
    const preset=presetKeys[v]||"auto";
    change({real:{...r,preset}});
    if(r.base)calibrate(null,{preset});
  });
  const scanRow=div(negative,"dr-tabs");
  button(scanRow,"自动反相",async()=>{
    if(photo&&Develop.needsUnclipped(photo)){
      message.textContent="正在无截断解码 16 位 RAW 底片…";
      try{await Develop.ensureUnclipped(photo);}catch{}
    }
    calibrate();
  });
  const sampler=button(scanRow,"框选片基",()=>beginScanTool("base"));
  const grayBtn=button(scanRow,"点选灰点",()=>beginScanTool("gray"),"点击画面中的中性灰或白色区域一键校色");
  const message=div(negative,"lab-hint");
  const scanFields=[];
  function srField(parent,key,label,min,max,step,fn){
    const wrap=div(parent,"dr-field"),l=document.createElement("label"),out=document.createElement("output"),n=document.createElement("input");
    l.textContent=label;l.htmlFor=n.id="sr-"+key;
    Object.assign(n,{type:"range",min,max,step});n.oninput=()=>{out.value=n.value;fn(+n.value)};
    n.onchange=()=>commitHistory();wrap.append(l,out,n);
    return v=>{out.value=Number(v).toFixed(2);n.value=v;};
  }
  for(const [key,title,min,max] of [["black","黑点",-.2,.45],["white","白点 / 最大密度",.3,3.5],["gain","冲印曝光",-3,3],["red","中间调 红/青",-1,1],["blue","中间调 蓝/黄",-1,1],["shadowR","阴影 红/青",-1,1],["shadowB","阴影 蓝/黄",-1,1],["highR","高光 红/青",-1,1],["highB","高光 蓝/黄",-1,1]]){
    const render=srField(scanPanel,key,title,min,max,.01,v=>change({real:{...read().real,[key]:v}}));
    scanFields.push(r=>render(r[key]??0));
  }
  const repairRow=div(scanPanel,"dr-tabs"),repair=button(repairRow,"取样修复",()=>beginScanTool("repair"));
  button(repairRow,"撤销一处",()=>{const r=read().real;change({real:{...r,spots:r.spots.slice(0,-1)}})});
  let spotSize=.018,scanTool="",startPoint,boxEnd;
  srField(scanPanel,"size","修复半径 %",.2,8,.1,v=>spotSize=v/100)(1.8);
  const repairHint=div(scanPanel,"lab-hint");
  function endScanTool(){
    scanTool="";startPoint=boxEnd=null;
    sampler.setAttribute("aria-pressed",false);grayBtn.setAttribute("aria-pressed",false);repair.setAttribute("aria-pressed",false);
    if(tool==="scan")setTool("hand");
    repairHint.textContent="先点干净区域，再点灰尘或划痕。Esc 退出。";queuePreview();
  }
  function beginScanTool(k){
    if(scanTool===k)return endScanTool();
    arm(false);endScanTool();if(compare)mode("");
    scanTool=k;setTool("scan");screen.style.cursor="crosshair";
    (k==="base"?sampler:k==="gray"?grayBtn:repair).setAttribute("aria-pressed",true);
    repairHint.textContent=k==="base"?"在原图上拖框选择未曝光、无齿孔的片基。":k==="gray"?"点击画面中性灰或白色区域校色，可连续点击对比，再点按钮或按 Esc 退出。":"点选干净区域作为来源。";
  }
  function calibrate(rect,opts={}){
    const r=read().real;
    if(!r||r.kind==="positive")throw Error("请先选择负片类型");
    const useUnclipped=Develop.hasUnclipped(photo);
    const preset=opts.preset||r.preset||"auto";
    const res=ore.calibrateNegative(Develop.prepare(photo,useUnclipped).packed,r.kind,rect||null,{preset,unclippedRaw:useUnclipped});
    if(!res?.ok){
      const msg=res?.reason||"未找到可靠片基，请在未曝光边缘重新框选。";
      message.textContent="自动识别失败："+msg;
      notice(msg);
      return false;
    }
    const {ok,...cal}=res;
    change({real:{...r,...cal,spots:r.spots||[]}});
    if(cal.confidence==="estimated")notice("未检测到片边，已按画面最薄处估算片基，建议用“点选灰点”或微调。");
    else if(cal.confidence==="clipped")notice("已自动反相（红通道片基过曝，已启用通道补偿）。");
    endScanTool();commitHistory();return true;
  }
  function pickGray(nx,ny){
    const r=read().real;
    if(!r||!r.base||r.kind!=="color"){notice("请先执行彩负反相，再点选画面中性灰。");return false;}
    const useUnclipped=Develop.hasUnclipped(photo);
    const res=ore.neutralizeGray(Develop.prepare(photo,useUnclipped).packed,r,nx,ny);
    if(!res?.ok){notice(res?.reason||"灰点取样失败");return false;}
    change({real:{...r,red:res.red,blue:res.blue}});
    commitHistory();notice("已按所选灰点校准，可继续点选其他位置，按 Esc 退出。");return true;
  }
  screen.addEventListener("pointerdown",e=>{
    if(!scanTool||!area)return;
    const point=coords(e);if(point.some(x=>x<0||x>1))return;
    if(scanTool==="base"){startPoint=boxEnd=point;screen.setPointerCapture(e.pointerId);}
    else if(scanTool==="gray"){pickGray(point[0],point[1]);return;}
    else if(!startPoint){startPoint=point;repairHint.textContent="点选要覆盖的灰尘或划痕。";}
    else{
      const r=read().real;
      change({real:{...r,spots:[...r.spots,[...startPoint,...point,spotSize]]}});
      startPoint=null;repairHint.textContent="已修复。再次点选来源或按 Esc 退出。";commitHistory();
    }
    queuePreview();
  });
  screen.addEventListener("pointermove",e=>{
    if(scanTool==="base"&&startPoint){boxEnd=coords(e).map(x=>clamp(x,0,1));queuePreview();}
  });
  screen.addEventListener("pointerup",async()=>{
    if(scanTool==="base"&&startPoint){
      const [x,y]=startPoint,[a,b]=boxEnd;
      startPoint=boxEnd=null;
      if(photo&&Develop.needsUnclipped(photo)){
        message.textContent="正在无截断解码 16 位 RAW 底片…";
        try{await Develop.ensureUnclipped(photo);}catch{}
      }
      calibrate([Math.min(x,a),Math.min(y,b),Math.max(x,a),Math.max(y,b)]);
    }
  });
  function scanOverlay(){
    if(!scanTool||!startPoint)return;
    const {x,y,w,h}=area.rects[0],a=x+startPoint[0]*w,b=y+startPoint[1]*h;
    ctx.save();ctx.strokeStyle="white";ctx.setLineDash([4,3]);ctx.shadowBlur=3;ctx.shadowColor="black";
    if(boxEnd)ctx.strokeRect(a,b,x+boxEnd[0]*w-a,y+boxEnd[1]*h-b);
    else{ctx.beginPath();ctx.arc(a,b,spotSize*Math.min(w,h),0,7);ctx.stroke();}
    ctx.restore();
  }
  const archive=group("archive","胶卷档案");
  groups.archive.reset.hidden=true;
  const archiveInputs={};
  for(const [key,label] of Object.entries({camera:"相机",stock:"胶卷型号",iso:"ISO",date:"拍摄日期",process:"显影 / 冲洗信息",frame:"实际帧号"})){
    const input=document.createElement("input");input.className="sr-input";input.placeholder=label;input.id="sr-meta-"+key;
    input.setAttribute("aria-label",label);input.maxLength=100;
    input.oninput=()=>{activePhoto.archive={...activePhoto.archive,[key]:input.value};persistSession()};
    archive.append(input);archiveInputs[key]=input;
  }
  const share=button(scanPanel,"同步冲印校准至勾选的同卷照片",()=>shareRoll(targets()));
  function shareRoll(items){
    const r=read().real;if(!r||!items.length)return;
    for(const item of items){
      assignMode(item,true);
      item.develop={...item.develop,real:{...r,spots:item.develop.real.spots}};
    }
    updatePhotoQueue();commitHistory();persistSession();notice("已同步校准，保留每格调色与修复。");
  }
  const library=div(filmPanel,"sr-library");filmPanel.prepend(library);
  const catRow=div(library,"dr-tabs"),stockGroups=["彩色负片","反转片","电影负片","黑白"];
  let category=0,thumbTimer,thumbToken=0,lastThumb,thumbCache;
  const cats=stockGroups.map((name,i)=>button(catRow,name,()=>{category=i;refreshStocks(true)}));
  const choice=div(library,"sr-choice");
  const off=button(choice,"关闭",()=>change({stockId:"",look:0}));
  off.id="sr-off";
  const full=div(choice,"sr-current");
  const grid=div(library,"sr-grid");
  const old=look.previousElementSibling;old.textContent="旧版色调 · 兼容 v3.1";
  const credits=div(filmPanel,"lab-hint");
  credits.textContent="曲线近似 · Andrea Volpato / SpektraLab · CC BY-SA 4.0 · 银室改编，详见帮助";
  groups.emulsion.keys.push("stockId");
  function refreshStocks(force=false){
    const s=read(),id=s.stockId,f=FilmData.find(p=>p.id===id);
    if(!force&&f&&full.dataset.id!==id)category=f.group;
    full.dataset.id=id;
    full.textContent=f?.name||ore.looks[s.look][0];
    off.setAttribute("aria-pressed",!id&&!s.look);
    cats.forEach((b,i)=>b.setAttribute("aria-pressed",i===category));
    if(grid.dataset.category!==String(category)){
      grid.dataset.category=category;grid.replaceChildren();grid.scrollTop=0;
      for(const p of FilmData.filter(p=>p.group===category)){
        const b=button(grid,p.name,()=>{change({stockId:p.id,look:0});commitHistory();});
        b.dataset.stock=p.id;
        const canvas=document.createElement("canvas");canvas.width=120;canvas.height=72;b.prepend(canvas);
      }
    }
    for(const b of grid.children)b.setAttribute("aria-pressed",b.dataset.stock===id);
    if(!photo||s.real||groups.emulsion.body.hidden)return;
    const key=JSON.stringify([activePhoto.id,category,{...s,stockId:"",look:0}]);
    if(!force&&key===lastThumb)return;
    lastThumb=key;clearTimeout(thumbTimer);const token=++thumbToken;
    const src=photo;delete grid.dataset.ready;
    thumbTimer=setTimeout(async()=>{
      try{
        const base=await Develop.process(src,{...s,stockId:"",look:0,paper:0,grain:0},{edge:180});
        if(token!==thumbToken||src!==photo)return;
        const t=document.createElement("canvas");t.width=120;t.height=72;
        const c=t.getContext("2d"),ratio=Math.max(120/base.width,72/base.height);
        c.drawImage(base,(120-base.width*ratio)/2,(72-base.height*ratio)/2,base.width*ratio,base.height*ratio);
        const px=c.getImageData(0,0,120,72);
        for(const b of grid.children){
          const values=Uint16Array.from(px.data,v=>v*257);
          ore.printStock(values,120,72,0,{...s,profile:FilmData.find(p=>p.id===b.dataset.stock)});
          b.firstChild.getContext("2d").putImageData(new ImageData(Uint8ClampedArray.from(values,v=>v/257),120),0,0);
        }
        grid.dataset.ready=activePhoto.id;
      }catch{lastThumb=null;}
    },140);
  }
  function silverControls(s){
    const r=s.real;
    digital.setAttribute("aria-pressed",!r);analog.setAttribute("aria-pressed",!!r);
    groups.emulsion.section.hidden=!!r;
    groups.scan.section.hidden=groups.archive.section.hidden=!r;
    const icon=document.querySelector('[data-group="emulsion"]');
    icon.title=r?"底片冲印":"胶片模拟";icon.setAttribute("aria-label",icon.title);
    if(!r){refreshStocks();return;}
    scanType.value=["positive","color","mono"].indexOf(r.kind);
    negative.hidden=r.kind==="positive";
    scanPreset.hidden=r.kind!=="color";
    scanPreset.value=Math.max(0,presetKeys.indexOf(r.preset||"auto"));
    grayBtn.hidden=r.kind!=="color";grayBtn.disabled=!r.base;
    message.textContent=r.base?(r.statusText||(r.estimated?"红通道截断 · 估算校准，请检查偏色。RGB ":"片基 RGB · ")+r.base.map(x=>x.toFixed(3)).join(" / ")):"尚未反相，请自动取样或手动框选未曝光的片基。";
    scanFields.forEach(fn=>fn(r));share.disabled=!targets().length;
    for(const [key,input] of Object.entries(archiveInputs))if(document.activeElement!==input)input.value=activePhoto.archive?.[key]||"";
  }
  endScanTool();
  document.addEventListener("keydown",e=>{
    if(!projectId||!photo||loadingPhoto||editorView!=="develop"||e.isComposing||e.metaKey||e.shiftKey||e.defaultPrevented||document.querySelector("dialog[open]")||e.target.closest("input,select,textarea,[contenteditable=true]"))return;
    const k=e.key.toLowerCase();
    let action;
    if(e.ctrlKey&&!e.altKey){
      if(k==="0")action=()=>setZoom(0);
      if(k==="arrowleft"||k==="arrowright")action=()=>{const entry=importedPhotos[importedPhotos.indexOf(activePhoto)+(k==="arrowleft"?-1:1)];if(entry)selectPhoto([entry]);};
    }else if(e.altKey&&!e.ctrlKey&&k==="s")action=()=>$("dr-sync").click();
    else if(!e.ctrlKey&&!e.altKey){
      if(["i","h","z"].includes(k))action=()=>setTool(({i:"pick",h:"hand",z:"loupe"})[k]);
      if(k==="e")action=()=>{if(cropOpen)openCrop(false);if(!maskPanel.hidden)openMasks(false);};
      if(k==="c")action=()=>openCrop(!cropOpen);
      if(k==="enter"&&cropOpen)action=()=>openCrop(false);
      if(k==="o"&&!maskPanel.hidden)action=()=>{showMaskOverlay=!showMaskOverlay;overlayBtn.setAttribute("aria-pressed",showMaskOverlay);queuePreview();};
      if(["m","k","l","r"].includes(k))action=()=>{
        openMasks(true);
        if(k!=="m")addRow.querySelector('[data-mask="'+({k:"brush",l:"linear",r:"radial"})[k]+'"]').click();
      };
    }
    if(action){e.preventDefault();if(!e.repeat)action();}
  });
  function controls(force=false) {
    const s=read();silverControls(s);
    cropControls(s);
    maskControls(s);
    for(const {key,wrap,num,range,scale,step} of fields) {
      wrap.hidden=!!((wrap.dataset.band && wrap.dataset.band!==band)||(wrap.dataset.zone && wrap.dataset.zone!==zone));
      const val=(s[key]*scale).toFixed(step<1?2:0);
      if(force||document.activeElement!==num) num.value=val;
      range.value=val;
    }
    for(const g of Object.values(groups)) {
      const dirty=g.keys.some(k=>k==="curve"?!ore.isIdentityCurve(s.curve):k==="labMasks"?s.labMasks.length:s[k]!==zero[k]);
      g.section.classList.toggle("modified",dirty);g.reset.disabled=!dirty;
    }
    for(const update of tabs) update();
    $("dr-wb").value=s.temp||s.tint?"custom":"shot";
    $("dr-bw").setAttribute("aria-pressed",s.saturation===-1);
    drawCurve();drawWheel();
  }
  function drawCurve() {
    const c=graph.getContext("2d"),points=read().curve[channel],map=ore.curveMap(points);
    c.clearRect(0,0,512,512);
    c.strokeStyle="#666";c.lineWidth=1;c.beginPath();
    for(let i=1;i<4;i++){c.moveTo(i*128,0);c.lineTo(i*128,512);c.moveTo(0,i*128);c.lineTo(512,i*128);}
    c.moveTo(0,512);c.lineTo(512,0);c.stroke();
    c.strokeStyle=({master:"#eee",r:"#ff7878",g:"#84de96",b:"#76aaff"})[channel];c.lineWidth=3;
    c.beginPath();for(let x=0;x<=512;x++) c.lineTo(x,512-map(x/512)*512);c.stroke();
    points.forEach(([x,y],i)=>{c.beginPath();c.arc(x*512,512-y*512,8,0,Math.PI*2);c.fillStyle=i===curveIndex?"white":"#222";c.fill();c.stroke();});
    if(tool==="curve-tat"&&curveTatHover>=0&&curveTatHover<=1){
      const hy=map(curveTatHover);
      c.save();c.strokeStyle="#ffd24a";c.lineWidth=2;c.beginPath();c.arc(curveTatHover*512,512-hy*512,9,0,Math.PI*2);c.stroke();c.restore();
    }
    const p=points[curveIndex];
    $("dr-coordinates").textContent=p?p.map(n=>Math.round(n*255)).join(" → "):"输入 / 输出";
  }
  function replacePoints(points){change({curve:{...read().curve,[channel]:points}});}
  function xy(e) {
    const r=e.currentTarget.getBoundingClientRect();
    return [clamp((e.clientX-r.left)/r.width,0,1),clamp(1-(e.clientY-r.top)/r.height,0,1)];
  }
  function nearest(e) {
    const [x,y]=xy(e);
    return read().curve[channel].findIndex(([a,b])=>Math.hypot(a-x,b-y)<.042);
  }
  graph.onpointerdown=e=>{
    if(e.button!==0)return;
    graph.focus();graph.setPointerCapture(e.pointerId);
    const points=read().curve[channel].slice(),p=xy(e);
    curveIndex=nearest(e);
    if(curveIndex<0){
      curveIndex=points.findIndex(([x])=>x>p[0]);
      if(curveIndex<1 || p[0]-points[curveIndex-1][0]<.004 || points[curveIndex][0]-p[0]<.004)return;
      points.splice(curveIndex,0,p);replacePoints(points);
    }
    drawCurve();
  };
  graph.onpointermove=e=>{
    if(!graph.hasPointerCapture(e.pointerId))return;
    const pts=read().curve[channel].slice(),i=curveIndex,[x,y]=xy(e);
    if(!pts[i])return;
    pts[i]=[i===0?0:i===pts.length-1?1:clamp(x,pts[i-1][0]+.003,pts[i+1][0]-.003),y];
    replacePoints(pts);
  };
  function removePoint(i) {
    const pts=read().curve[channel].slice();
    if(i>0&&i<pts.length-1){pts.splice(i,1);curveIndex=-1;replacePoints(pts);}
  }
  graph.oncontextmenu=e=>{e.preventDefault();removePoint(nearest(e));};
  graph.onkeydown=e=>{if(e.key==="Delete"||e.key==="Backspace"){e.preventDefault();removePoint(curveIndex);}};
  const base=document.createElement("canvas");base.width=base.height=420;
  const baseCtx=base.getContext("2d");
  const grad=baseCtx.createConicGradient(0,210,210);
  for(let i=0;i<=12;i++)grad.addColorStop(i/12,"hsl("+(-i*30)+" 83% 55%)");
  baseCtx.fillStyle=grad;baseCtx.beginPath();baseCtx.arc(210,210,194,0,Math.PI*2);baseCtx.fill();
  const radial=baseCtx.createRadialGradient(210,210,0,210,210,194);
  radial.addColorStop(0,"#898989");radial.addColorStop(1,"#89898900");
  baseCtx.fillStyle=radial;baseCtx.fill();
  function drawWheel(){
    const c=wheel.getContext("2d"),k="grade"+zone,h=read()[k+"Hue"]*Math.PI*2,r=read()[k+"Sat"]*194;
    c.clearRect(0,0,420,420);c.drawImage(base,0,0);c.beginPath();c.moveTo(210,210);
    c.lineTo(210+Math.cos(h)*r,210-Math.sin(h)*r);c.strokeStyle="#fff9";c.lineWidth=2;c.stroke();
    c.beginPath();c.arc(210+Math.cos(h)*r,210-Math.sin(h)*r,10,0,Math.PI*2);
    c.strokeStyle="#222";c.lineWidth=7;c.stroke();c.lineWidth=3;c.strokeStyle="white";c.stroke();
  }
  function pickWheel(e){
    const [u,v]=xy(e),a=u-.5,b=v-.5,k="grade"+zone;
    change({[k+"Hue"]:((Math.atan2(b,a)/(2*Math.PI))+1)%1,[k+"Sat"]:Math.min(1,Math.hypot(a,b)*420/194)});
  }
  wheel.onpointerdown=e=>{wheel.setPointerCapture(e.pointerId);pickWheel(e);};
  wheel.onpointermove=e=>{if(wheel.hasPointerCapture(e.pointerId))pickWheel(e);};
  wheel.ondblclick=()=>{const k="grade"+zone;change({[k+"Hue"]:0,[k+"Sat"]:0,[k+"Lum"]:0});};
  for(const b of document.querySelectorAll("[data-group]"))b.onclick=()=>{
    if(b===maskIcon){openMasks(maskPanel.hidden);return;}
    if(b===cropIcon){openCrop(!cropOpen);return;}
    if(!maskPanel.hidden)openMasks(false);
    if(cropOpen)openCrop(false);
    const id=b.dataset.group==="emulsion"&&read().real?"scan":b.dataset.group;if(id!=="local"&&painting)arm(false);
    expand(id,true);panel.scrollTop+=groups[id].section.getBoundingClientRect().top-panel.getBoundingClientRect().top;
  };
  $("dr-auto").onclick=()=>{if(photo)change(Develop.auto(photo,read(),false));};
  $("dr-reset").onclick=()=>change({...zero,real:read().real?factoryScan():null});
  $("dr-bw").onclick=()=>change({saturation:read().saturation===-1?lastColour:(lastColour=read().saturation,-1)});
  $("dr-next").onclick=()=>showWorkspace("border");
  $("dr-more").onclick=$("dr-open").onclick=()=>$("file").click();
  host.ondragleave=e=>{if(!host.contains(e.relatedTarget))host.classList.remove("drop-active");};
  function targets(){return importedPhotos.filter(p=>p.selected&&p!==activePhoto);}
  function updateSelection(){
    const n=targets().length;share.disabled=!n;
    $("dr-sync").disabled=!n||!photo||loadingPhoto;
    $("dr-sync").textContent=n?"同步到勾选的 "+n+" 张":"同步到勾选照片";
  }
  $("dr-sync").onclick=()=>{
    const to=targets();
    for(const target of to){assignMode(target,!!read().real);target.develop=read().real?{...read(),real:target.develop.real}:activePhoto.develop;}
    updatePhotoQueue();persistSession();notice("已同步 "+to.length+" 张照片的调色设置");
  };
  const zoomList=$("dr-zoom");
  for(const n of [12.5,25,50,66.7,100,150,200,300,400])zoomList.add(new Option(n+"%",n/100));
  function setZoom(value) {
    zoomRatio=value;dx=dy=0;queuePreview();
  }
  zoomList.onchange=()=>setZoom(Number(zoomList.value));
  $("dr-fit").onclick=()=>setZoom(0);
  function mode(next) {
    if(next&&painting)arm(false);if(next&&scanTool)endScanTool();
    compare=compare===next?"":next;
    for(const name of ["original","side","split"])$("dr-"+name).setAttribute("aria-pressed",name===compare);
    dx=dy=0;queuePreview();
  }
  for(const name of ["original","side","split"])$("dr-"+name).onclick=()=>mode(name);
  document.addEventListener("keydown",e=>{
    if(editorView!=="develop"||!projectId||document.querySelector("dialog[open]")||e.target.matches("input,textarea,select"))return;
    if(e.code==="Backslash"&&!e.repeat)mode("original");
    if(e.key==="Escape") {mode("");setTool("hand");if(!maskPanel.hidden)openMasks(false);if(cropOpen)openCrop(false);}
  });
  const divider=$("dr-divider");
  divider.onpointerdown=e=>divider.setPointerCapture(e.pointerId);
  divider.onpointermove=e=>{
    if(divider.hasPointerCapture(e.pointerId)){split=clamp((e.clientX-host.getBoundingClientRect().left)/host.clientWidth,.01,.99);queuePreview();}
  };
  function setTool(value) {
    if(value!=="scan"&&scanTool)endScanTool();
    if(value!=="mask"&&painting){painting=false;draft=null;paintBtn.setAttribute("aria-pressed",false);queuePreview();}
    if(value!=="curve-tat"){curveTatDrag=null;curveTatHover=-1;drawCurve();}
    tool=value;
    curveTatBtn.setAttribute("aria-pressed",tool==="curve-tat");
    for (const name of ["pick","loupe","hand"])$("dr-"+name).setAttribute("aria-pressed",tool===name);
    screen.style.cursor=tool==="curve-tat"?"ns-resize":tool==="pick"||tool==="mask"||tool==="crop"?"crosshair":tool==="loupe"?"zoom-in":"grab";
  }
  for (const name of ["pick","loupe","hand"])$("dr-"+name).onclick=()=>setTool(name);
  function sample(e) {
    const r=screen.getBoundingClientRect();
    return ctx.getImageData(Math.floor((e.clientX-r.left)*screen.width/r.width),Math.floor((e.clientY-r.top)*screen.height/r.height),1,1).data;
  }
  function sampleAvg(e){
    const r=screen.getBoundingClientRect();
    const cx=Math.floor((e.clientX-r.left)*screen.width/r.width),cy=Math.floor((e.clientY-r.top)*screen.height/r.height);
    const x0=clamp(cx-2,0,Math.max(0,screen.width-1)),y0=clamp(cy-2,0,Math.max(0,screen.height-1));
    const w=Math.min(5,screen.width-x0),h=Math.min(5,screen.height-y0);
    if(w<1||h<1)return [0,0,0];
    const d=ctx.getImageData(x0,y0,w,h).data;
    let R=0,G=0,B=0,n=0;
    for(let i=0;i<d.length;i+=4){R+=d[i];G+=d[i+1];B+=d[i+2];n++;}
    return n?[R/n,G/n,B/n]:[0,0,0];
  }
  function curveValueFromRgb([r,g,b]){
    return channel==="r"?r/255:channel==="g"?g/255:channel==="b"?b/255:(0.2126*r+0.7152*g+0.0722*b)/255;
  }
  screen.addEventListener("pointerup",()=>{
    if(curveTatDrag){curveTatDrag=null;commitHistory();return;}
  });
  screen.onpointerdown=e=>{if(scanTool)return;
    if(!area||!photo)return;
    if(tool==="curve-tat"&&area.rects.some(p=>e.offsetX>=p.x&&e.offsetX<=p.x+p.w&&e.offsetY>=p.y&&e.offsetY<=p.y+p.h)){
      const x=clamp(curveValueFromRgb(sampleAvg(e)),.03,.97);
      const pts=read().curve[channel].slice();
      let idx=pts.findIndex(([px])=>Math.abs(px-x)<.045);
      if(idx<0){
        idx=pts.findIndex(([px])=>px>x);
        if(idx<1)idx=1;
        if(idx>=pts.length)idx=pts.length-1;
        const curY=ore.curveMap(pts)(x);
        pts.splice(idx,0,[x,curY]);
        replacePoints(pts);
      }
      curveIndex=idx;
      curveTatDrag={index:idx,startClientY:e.clientY,startY:pts[idx][1]};
      screen.setPointerCapture(e.pointerId);
      drawCurve();return;
    }
    if(cropOpen){
      const hit=hitCropHandle(e);
      if(hit){
        screen.setPointerCapture(e.pointerId);
        const cur=readCrop();
        cropDrag={mode:hit,start:coords(e),orig:cur.rect.slice()};
        cropDraft={...cur,rect:cur.rect.slice()};
        queuePreview();return;
      }
    }
    if(painting&&current()){
      const point=coords(e);if(point.some(x=>x<0||x>1))return;
      screen.setPointerCapture(e.pointerId);
      const cur=current(),hit=hitMaskHandle(e,cur);
      if(hit){
        maskDrag={mode:hit,start:point,origLine:cur.line.slice(),origRad:getRadial(cur)};
        draft={...cur,line:cur.line.slice(),radial:getRadial(cur)};
      }else if(cur.type==="brush"){
        maskDrag={mode:"brush"};
        const stroke={erase:brushErase,size:cur.size??.09,feather:cur.feather??.5,flow:cur.flow??1,pts:[point]};
        draft={...cur,placed:true,paths:[...cur.paths,stroke]};
      }else if(cur.type==="linear"){
        maskDrag={mode:"lin-new"};
        draft={...cur,placed:true,line:[...point,...point]};
      }else{
        maskDrag={mode:"rad-new",start:point};
        draft={...cur,placed:true,radial:{cx:point[0],cy:point[1],rx:.01,ry:.01,angle:0}};
      }
      queuePreview();return;
    }
    if(tool==="pick"){
      const [r,g,b]=sample(e);
      if(!r||!g||!b||!area.rects.some(p=>e.offsetX>=p.x&&e.offsetX<=p.x+p.w&&e.offsetY>=p.y&&e.offsetY<=p.y+p.h))return;
      const [a,m,z]=[r,g,b].map(n=>ore.srgbDecode(n/255));
      change({temp:clamp(read().temp+Math.log2(z/a)/1.5,-1,1),tint:clamp(read().tint+Math.log2(m*m/(a*z)),-1,1)});
      setTool("hand");return;
    }
    if(tool==="loupe"){zoomAt(e,e.altKey?.67:1.5);return;}
    screen.setPointerCapture(e.pointerId);pan={x:e.clientX-dx,y:e.clientY-dy};
  };
  screen.onpointermove=e=>{
    if(curveTatDrag&&screen.hasPointerCapture(e.pointerId)){
      const pts=read().curve[channel].slice(),i=curveTatDrag.index;
      if(pts[i]){
        const ny=clamp(curveTatDrag.startY+(curveTatDrag.startClientY-e.clientY)/260,0,1);
        pts[i]=[pts[i][0],ny];
        curveTatHover=pts[i][0];
        replacePoints(pts);
      }
      return;
    }
    if(cropDraft&&screen.hasPointerCapture(e.pointerId)){
      const p=coords(e).map(v=>clamp(v,0,1)),o=cropDrag.orig,m=cropDrag.mode,minS=.05;
      let [x0,y0,x1,y1]=o;
      if(m==="move"){
        const dx=clamp(p[0]-cropDrag.start[0],-o[0],1-o[2]),dy=clamp(p[1]-cropDrag.start[1],-o[1],1-o[3]);
        x0=o[0]+dx;y0=o[1]+dy;x1=o[2]+dx;y1=o[3]+dy;
      }else{
        if(m.includes("l"))x0=clamp(p[0],0,x1-minS);
        if(m.includes("r"))x1=clamp(p[0],x0+minS,1);
        if(m.includes("t"))y0=clamp(p[1],0,y1-minS);
        if(m.includes("b"))y1=clamp(p[1],y0+minS,1);
        const ar=targetAspectRatio(cropDraft);
        if(ar>0){
          if(m==="t"||m==="b"){const nh=y1-y0,nw=Math.min(1,nh*ar),cx=(x0+x1)/2;x0=clamp(cx-nw/2,0,1-nw);x1=x0+nw;}
          else{
            let nw=x1-x0,nh=nw/ar;
            if(m.includes("t")){if(y1-nh<0){nh=y1;nw=nh*ar;if(m.includes("l"))x0=x1-nw;else x1=x0+nw;}y0=y1-nh;}
            else{if(y0+nh>1){nh=1-y0;nw=nh*ar;if(m.includes("l"))x0=x1-nw;else x1=x0+nw;}y1=y0+nh;}
          }
        }
      }
      cropDraft.rect=[x0,y0,x1,y1];queuePreview();return;
    }
    if(draft&&screen.hasPointerCapture(e.pointerId)){
      const p=coords(e).map(v=>clamp(v,0,1));
      const rect=area.rects[0];
      if(maskDrag?.mode==="brush"){
        draft.paths.at(-1).pts.push(p);
      }else if(maskDrag?.mode==="lin-new"||maskDrag?.mode==="lin-b"){
        draft.line.splice(2,2,...p);
      }else if(maskDrag?.mode==="lin-a"){
        draft.line.splice(0,2,...p);
      }else if(maskDrag?.mode==="lin-center"){
        const ddx=p[0]-maskDrag.start[0],ddy=p[1]-maskDrag.start[1],ol=maskDrag.origLine;
        draft.line=[clamp(ol[0]+ddx,0,1),clamp(ol[1]+ddy,0,1),clamp(ol[2]+ddx,0,1),clamp(ol[3]+ddy,0,1)];
      }else if(maskDrag?.mode==="rad-new"){
        draft.radial={cx:maskDrag.start[0],cy:maskDrag.start[1],rx:Math.max(.01,Math.abs(p[0]-maskDrag.start[0])),ry:Math.max(.01,Math.abs(p[1]-maskDrag.start[1])),angle:0};
      }else if(maskDrag?.mode==="rad-center"){
        const or=maskDrag.origRad;
        draft.radial={...or,cx:clamp(or.cx+p[0]-maskDrag.start[0],0,1),cy:clamp(or.cy+p[1]-maskDrag.start[1],0,1)};
      }else if(maskDrag?.mode==="rad-rx"||maskDrag?.mode==="rad-ry"){
        const or=maskDrag.origRad,ux=(p[0]-or.cx)*rect.w,uy=(p[1]-or.cy)*rect.h;
        const ca=Math.cos(-or.angle),sa=Math.sin(-or.angle);
        const lx=Math.abs(ux*ca-uy*sa)/rect.w,ly=Math.abs(ux*sa+uy*ca)/rect.h;
        draft.radial=maskDrag.mode==="rad-rx"?{...or,rx:clamp(lx,.01,1)}:{...or,ry:clamp(ly,.01,1)};
      }else if(maskDrag?.mode==="rad-rot"){
        const or=maskDrag.origRad,ux=(p[0]-or.cx)*rect.w,uy=(p[1]-or.cy)*rect.h;
        draft.radial={...or,angle:Math.atan2(uy,ux)+Math.PI/2};
      }
      queuePreview();return;
    }
    if(pan&&screen.hasPointerCapture(e.pointerId)){dx=e.clientX-pan.x;dy=e.clientY-pan.y;queuePreview();return;}
    const [r,g,b]=sample(e);$("dr-rgb").textContent="R "+r+"   G "+g+"   B "+b;
    if(tool==="curve-tat"){curveTatHover=curveValueFromRgb([r,g,b]);drawCurve();}
  };
  screen.onlostpointercapture=()=>pan=null;
  screen.onpointerleave=()=>$("dr-rgb").textContent="";
  screen.ondblclick=()=>{if(tool==="hand")setZoom(zoomRatio?0:1);};
  function zoomAt(e,factor){
    if(!area)return;
    const z=clamp(area.scale*factor,.01,Math.max(8,area.fit*2)),ratio=z/area.scale;
    const x=e.offsetX%area.view-area.view/2,y=e.offsetY-host.clientHeight/2;
    dx=x-(x-dx)*ratio;dy=y-(y-dy)*ratio;zoomRatio=z;queuePreview();
  }
  screen.onwheel=e=>{e.preventDefault();zoomAt(e,Math.exp(-Math.sign(e.deltaY)*.16));};
  let histSource,histSettings,histBusy,histTimer,histLast=0;
  function scheduleHistogram(source){
    const now=performance.now();
    const run=()=>{histTimer=0;histLast=performance.now();histogramFor(source);};
    clearTimeout(histTimer);
    if(now-histLast>=80)run();
    else histTimer=setTimeout(run,80-(now-histLast));
  }
  let proxyFor=null,proxyCanvas=null;
  function displayPhoto(img){
    if(!img)return img;
    if(proxyFor===img&&proxyCanvas)return proxyCanvas;
    const {width,height}=Develop.dimensions(img);
    if(Math.max(width,height)<=1600){proxyFor=img;proxyCanvas=img;return img;}
    const ratio=1600/Math.max(width,height);
    const c=document.createElement("canvas");
    c.width=Math.max(1,Math.round(width*ratio));c.height=Math.max(1,Math.round(height*ratio));
    const pctx=c.getContext("2d");pctx.imageSmoothingQuality="high";
    pctx.drawImage(img,0,0,c.width,c.height);
    proxyFor=img;proxyCanvas=c;return c;
  }
  function histogramFor(source){
    const h=$("dr-histogram"),c=h.getContext("2d"),w=h.width,t=h.height;
    c.clearRect(0,0,w,t);
    if(!source)return;
    const sample=histogram.getContext("2d",{willReadFrequently:true});
    sample.clearRect(0,0,240,160);sample.drawImage(source,0,0,240,160);
    const pixels=sample.getImageData(0,0,240,160).data;
    for(const b of bins)b.fill(0);
    for(let i=0;i<pixels.length;i+=4)if(pixels[i+3])for(let j=0;j<3;j++)bins[j][pixels[i+j]]++;
    c.strokeStyle="#555";c.lineWidth=1;
    for(let x=1;x<5;x++){c.beginPath();c.moveTo(x*w/5,0);c.lineTo(x*w/5,t);c.stroke();}
    const peak=Math.max(1,...bins.flatMap(b=>Array.from(b)));
    c.save();c.globalCompositeOperation="screen";
    bins.forEach((b,j)=>{
      c.beginPath();c.moveTo(0,t);
      for(let i=0;i<256;i++)c.lineTo(i*w/255,t-(t-3)*Math.sqrt(b[i]/peak));
      c.strokeStyle=["#ea5246","#60bc58","#4887ef"][j];c.lineWidth=2;c.stroke();
      c.lineTo(w,t);c.closePath();c.globalAlpha=.38;c.fillStyle=c.strokeStyle;c.fill();c.globalAlpha=1;
    });c.restore();
  }
  function draw(){
    if(!photo||!host.clientWidth||!host.clientHeight)return;
    const devSpec=cropOpen&&activePhoto.develop?{...activePhoto.develop,_uncropped:true}:activePhoto.develop;
    const adjusted=Develop.preview(photo,devSpec);
    const waiting=Develop.busy(devSpec);
    $("dr-progress").hidden=!waiting&&!loadingPhoto;
    $("dr-progress").textContent=loadingPhoto?"正在读取照片…":"正在计算预览…";
    const w=host.clientWidth,h=host.clientHeight,dpr=Math.min(devicePixelRatio||1,2);
    const W=Math.round(w*dpr),H=Math.round(h*dpr);
    if(screen.width!==W||screen.height!==H){screen.width=W;screen.height=H;}
    ctx.setTransform(W/w,0,0,H/h,0,0);ctx.clearRect(0,0,w,h);ctx.imageSmoothingQuality="high";
    const useAdjDim=!compare&&adjusted!==photo&&adjusted.width>1&&adjusted.height>1;
    const {width,height}=useAdjDim?{width:adjusted.width,height:adjusted.height}:Develop.dimensions(photo);
    const side=compare==="side",view=side?w/2:w;
    const fit=Math.max(.001,Math.min((view-32)/width,(h-32)/height)),scale=zoomRatio||fit;
    const iw=width*scale,ih=height*scale;
    const maxX=Math.max(0,(iw-view)/2+12),maxY=Math.max(0,(ih-h)/2+12);
    dx=clamp(dx,-maxX,maxX);dy=clamp(dy,-maxY,maxY);
    area={fit,scale,view,rects:[]};
    function paint(image,offset,clipX=offset,clipW=view){
      const x=(view-iw)/2+offset+dx,y=(h-ih)/2+dy;
      ctx.save();ctx.beginPath();ctx.rect(clipX,0,clipW,h);ctx.clip();
      ctx.drawImage(image,x,y,iw,ih);ctx.restore();
      area.rects.push({x,y,w:iw,h:ih});
    }
    const origImg=displayPhoto(photo);
    const adjImg=adjusted===photo?origImg:adjusted;
    if(side){paint(origImg,0);paint(adjImg,view);ctx.fillStyle="#101010";ctx.fillRect(view-1,0,2,h);}
    else if(compare==="split"){paint(origImg,0,0,w*split);paint(adjImg,0,w*split,w*(1-split));}
    else paint(compare==="original"||scanTool==="base"?origImg:adjImg,0);scanOverlay();
    drawMask();drawCropOverlay();
    divider.hidden=compare!=="split";divider.style.left=(split*100)+"%";
    $("dr-tags").hidden=!side&&divider.hidden;
    $("dr-fit").textContent="适应 ("+(fit*100).toFixed(1)+"%)";
    if(!Array.from(zoomList.options).some(o=>Number(o.value)===scale)){
      zoomList.querySelector("[data-dynamic]")?.remove();
      const option=new Option((scale*100).toFixed(1)+"%",scale);option.dataset.dynamic="";zoomList.add(option);
    }
    zoomList.value=String(scale);
    if(histSource!==adjusted||histSettings!==activePhoto.develop||histBusy!==waiting) {
      scheduleHistogram(adjImg);histSource=adjusted;histSettings=activePhoto.develop;histBusy=waiting;
    }
  }
  function showExif(data) {
    const info=[data?.model,data?.aperture?"ƒ/"+data.aperture.toFixed(1):"",data?.shutter?(data.shutter<1?"1/"+Math.round(1/data.shutter):data.shutter)+" s":"",data?.iso?"ISO "+Math.round(data.iso):"",data?.focalLen?Math.round(data.focalLen)+" mm":""].filter(Boolean);
    $("dr-exif").textContent=info.join("   ·   ")||meta;
    $("dr-exif").title=info.join("   ·   ");
  }
  function leave(){
    if(!maskPanel.hidden)openMasks(false);
    if(cropOpen)openCrop(false);
    if(painting)arm(false);
    previous=null;histSource=null;area=null;screen.width=1;
  }
  function sync(){
    if(editorView!=="develop"){leave();return;}
    const empty=!photo;
    $("dr-empty").hidden=!empty;screen.hidden=empty;
    $("dr-progress").hidden=!loadingPhoto;$("dr-progress").textContent="正在读取照片…";
    cropIcon.disabled=cropPanel.inert=maskIcon.disabled=maskPanel.inert=panel.inert=empty||loadingPhoto;
    if(empty&&!maskPanel.hidden)openMasks(false);
    if(empty&&cropOpen)openCrop(false);
    for(const id of ["dr-auto","dr-bw","dr-reset","dr-next","dr-pick","dr-side","dr-split","dr-original"])$(id).disabled=empty||loadingPhoto;
    if(previous!==photo){endScanTool();lastThumb=null;
      if(painting)arm(false);
      selected=0;
      previous=photo;dx=dy=zoomRatio=0;curveIndex=-1;lastColour=0;histSource=null;
      if(empty){mode("");histogramFor(null);}
      else {
        const file=activePhoto.file,src=Develop.getSource(photo),size=Develop.dimensions(photo);
        meta=size.width+" × "+size.height+"  ·  "+(src?"16 位":"8 位")+"  ·  sRGB";
        showExif(src?.meta);
        if(!src?.meta)file.slice(0,262144).arrayBuffer().then(bytes=>{
          if(activePhoto?.file===file)showExif(ore.exifFromJpeg(new Uint8Array(bytes))||ore.parseTiffExif(bytes));
        }).catch(()=>{});
      }
    }
    if(empty){$("dr-exif").textContent="";divider.hidden=$("dr-tags").hidden=true;}
    $("dr-info").textContent=photoName||"";$("dr-info").title=meta;
    controls(true);updateSelection();queuePreview();
  }
  new ResizeObserver(queuePreview).observe(host);
  return {sync,draw,leave,updateSelection,setScan,change,read,calibrate,pickGray,shareRoll};
})();




