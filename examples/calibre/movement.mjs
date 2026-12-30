import * as A from '../../src/engine/index.js';

const tau=Math.PI*2;
const box=(w,h,d,b=0)=>b?new A.RoundedBoxGeometry(w,h,d,1,b):new A.BoxGeometry(w,h,d);
const turn=(profile,n=160)=>new A.LatheGeometry(profile.map(([x,y])=>new A.Vector2(x,y)),n>=128?n*2:n).rotateX(Math.PI/2);
const bead=(r,b,n=128)=>new A.TorusGeometry(r,b,8,n);
const disc=(r,h,n=48)=>new A.CylinderGeometry(r,r,h,n).rotateX(Math.PI/2);
function ring(r,w,h,b=.006,n=96) {
  return turn([[r,0],[r,h-b],[r-b,h],[r-w+b,h],[r-w,h-b],[r-w,0],[r,0]],n);
}

function cut(points,depth,b) {
  const shape=new A.Shape(points.map(([x,y])=>new A.Vector2(x,y)));
  return new A.ExtrudeGeometry(shape,{depth,bevelSize:b,bevelThickness:b,bevelSegments:1,bevelEnabled:true});
}

// Bake the fixed parts into one buffer per finish. Only moving assemblies
// need their own transforms. No geometry or texture updates during playback.
function bench(parent) {
  const parts=new Map();
  function add(g,m,x=0,y=0,z=0) {
    if(!parts.has(m)) parts.set(m,[]);
    parts.get(m).push(g.translate(x,y,z));
  }
  function finish() {
    for(const [m,list] of parts) {
      const geometry=list.length===1?list[0]:A.mergeGeometries(list.map(g=>g.index?g.toNonIndexed():g));
      parent.add(new A.Mesh(geometry,m));
    }
  }
  return {add,finish};
}

function wheel(root,m,x,y,teeth,spokes) {
  const group=new A.Group(),{add,finish}=bench(group);
  const r=teeth*.01;
  group.position.set(x,y,-.109);
  const outline=[];
  for(let i=0;i<teeth;i++){
    for(const [k,dr] of [[-.4,-.018],[-.16,.016],[.16,.016],[.4,-.018]]){
      const angle=(i+k)*tau/teeth;
      outline.push(new A.Vector2((r+dr)*Math.cos(angle),(r+dr)*Math.sin(angle)));
    }
  }
  const shape=new A.Shape(outline);
  const hole=new A.Path();
  hole.absarc(0,0,r-.058,0,tau,true);
  shape.holes.push(hole);
  add(new A.ExtrudeGeometry(shape,{depth:.035,bevelEnabled:true,bevelThickness:.003,bevelSize:.003,bevelSegments:1,curveSegments:32}),m.satin);
  add(bead(r-.045,.005,64),m.gold,0,0,.035);
  for(let i=0;i<spokes;i++) {
    const arm=box(.025,r-.065,.032,.006).translate(0,r*.5-.017,.015);
    add(arm.rotateZ(i*tau/spokes),m.gold);
  }
  add(disc(.092,.043),m.gold,0,0,.017);
  add(ring(.074,.026,.023,.004,32),m.steel,0,0,.041);
  add(disc(.045,.018,32),m.ruby,0,0,.056);
  add(disc(.019,.016,20),m.steel,0,0,.067);
  finish();
  root.add(group);
  return group;
}

function mechanism(root,m,add) {
  const cy=-1.02;
  add(disc(1,.09,96),m.plate,0,cy,-.219);
  add(ring(.95,.052,.21),m.dark,0,cy,-.14);
  add(ring(.96,.055,.052,.012,128),m.gold,0,cy,.067);
  add(bead(.965,.01),m.satin,0,cy,.10);
  add(bead(.874,.016),m.silver,0,cy,.043);
  add(bead(.84,.009),m.gold,0,cy,-.126);
  for(let i=0;i<48;i++){
    add(box(.009,i%4?.018:.037,.009).translate(0,.93,.118).rotateZ(tau*i/48),m.dark,0,cy);
  }
  // Identical tooth pitch. The contact points line up at a half-tooth
  // offset, including the third wheel mounted off-axis.
  const a=wheel(root,m,-.36,cy+.11,43,6);
  const b=wheel(root,m,.35,cy+.11,28,5);
  const bearing=1.87, c=wheel(root,m,.35+.48*Math.cos(bearing),cy+.11+.48*Math.sin(bearing),20,4);
  const balance=new A.Group(), strike=bench(balance);
  balance.position.set(.015,cy-.35,-.028);
  strike.add(ring(.462,.057,.042,.009,96),m.gold);
  strike.add(bead(.39,.008,96),m.silver,0,0,.03);
  strike.add(box(.071,.87,.029,.01),m.satin,0,0,.015);
  for(let i=0;i<12;i++) {
    strike.add(disc(.016,.015,16).translate(0,.433,.048).rotateZ(tau*i/12),m.steel);
  }
  // A wound blue-steel ribbon.
  const spiral=[],index=[];
  for(let i=0;i<=384;i++) {
    const t=i/384,angle=t*tau*8;
    for(const r of [.077+.28*t,.09+.28*t]) spiral.push(r*Math.cos(angle),r*Math.sin(angle),.063);
    const j=i*2;
    if(i) index.push(j-2,j-1,j,j,j-1,j+1);
  }
  const spring=new A.BufferGeometry();
  spring.setAttribute('position',new A.Float32BufferAttribute(spiral,3));
  spring.setIndex(index);
  spring.computeVertexNormals();
  strike.add(spring,m.navy);
  strike.finish();
  root.add(balance);
  for(const side of [-1,1]){
    const bridge=[[.015,-.31],[.3,-.18],[.71,-.11],[.84,-.27],[.68,-.48],[.34,-.375],[.015,-.41]];
    add(cut(bridge.map(([x,y])=>[side*x,y]),.026,.012),m.silver,0,cy,.052);
    add(cut([[.27,-.302],[.596,-.235],[.593,-.348]].map(([x,y])=>[side*x,y]),.005,.004),m.dark,0,cy,.089);
    for(const [x,y] of [[.71,-.286],[.575,.558]]){
      const z=y<0?.09:-.026;
      add(ring(.094,.024,.024,.005,32),m.gold,x*side,y+cy,z);
      add(disc(.066,.038,32),m.navy,x*side,y+cy,z+.011);
      add(box(.109,.014,.005).rotateZ(side*.55),m.steel,x*side,y+cy,z+.031);
    }
  }
  add(disc(.142,.043),m.gold,0,cy-.35,.081);
  add(ring(.114,.038,.02),m.steel,0,cy-.35,.102);
  add(turn([[.072,0],[.072,.026],[.059,.042],[.03,.049],[0,.05]],48),m.ruby,0,cy-.35,.088);
  add(disc(.031,.026),m.gold,0,cy-.35,.133);
  return seconds=>{
    const drive=seconds*1.04;
    a.rotation.z=drive;
    b.rotation.z=(Math.PI-drive*43)/28;
    c.rotation.z=(48*bearing+Math.PI-b.rotation.z*28)/20;
    balance.rotation.z=Math.cos(seconds*tau*2.5)*1.74;
  };
}

function casing(add,m) {
  add(turn([[.01,-.54],[2.58,-.54],[2.74,-.49],[2.94,-.36],[2.98,-.32],[2.98,-.28],
    [2.93,-.24],[2.93,.014],[2.98,.058],[2.98,.12],[2.89,.19],[2.58,.19],[2.58,-.4],[.01,-.4]],224),m.silver);
  add(turn([[2.88,.135],[2.89,.222],[2.87,.25],[2.63,.342],[2.58,.344],[2.545,.307],
    [2.54,.242],[2.538,.231],[2.48,.12],[2.47,.065]],224),m.gold);
  add(bead(2.897,.029,192),m.steel,0,0,.178);
  add(bead(2.958,.02,192),m.gold,0,0,.023);
  add(bead(2.561,.018,192),m.dark,0,0,.314);
  add(bead(2.468,.018,192),m.gold,0,0,.092);
  add(bead(2.645,.009,192),m.satin,0,0,.335);
  add(ring(2.91,.045,.023,.006,192),m.dark,0,0,.133);
  for(let i=0;i<144;i++){
    add(box(.055,.081,.235).translate(0,2.92,-.111).rotateZ(i*tau/144),m.gold);
  }
  for(const end of [-1,1]){
    for(const side of [-1,1]){
      const lug=[[1.19,2.34],[1.99,1.97],[1.62,2.74],[1.42,3.45],[1.19,3.47]];
      add(cut(lug.map(([x,y])=>[x*side,y*end]),.32,.06),m.steel,0,0,-.36);
      add(disc(.078,.025,24).rotateY(Math.PI/2),m.gold,1.468*side,3.225*end,-.21);
    }
    const tilt=-end*.22;
    add(box(2.32,12,.46,.2).translate(0,end*6,0).rotateX(tilt),m.leather,0,end*2.88,-.325);
    add(box(1.82,12,.235,.114).translate(0,end*6,.142).rotateX(tilt),m.leather,0,end*2.88,-.325);
    for(let i=0;i<44;i++)for(const side of [-1,1]){
      add(box(.022,.111,.016).translate(side*.978,end*(.355+i*.152),.231).rotateX(tilt),m.silk,0,end*2.88,-.325);
    }
  }
  add(disc(.27,.3).rotateY(Math.PI/2),m.dark,3,0,-.112);
  add(turn([[.19,0],[.34,.015],[.36,.053],[.36,.34],[.32,.4],[.12,.423],[.001,.423]],64).rotateY(Math.PI/2),m.gold,3.034,0,-.112);
  for(let i=0;i<44;i++){
    add(box(.265,.028,.055).translate(0,0,.351).rotateX(tau*i/44),m.gold,3.235,0,-.112);
  }
  add(bead(.263,.017,64).rotateY(Math.PI/2),m.steel,3.45,0,-.112);
  add(turn([[.206,0],[.201,.024],[.186,.04],[.149,.055],[.09,.069],[0,.074]],80).rotateY(Math.PI/2),m.navy,3.445,0,-.112);
}

function hand(root,m,len,w,z) {
  const group=new A.Group();
  const needle=cut([[0,len],[-w,len*.18],[-w*.49,-.24],[0,-.30],[w*.49,-.24],[w,len*.18]],.022,.012);
  group.add(new A.Mesh(needle,m.gold));
  group.add(new A.Mesh(cut([[0,len*.87],[-w*.41,len*.205],[w*.41,len*.205]],.003,.002).translate(0,0,.035),m.lume));
  group.position.z=z;
  root.add(group);
  return group;
}

export function movement(scene,m) {
  const {add,finish}=bench(scene);
  casing(add,m);
  const face=new A.Shape(), opening=new A.Path();
  face.absarc(0,0,2.49,0,tau);
  opening.absarc(0,-1.02,.923,0,tau,true);
  face.holes.push(opening);
  add(new A.ShapeGeometry(face,96),m.dial,0,0,.078);
  for(let i=0;i<12;i++){
    const angle=tau*i/12;
    const size=i===6?.106:.339;
    for(const x of i===0?[-.077,.077]:[0]){
      add(box(.118,size,.066,.023).translate(x,2.116-size/2,.112).rotateZ(angle),m.gold);
      if(i!==6) add(box(.052,size*.76,.012,.005).translate(x,2.116-size/2,.147).rotateZ(angle),m.lume);
    }
  }
  const animate=mechanism(scene,m,add);
  const h=hand(scene,m,1.46,.1,.18), min=hand(scene,m,2.096,.066,.236);
  const sec=new A.Group();
  sec.add(new A.Mesh(box(.018,2.85,.013).translate(0,.873,0),m.red));
  sec.add(new A.Mesh(ring(.089,.021,.014,.004,48).translate(0,-.56,0),m.red));
  sec.position.z=.298;
  scene.add(sec);
  add(disc(.111,.059),m.gold,0,0,.297);
  add(disc(.062,.012),m.navy,0,0,.331);
  add(box(.076,.011,.004).rotateZ(-.76),m.silver,0,0,.338);
  add(turn([[2.55,.307],[2.53,.355],[2.37,.39],[1.75,.443],[.88,.477],[0,.49]],160),m.crystal);
  finish();
  return seconds=>{
    const t=10*3600+9*60+19+Math.floor(seconds*5)/5;
    const angles=m.hands.value.set(t*tau/43200,t*tau/3600,t*tau/60);
    h.rotation.z=-angles.x;
    min.rotation.z=-angles.y;
    sec.rotation.z=-angles.z;
    animate(seconds);
  };
}
