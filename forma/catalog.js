// Scene axes are in metres, +Y up, front of an unrotated seat faces +Z.
const item=(label,icon,size,color,material,parts={},extra={})=>({label,icon,size,color,material,parts,...extra})
export const C={
 custom:item('自定义模型','Blocks',[1,1,1],'#bcb6a8','matte'),
 floor:item('人字拼地板','Grid2X2',[5.8,.18,4.6],'#e8caa9','parquet',{}, {fixed:true}),
 wall:item('石灰墙面','BrickWall',[5.8,2.98,.14],'#e7ddce','plaster',{}, {fixed:true}),
 window:item('格栅窗','Columns3',[.14,2.98,4.6],'#e9e2d4','plaster',{'窗框':['#f0e6d3','matte']},{fixed:true}),
 curtain:item('亚麻窗帘','GalleryVerticalEnd',[.24,2.86,3.85],'#f2e8d8','fabric',{}, {fixed:true}),
 sofa:item('云朵三人沙发','Sofa',[2.64,.9,1.02],'#e1d2b8','fabric',{'靠枕':['#a7552b','fabric'],'腰枕':['#787750','fabric'],'底座':['#5e3e2a','walnut']}),
 chair:item('胡桃木休闲椅','Armchair',[.89,.9,.91],'#b36036','leather',{'木架':['#ae7950','walnut']}),
 table:item('椭圆茶几','Table2',[1.43,.39,.78],'#af7648','walnut',{'桌腿':['#95613c','walnut']},{top:true,oval:true}),
 stand:item('圆边几','Table2',[.53,.55,.53],'#bb8050','oak',{}, {top:true,oval:true}),
 cabinet:item('长虹唱片柜','RectangleHorizontal',[1.87,.61,.47],'#bd8757','walnut',{'柜门':['#bc8759','oak']},{top:true}),
 ottoman:item('圆形脚凳','Cylinder',[.66,.4,.66],'#99966c','fabric'),
 rug:item('手织地毯','RectangleHorizontal',[3.53,.024,2.57],'#e1d3b6','fabric',{'织纹':['#836448','fabric']},{flat:true}),
 lamp:item('纸艺落地灯','LampFloor',[.58,1.69,.58],'#fff0d5','fabric',{'支架':['#413631','metal']},{light:true}),
 deskLamp:item('蘑菇台灯','LampDesk',[.33,.4,.33],'#e38a3b','ceramic',{'底座':['#ede5cf','ceramic']},{light:true,small:true}),
 plant:item('橄榄树','TreeDeciduous',[.57,1.97,.57],'#68733b','matte',{'花盆':['#b69b7a','ceramic']}),
 smallPlant:item('桌面绿植','Sprout',[.24,.41,.24],'#637744','matte',{'花盆':['#b87751','ceramic']},{small:true}),
 picture:item('抽象装饰画','Image',[1.53,1.22,.055],'#da6535','matte',{'画框':['#875b38','walnut']},{art:true}),
 vase:item('陶瓷花瓶','Amphora',[.22,.31,.22],'#958263','ceramic',{}, {small:true}),
 books:item('设计画册','BookOpen',[.33,.081,.25],'#b85a37','matte',{}, {small:true,top:true}),
 cup:item('咖啡杯','Coffee',[.145,.102,.115],'#ebe4d2','ceramic',{}, {small:true}),
 player:item('黑胶唱机','Disc3',[.44,.092,.35],'#342e29','metal',{}, {small:true}),
 bench:item('长凳','Table2',[1.25,.46,.45],'#a56d3e','oak',{}, {top:true}),
 desk:item('写字桌','Table2',[1.43,.78,.72],'#c49a6b','oak',{}, {top:true}),
 speaker:item('书架音箱','Speaker',[.21,.34,.24],'#9c6a42','walnut',{}, {small:true}),
 monitor:item('显示器','Monitor',[.58,.46,.2],'#393838','metal',{}, {small:true}),
 bowl:item('浅口果盘','Salad',[.32,.09,.32],'#dbbf88','ceramic',{}, {small:true}),
 candle:item('香氛蜡烛','Lamp',[.115,.155,.115],'#e3c295','ceramic',{}, {small:true,light:true}),
 cushion:item('抱枕','Square',[.47,.46,.18],'#b05c36','fabric',{}, {small:true}),
 bed:item('软包双人床','Bed',[1.86,1,2.12],'#d9c9ab','fabric',{'靠枕':['#f3ede2','fabric']}),
 stool:item('木圆凳','Table2',[.43,.47,.43],'#bd8d63','oak',{}, {top:true,oval:true}),
}
export const materials={fabric:'织物',leather:'皮革',oak:'橡木',walnut:'胡桃木',ceramic:'陶瓷',metal:'金属',matte:'哑光',plaster:'灰泥',parquet:'拼花木'}
export function create(kind,id,x=0,z=0,yaw=0,parent='',y=0){
 const t=C[kind];if(!t?.size) throw Error('未找到这个资产类型')
 const parts=Object.fromEntries(Object.entries(t.parts).map(([k,[color,material]])=>[k,{color,material}]))
 return {id,kind,name:t.label,x,y,z,yaw,s:1,parent,color:t.color,material:t.material,parts,visible:true,locked:false,...(t.light?{intensity:1,glow:'#ffca83'}:{})}
}
export function initial(){
 const list=[
   create('floor','floor'),create('wall','wall',0,-2.37),create('window','window',-2.97,0),create('curtain','curtain',-2.74,0),
   create('sofa','sofa',.04,-1.65),create('chair','chair',2.02,.76,-91),
   create('table','table',.06,.05,-6),create('books','books',-.18,.06,7,'table',.39),create('cup','cup',.33,.135,30,'table',.39),
   create('cabinet','cabinet',-2.4,.12,90),create('player','player',-2.39,.58,90,'cabinet',.61),
   create('vase','vase',-2.37,-.46,0,'cabinet',.61),
   create('ottoman','ottoman',-1.21,1.16),create('rug','rug',.04,.2),
   create('lamp','lamp',1.98,-1.65),create('plant','plant',-2.06,-1.54),
   create('picture','picture',.03,-2.257,0,'',1.24),
 ]
 return {list,env:{intensity:1,color:'#fff0de'},title:'午后客厅'}
}
export const size=o=>(o.geometry?.size||C[o.kind].size).map(v=>v*o.s)
export const library=()=>Object.keys(C).filter(k=>!C[k].fixed&&k!=='custom')
