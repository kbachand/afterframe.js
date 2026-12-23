import * as AF from '../../src/engine/index.js';
import {metal, grain, optics} from './studio.mjs';
import {surfaceMap, covering, brushedAlloy, finderGlass} from './surfaces.mjs';

const pi = Math.PI, turn = 2*pi;

// The same grid follows the flat panels and the circular corner fillets.
// Supply an analytic normal so the six faces join without a lighting seam.
function chassis(width, height, depth, radius) {
  const sides = [width/2, height/2, depth/2];
  const vertical = Math.min(sides[1],radius);
  const box = new AF.BoxGeometry(2,2,2,12,12,12);
  const {position, normal} = box.attributes;
  const v = new AF.Vector3(), n = new AF.Vector3();
  for (let i=0; i<position.count; i++) {
    v.fromBufferAttribute(position,i);
    const x = Math.max(-1,Math.min(1,3*v.x));
    const y = Math.max(-1,Math.min(1,3*v.y));
    const z = Math.max(-1,Math.min(1,3*v.z));
    n.set(v.x-x/3,v.y-y/3,v.z-z/3).normalize();
    position.setXYZ(i,x*(sides[0]-radius)+radius*n.x,
      y*(sides[1]-vertical)+vertical*n.y,z*(sides[2]-radius)+radius*n.z);
    // Thin gaskets follow the plate perimeter even at their rounded ends.
    if(vertical<radius){n.y*=radius/vertical;n.normalize();}
    normal.setXYZ(i,n.x,n.y,n.z);
  }
  return box;
}

// Typeset the markings in memory. There are no asset or font requests.
function print(w,h,paint) {
  const canvas = document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  const pen=canvas.getContext('2d');
  pen.textAlign='center'; pen.textBaseline='middle'; pen.fillStyle='#eeeadd';
  paint(pen);
  const map=new AF.CanvasTexture(canvas);
  map.colorSpace=AF.SRGBColorSpace;
  map.anisotropy=4;
  return new AF.MeshBasicMaterial({map,transparent:true,depthWrite:false});
}

function arc(pen, label, radius, size, start, step) {
  pen.font='bold '+size+'px Arial, sans-serif';
  for(const [i,ch] of [...label].entries()){
    pen.save();
    pen.rotate(start+(i-(label.length-1)/2)*step);
    pen.translate(0,-radius);
    if(step<0)pen.rotate(pi);
    pen.fillText(ch,0,0);
    pen.restore();
  }
}

function lensType(pen){
  pen.translate(512,512);
  arc(pen,'A F T E R F R A M E',436,42,0,.064);
  arc(pen,'1 : 1.4    /    35 mm',430,40,pi,-.062);
  pen.fillStyle='#e87c40';
  for(const x of [-429,429]){pen.beginPath();pen.arc(x,0,10,0,turn);pen.fill();}
}

function dialType(pen){
  pen.fillStyle='#25272b';
  pen.translate(256,256);
  pen.beginPath();pen.arc(0,0,255,0,turn);pen.fill();
  pen.rotate(pi);
  for (const label of ['A','1','2','4','8','15','30','60','125','250','500','1000']){
    pen.fillStyle=label==='A'?'#ff642b':'#dedbd0';
    pen.font='bold 29px Arial, sans-serif';
    pen.fillText(label,0,-181);
    pen.fillRect(-2,-239,4,23);
    pen.rotate(turn/12);
  }
}

function filmTab(p) {
  // Cut end of the film carton slipped into the door's memo rails.
  p.fillStyle='#e9e1cf'; p.fillRect(0,0,448,352);
  p.fillStyle='#c64b23'; p.fillRect(0,0,448,72);
  p.fillStyle='#fff4d8'; p.font='bold 31px Arial, sans-serif';
  p.fillText('A F   /   C O L O R',224,40);
  p.fillStyle='#182020'; p.font='bold 154px Arial, sans-serif';
  p.fillText('400',224,172);
  p.font='bold 26px monospace'; p.fillText('135  ·  36 EXP',224,285);
  const shade=p.createLinearGradient(0,0,448,0);
  for(const [at,alpha] of [[0,.42],[.1,.06],[.81,.01],[1,.51]]){
    shade.addColorStop(at,'rgba(21,17,12,'+alpha+')');
  }
  p.fillStyle=shade; p.fillRect(0,0,448,352);
}

function markings(p) {
  p.fillStyle='#1c2021';
  p.font='bold 36px monospace';
  p.fillText('Nº  035  0968',256,64);
  p.strokeStyle='#303336'; p.lineWidth=5;
  p.beginPath(); p.moveTo(68,26); p.lineTo(68,102);
  p.moveTo(68,41); p.arc(68,64,23,-pi/2,pi*1.5); p.stroke();
}

export function instrument(stop) {
  const body=new AF.Group();
  const texture=surfaceMap();
  const shell=covering(texture,0xdd5116);
  const trim=brushedAlloy(texture);
  const chrome=metal(0xb4b5b0,.87,.29,grain);
  const plate=metal(0xcac9bd,.76,.37,grain);
  const black=metal(0x202328,.62,.35,grain);
  const rubber=metal(0x121519,.04,.69,grain);
  const edge=metal(0x44494c,.78,.31);
  const inset=metal(0x090b0e,.1,.75);
  const red=metal(0xc3210c,.18,.29,`
    // Reflected light rolls off the enamel around the centre of the cap.
    vec2 p=afWorld.y>3.? (afWorld.xz-vec2(-1.16,.174))/.161
      : (afWorld.xy-vec2(1.98,1.94))/.101;
    float rr=dot(p,p);
    vec2 glint=p-vec2(-.35,.59);
    outgoingLight*=.65+.35*clamp(1.-rr,0.,1.);
    outgoingLight+=vec3(.46,.29,.21)*exp(-dot(glint,glint)*28.);
  `);
  const brass=metal(0xce8a43,.74,.27);
  const finder=finderGlass();
  function put(g,m,x,y,z){
    const mesh=new AF.Mesh(g,m);
    mesh.position.set(x,y,z);
    body.add(mesh);
    return mesh;
  }
  function box(w,h,d,r,m,x,y,z){return put(chassis(w,h,d,r),m,x,y,z);}
  function drum(r,h,m,x,y,z,front=false){
    const mesh=put(new AF.CylinderGeometry(r,r,h,96),m,x,y,z);
    if(front)mesh.rotation.x=pi/2;
    return mesh;
  }
  // Turned shoulders and a rolled edge carry a narrow line of light around
  // the controls. The profile runs from the mounting plane to the cap.
  function cap(r,h,m,x,y,z,front=false){
    const b=Math.min(.023,h*.35,r*.23);
    const profile=[[r,0],[r,h-b],[r-b*.29,h-b*.29],[r-b,h],[0,h]];
    const mesh=put(new AF.LatheGeometry(profile.map(([u,v])=>new AF.Vector2(u,v)),64),m,x,y,z);
    if(front)mesh.rotation.x=pi/2;
    return mesh;
  }
  function bead(r,t,m,x,y,z,front=false){
    const mesh=put(new AF.TorusGeometry(r,t,8,64),m,x,y,z);
    if(!front)mesh.rotation.x=pi/2;
    return mesh;
  }
  // One instanced draw for an entire band of milled ridges.
  function knurl(x,y,z,r,h,n,m,front=false){
    const teeth = new AF.InstancedMesh(new AF.BoxGeometry(r*3.6/n,h,.018),m,n);
    const tooth = new AF.Object3D();
    for(let i=0;i<n;i++){
      const a=i*turn/n;
      tooth.position.set(r*Math.sin(a),0,r*Math.cos(a));
      tooth.rotation.y=a; tooth.updateMatrix(); teeth.setMatrixAt(i,tooth.matrix);
    }
    teeth.position.set(x,y,z);
    if(front)teeth.rotation.x=pi/2;
    body.add(teeth);
  }
  function screw(x,y,z,angle){
    drum(.051,.008,inset,x,y,z,true);
    cap(.044,.014,chrome,x,y,z,true);
    box(.073,.012,.006,.002,inset,x,y,z+.014).rotation.z=angle;
  }

  box(5.48,2.98,1.72,.21,black,0,1.52,0);
  // Unroll the grip around the front corners in physical units and
  // distribute the excess length evenly behind the film door.
  const wrap=box(5.52,2.17,1.78,.17,shell,0,1.29,0);
  const {position,uv}=wrap.geometry.attributes;
  for(let i=0;i<position.count;i++){
    const x=position.getX(i),z=position.getZ(i);
    const y=position.getY(i);
    const u=x+Math.max(-1,Math.min(1,x/2.59))*(.89-z);
    const fold=Math.max(0,Math.abs(y)-.915)/.17;
    uv.setXY(i,u,y+Math.sign(y)*fold*(.89-Math.abs(z)));
  }
  box(5.53,.20,1.79,.089,chrome,0,.112,0);
  box(5.475,.068,1.734,.145,inset,0,2.353,0);
  box(5.48,.016,1.737,.145,edge,0,2.36,0);
  box(5.54,.71,1.79,.126,trim,0,2.72,0);
  for(const x of [-2.53,2.53])screw(x,2.49,.896,x);
  // Front plate, viewfinder and rangefinder window.
  const name=print(700,175,p=>{
    p.font='bold 109px Arial, sans-serif';
    p.fillStyle='#f5f1e1';p.fillText('AF  /  35',350,89);
    p.fillStyle='#1d2122';p.fillText('AF  /  35',350,85);
  });
  put(new AF.PlaneGeometry(1.13,.283),name,-1.84,2.74,.899);
  box(.625,.355,.048,.022,chrome,-.66,2.73,.9);
  box(.60,.33,.08,.033,black,-.66,2.73,.895);
  box(.52,.25,.05,.023,finder,-.66,2.73,.934);
  box(.85,.51,.136,.065,black,1.96,2.73,.904);
  box(.72,.395,.068,.033,edge,1.96,2.73,.965);
  box(.65,.328,.047,.022,finder,1.96,2.73,.995);
  // Meter and self-timer.
  drum(.215,.091,black,-1.58,1.91,.89,true);
  cap(.184,.057,chrome,-1.58,1.91,.931,true);
  knurl(-1.58,1.91,.953,.181,.031,44,edge,true);
  drum(.144,.04,inset,-1.58,1.91,.992,true);
  cap(.126,.024,brass,-1.58,1.91,1.008,true);
  // Black enamel and a polished bevel around the flash sync socket.
  drum(.109,.021,black,-1.58,1.91,1.038,true);
  drum(.043,.013,brass,-1.58,1.91,1.056,true);
  drum(.023,.008,inset,-1.58,1.91,1.068,true);
  drum(.20,.175,black,1.98,1.94,.907,true);
  cap(.146,.092,chrome,1.98,1.94,.982,true);
  bead(.113,.009,inset,1.98,1.94,1.073,true);
  cap(.101,.035,red,1.98,1.94,1.067,true);
  // Two machined strap lugs.
  for(const side of [-1,1]){
    box(.19,.26,.35,.07,black,side*2.77,2.22,0);
    const lug=put(new AF.TorusGeometry(.128,.032,10,36),chrome,side*2.89,2.22,0);
    lug.rotation.x=.42;
  }
  // Winding knob, shutter speed dial, release and accessory shoe.
  for(const x of [-2.02,1.99]){
    drum(.465,.1,black,x,3.078,0);
    drum(.45,.191,edge,x,3.208,0);
    knurl(x,3.206,0,.45,.155,86,chrome);
    cap(.445,.044,chrome,x,3.284,0);
    drum(.393,.024,rubber,x,3.33,0);
    if(x<0){
      // Draw the entire scale on two triangles. Tiny fan wedges can pick
      // different anisotropic samples when redrawing the same markings.
      put(new AF.PlaneGeometry(.77,.77),print(512,512,dialType),x,3.345,0).rotation.x=-pi/2;
      cap(.128,.042,chrome,x,3.334,0);
      box(.147,.005,.019,.002,black,x,3.375,0).rotation.y=-.23;
      box(.026,.008,.093,.003,red,x,3.077,.542);
    }else{
      cap(.289,.032,plate,x,3.333,0);
      bead(.352,.006,edge,x,3.342,0);
      box(.53,.05,.135,.019,chrome,x,3.388,0).rotation.y=.36;
      drum(.046,.016,edge,x-.17,3.413,.064);
    }
  }
  drum(.25,.087,black,-1.16,3.098,.174);
  cap(.225,.11,chrome,-1.16,3.125,.174);
  bead(.178,.011,inset,-1.16,3.234,.174);
  cap(.161,.061,red,-1.16,3.226,.174);
  bead(.055,.009,chrome,-1.16,3.286,.174);
  drum(.046,.008,inset,-1.16,3.285,.174);
  put(new AF.PlaneGeometry(.94,.235),print(512,128,markings),.99,3.077,-.14).rotation.x=-pi/2;
  box(.85,.063,.64,.021,black,0,3.09,-.17);
  for(const x of [-.345,.345])box(.157,.07,.64,.02,chrome,x,3.147,-.17);
  drum(.061,.023,brass,0,3.128,-.17);
  // Film door and its hinge. The backing shares the hide map but keeps
  // its own color when the front grip changes finish.
  const door=box(4.92,1.97,.079,.036,covering(texture,0x242729),0,1.29,-.884);
  const panel=door.geometry.attributes;
  for(let i=0;i<panel.position.count;i++){
    panel.uv.setXY(i,-panel.position.getX(i),panel.position.getY(i));
  }
  drum(.046,2.088,edge,-2.762,1.295,-.52);
  for(let i=0;i<3;i++)cap(.058,.65,black,-2.762,.27+i*.70,-.52);
  box(.93,.52,.19,.076,black,1.91,2.71,-.887);
  box(.61,.28,.063,.029,finder,1.91,2.71,-.985);
  box(1.25,1.12,.091,.042,black,0,1.34,-.96);
  box(1.09,.895,.063,.026,edge,0,1.34,-1.017);
  put(new AF.PlaneGeometry(1.02,.801),print(448,352,filmTab),0,1.34,-1.052).rotation.y=pi;
  for(const x of [-.50,.50])box(.072,.9,.06,.016,black,x,1.34,-1.065);
  box(1.07,.072,.06,.016,black,0,.93,-1.065);

  const x=.35, y=1.51;
  const barrel=(r,d,z,m)=>drum(r,d,m,x,y,z,true);
  const lip=(r,d,z,m)=>put(new AF.TorusGeometry(r,d,10,120),m,x,y,z);
  barrel(1.29,.17,.924,inset);
  barrel(1.252,.18,1.017,chrome);
  lip(1.224,.026,1.107,plate);
  barrel(1.182,.18,1.158,black);
  barrel(1.154,.123,1.291,edge);
  knurl(x,y,1.29,1.158,.091,152,black,true);
  barrel(1.138,.048,1.377,brass);
  barrel(1.164,.51,1.651,rubber);
  knurl(x,y,1.657,1.167,.431,119,black,true);
  barrel(1.18,.071,1.92,black);
  lip(1.157,.018,1.957,edge);
  barrel(1.136,.254,2.075,black);
  for(let i=0;i<4;i++)lip(1.13,.011,1.992+i*.046,edge);
  barrel(1.14,.092,2.226,inset);
  lip(1.117,.023,2.269,edge);
  lip(1.057,.01,2.274,black);
  put(new AF.RingGeometry(.831,1.095,128),print(1024,1024,lensType),x,y,2.278);
  for(let i=0;i<6;i++)lip(.826-i*.026,.012,2.279+i*.004,i%2?rubber:black);
  put(new AF.CircleGeometry(.692,128),optics(stop),x,y,2.309);
  lip(.691,.012,2.313,black);
  return {body,shell};
}
